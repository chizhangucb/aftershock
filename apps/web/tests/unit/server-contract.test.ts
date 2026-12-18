import { describe, expect, test } from 'vitest';
import { driverOfKind, kindOfDriver, outcomeFromLook, outcomeLook } from '../../lib/contract';
import { reviewEdit, saveRunRequest, stationAction } from '../../lib/server/contract';
import { EditError, applyEdit, type EditContext, type RunDoc } from '../../lib/server/run-doc';

describe('four-value outcome and the T1 two-value look', () => {
  test('both kinds of success look like success, failed and aborted look like a failure', () => {
    expect(outcomeLook('autonomous_success')).toBe('s');
    expect(outcomeLook('completed_with_help')).toBe('s');
    expect(outcomeLook('failed')).toBe('f');
    expect(outcomeLook('aborted')).toBe('f');
  });

  test('a T1 Success press is autonomous only when no human drove', () => {
    expect(outcomeFromLook('s', false)).toBe('autonomous_success');
    expect(outcomeFromLook('s', true)).toBe('completed_with_help');
    expect(outcomeFromLook('f', false)).toBe('failed');
    expect(outcomeFromLook('f', true)).toBe('failed');
  });

  test('the prototype lanes map onto the three segment kinds', () => {
    expect(kindOfDriver('b')).toBe('policy');
    expect(kindOfDriver('e')).toBe('correction');
    expect(driverOfKind('policy')).toBe('b');
    expect(driverOfKind('recovery')).toBe('e');
    expect(driverOfKind('correction')).toBe('e');
  });
});

// Run #1 of the real session: 685 frames, takeover at 428, auto-labeled.
const doc = (): RunDoc => ({
  name: null,
  outcome: 'failed',
  outcomeSource: 'auto',
  outcomeConfirmed: false,
  quality: null,
  excluded: false,
  drive: [
    { id: 'd0', kind: 'policy', start: 0, end: 428 },
    { id: 'd1', kind: 'correction', start: 428, end: 685 },
  ],
  subtask: [
    { id: 's0', label: 'reach', subtaskId: 'reach-id', start: 0, end: 151, source: 'auto', confirmed: false },
    { id: 's1', label: 'grasp', subtaskId: 'grasp-id', start: 151, end: 288, source: 'auto', confirmed: false },
    { id: 's2', label: 'lift', subtaskId: 'lift-id', start: 288, end: 452, source: 'auto', confirmed: false },
    { id: 's3', label: 'hold', subtaskId: 'hold-id', start: 452, end: 685, source: 'auto', confirmed: false },
  ],
  failure: { frame: 388, reasonId: 'slip-id', source: 'auto', confirmed: false },
  events: [],
});
const NO_TAKEOVER: RunDoc['drive'] = [{ id: 'd0', kind: 'policy', start: 0, end: 685 }];
const ctx = (): EditContext => ({
  index: 1,
  frames: 685,
  subtasks: ['reach', 'grasp', 'lift', 'hold'].map((name) => ({ id: `${name}-id`, name })),
  reasons: [{ id: 'slip-id', name: 'Grasp slip' }, { id: 'none-id', name: 'No grasp' }],
  newId: () => 'new-id',
});

describe('applyEdit', () => {
  test('rename trims, and the default name or an empty one clears it', () => {
    expect(applyEdit(doc(), { type: 'rename', name: '  tube slipped ' }, ctx())?.name).toBe('tube slipped');
    expect(applyEdit({ ...doc(), name: 'x' }, { type: 'rename', name: 'Run #1' }, ctx())?.name).toBeNull();
    expect(applyEdit({ ...doc(), name: 'x' }, { type: 'rename', name: '  ' }, ctx())?.name).toBeNull();
  });

  test('marking a run nobody took over failed gives it a marker in the middle; an existing marker stays', () => {
    const clean = { ...doc(), outcome: 'autonomous_success' as const, drive: NO_TAKEOVER, failure: null };
    expect(applyEdit(clean, { type: 'set_outcome', outcome: 'failed' }, ctx())).toMatchObject({ outcome: 'failed', failure: { frame: 343, reasonId: null, source: 'human', confirmed: true } });
    expect(applyEdit(doc(), { type: 'set_outcome', outcome: 'completed_with_help' }, ctx())).toMatchObject({ outcome: 'completed_with_help', failure: { frame: 388, source: 'auto', confirmed: false } });
  });

  test('marking a run with a takeover failed gives it the first-pass marker and reason, auto-labeled', () => {
    const helped = { ...doc(), outcome: 'completed_with_help' as const, failure: null };
    expect(applyEdit(helped, { type: 'set_outcome', outcome: 'failed' }, ctx())).toMatchObject({ outcome: 'failed', failure: { frame: 388, reasonId: 'slip-id', source: 'auto', confirmed: false } });
    const reasoned = { ...helped, failure: { frame: null, reasonId: 'none-id', source: 'human' as const, confirmed: true } };
    expect(applyEdit(reasoned, { type: 'set_outcome', outcome: 'failed' }, ctx())?.failure).toEqual({ frame: 388, reasonId: 'none-id', source: 'human', confirmed: true });
  });

  test('moving a drive boundary moves the shared edge of both segments', () => {
    const next = applyEdit(doc(), { type: 'move_boundary', lane: 'drive', index: 1, frame: 400 }, ctx())!;
    expect(next.drive.map((d) => [d.start, d.end])).toEqual([[0, 400], [400, 685]]);
  });

  test('a boundary stops one frame short of its neighbours', () => {
    const low = applyEdit(doc(), { type: 'move_boundary', lane: 'subtask', index: 2, frame: 0 }, ctx())!;
    expect(low.subtask.map((x) => [x.start, x.end])).toEqual([[0, 151], [151, 152], [152, 452], [452, 685]]);
    const high = applyEdit(doc(), { type: 'move_boundary', lane: 'subtask', index: 2, frame: 9999 }, ctx())!;
    expect(high.subtask.map((x) => [x.start, x.end])).toEqual([[0, 151], [151, 451], [451, 452], [452, 685]]);
    expect(high.subtask.map((x) => x.source)).toEqual(['auto', 'human', 'human', 'auto']);
  });

  test('a boundary that does not exist cannot be moved', () => {
    expect(() => applyEdit(doc(), { type: 'move_boundary', lane: 'drive', index: 2, frame: 10 }, ctx())).toThrow(EditError);
  });

  test('adding a segment splits the last one in half and names it "new subtask" when every subtask is used', () => {
    const next = applyEdit(doc(), { type: 'add_subtask_segment' }, ctx())!;
    expect(next.subtask.slice(3)).toEqual([
      { id: 's3', label: 'hold', subtaskId: 'hold-id', start: 452, end: 569, source: 'human', confirmed: true },
      { id: 'new-id', label: 'new subtask', subtaskId: null, start: 569, end: 685, source: 'human', confirmed: true },
    ]);
  });

  test('adding a segment takes the first subtask the run does not use yet', () => {
    const three = { ...doc(), subtask: doc().subtask.slice(0, 3) };
    expect(applyEdit(three, { type: 'add_subtask_segment' }, ctx())!.subtask.at(-1)).toMatchObject({ label: 'hold', subtaskId: 'hold-id', start: 370, end: 452 });
  });

  test('a one-frame last segment is not split', () => {
    const short = { ...doc(), subtask: [{ ...doc().subtask[0], end: 1 }] };
    expect(applyEdit(short, { type: 'add_subtask_segment' }, ctx())).toBeNull();
  });

  test("a deleted segment's time goes to the one before it, or after it for the first", () => {
    const middle = applyEdit(doc(), { type: 'delete_subtask_segment', index: 2 }, ctx())!;
    expect(middle.subtask.map((x) => [x.label, x.start, x.end])).toEqual([['reach', 0, 151], ['grasp', 151, 452], ['hold', 452, 685]]);
    const first = applyEdit(doc(), { type: 'delete_subtask_segment', index: 0 }, ctx())!;
    expect(first.subtask.map((x) => [x.label, x.start, x.end])).toEqual([['grasp', 0, 288], ['lift', 288, 452], ['hold', 452, 685]]);
  });

  test('the only segment is never deleted', () => {
    const one = { ...doc(), subtask: doc().subtask.slice(0, 1) };
    expect(applyEdit(one, { type: 'delete_subtask_segment', index: 0 }, ctx())).toBeNull();
  });

  test('relabel links the segment to the subtask of that name, or to none', () => {
    expect(applyEdit(doc(), { type: 'relabel_subtask_segment', index: 0, label: 'grasp' }, ctx())!.subtask[0]).toMatchObject({ label: 'grasp', subtaskId: 'grasp-id', source: 'human', confirmed: true });
    expect(applyEdit(doc(), { type: 'relabel_subtask_segment', index: 0, label: 'regrasp' }, ctx())!.subtask[0]).toMatchObject({ label: 'regrasp', subtaskId: null });
  });

  test('the failure marker stays inside the run and keeps its reason', () => {
    expect(applyEdit(doc(), { type: 'move_failure', frame: 5000 }, ctx())!.failure).toEqual({ frame: 684, reasonId: 'slip-id', source: 'human', confirmed: true });
    expect(applyEdit(doc(), { type: 'move_failure', frame: -3 }, ctx())!.failure).toEqual({ frame: 0, reasonId: 'slip-id', source: 'human', confirmed: true });
  });

  test('a failure reason must be a known one, and a run with no marker takes it and stays unmarked', () => {
    expect(applyEdit(doc(), { type: 'set_failure_reason', reason: 'No grasp' }, ctx())!.failure).toEqual({ frame: 388, reasonId: 'none-id', source: 'human', confirmed: true });
    const unmarked = applyEdit({ ...doc(), drive: NO_TAKEOVER, failure: null }, { type: 'set_failure_reason', reason: 'No grasp' }, ctx())!;
    expect(unmarked.failure).toEqual({ frame: null, reasonId: 'none-id', source: 'human', confirmed: true });
    // Fail then puts the marker in the middle and keeps the reason.
    expect(applyEdit(unmarked, { type: 'set_outcome', outcome: 'failed' }, ctx())!.failure).toEqual({ frame: 343, reasonId: 'none-id', source: 'human', confirmed: true });
    expect(() => applyEdit(doc(), { type: 'set_failure_reason', reason: 'Gremlins' }, ctx())).toThrow('unknown failure reason "Gremlins"');
  });

  test('an edit never changes the doc it was given', () => {
    const before = doc();
    applyEdit(before, { type: 'delete_subtask_segment', index: 1 }, ctx());
    expect(before).toEqual(doc());
  });
});

describe('request validation at the boundary', () => {
  test('a Review edit of an unknown type or with a bad field is refused', () => {
    expect(reviewEdit.safeParse({ type: 'set_outcome', outcome: 'rescued' }).success).toBe(false);
    expect(reviewEdit.safeParse({ type: 'move_boundary', lane: 'drive', index: 0, frame: 10 }).success).toBe(false);
    expect(reviewEdit.safeParse({ type: 'drop_table' }).success).toBe(false);
    expect(reviewEdit.safeParse({ type: 'move_failure', frame: 12.5 }).success).toBe(false);
    expect(reviewEdit.parse({ type: 'relabel_subtask_segment', index: 0, label: ' lift ' })).toEqual({ type: 'relabel_subtask_segment', index: 0, label: 'lift' });
  });

  test('a station action carries the store action shape', () => {
    expect(stationAction.parse({ type: 'subtask/rename', task: 0, sub: 1, name: 'grip' })).toEqual({ type: 'subtask/rename', task: 0, sub: 1, name: 'grip' });
    expect(stationAction.safeParse({ type: 'station/setRobot', robot: 'r2d2' }).success).toBe(false);
    expect(stationAction.safeParse({ type: 'planner/saveKey', llm: 1, key: '' }).success).toBe(false);
  });

  test('a saved run needs a wall clock time and whole frames, and may have none at all', () => {
    const run = { id: '8c5f1c1e-6f1d-4f43-9d0a-0d5c0f6f2f11', model: 'pi0.5 LoRA v2', planner: '', outcome: 's', frames: 300, segs: [['b', 0, 300]], clock: '14:05' };
    expect(saveRunRequest.safeParse(run).success).toBe(true);
    expect(saveRunRequest.safeParse({ ...run, clock: '25:00' }).success).toBe(false);
    expect(saveRunRequest.safeParse({ ...run, frames: 0, segs: [] }).success).toBe(true);
    expect(saveRunRequest.safeParse({ ...run, frames: -1 }).success).toBe(false);
    expect(saveRunRequest.safeParse({ ...run, frames: 1.5 }).success).toBe(false);
    expect(saveRunRequest.safeParse({ ...run, outcome: 'won' }).success).toBe(false);
  });
});
