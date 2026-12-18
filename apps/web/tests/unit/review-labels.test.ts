import { describe, expect, test } from 'vitest';
import { initialState } from '../../lib/store';
import { reducer } from '../../lib/store/reducer';
import {
  DEFAULT_DETECTOR, agreement, autoLabel, detectorById, firstPassCuts, flagEpisodes, isSuspect, quartiles, rulesDetector, splitRescue, toleranceFrames,
  type Boundary, type ComparedRun,
} from '../../lib/domain';
import { bulkEditRequest, applyRangeRequest, reviewEdit } from '../../lib/server/contract';
import { firstPass } from '../../lib/server/first-pass';
import { manifest } from '../../lib/server/ingest/contract';
import { EditError, applyEdit, lanesOf, restoredDoc, type EditContext, type RunDoc } from '../../lib/server/run-doc';

const SUBTASKS = ['reach', 'grasp', 'lift', 'hold'].map((name) => ({ id: `${name}-id`, name }));
const REASONS = new Map([['Grasp slip', 'slip-id'], ['No grasp', 'none-id']]);

describe('the rules detector behind the LabelDetector interface', () => {
  test('the registry hands out the default detector by id, and an unknown id is refused by name', async () => {
    expect(await detectorById(DEFAULT_DETECTOR).propose({ frames: 50, drive: [['b', 0, 50]], subtasks: ['reach'], failed: false })).toEqual({ boundaries: [{ label: 'reach', start: 0, end: 50 }] });
    expect(() => detectorById('reward-model')).toThrow('no label detector "reward-model"; known: rules');
  });

  test('run #1 of the real session: cuts at 22, 42 and 66 percent, the marker 40 frames before the takeover, the reason from the subtask under it', async () => {
    expect(await rulesDetector.propose({ frames: 685, drive: [['b', 0, 428], ['e', 428, 257]], subtasks: ['reach', 'grasp', 'lift', 'hold'], failed: true })).toEqual({
      boundaries: [
        { label: 'reach', start: 0, end: 151 },
        { label: 'grasp', start: 151, end: 288 },
        { label: 'lift', start: 288, end: 452 },
        { label: 'hold', start: 452, end: 685 },
      ],
      failure: { frame: 388, reason: 'Grasp slip' },
    });
  });

  test('a run nobody rescued gets boundaries, no failure and no outcome', async () => {
    expect(await rulesDetector.propose({ frames: 100, drive: [['b', 0, 100]], subtasks: ['reach', 'grasp'], failed: false })).toEqual({
      boundaries: [{ label: 'reach', start: 0, end: 42 }, { label: 'grasp', start: 42, end: 100 }],
    });
  });
});

describe('one rule set for every new run', () => {
  const rescued = { frames: 685, drive: [['b', 0, 428], ['e', 428, 257]] as [['b', number, number], ['e', number, number]] };
  test('a rescued run that did not fail gets no failure proposal', async () => {
    expect((await rulesDetector.propose({ ...rescued, subtasks: ['reach', 'grasp', 'lift', 'hold'], failed: false })).failure).toBeUndefined();
  });

  test('a run whose task has no subtasks gets no boundaries; failed, it gets the marker and no reason', async () => {
    expect(await rulesDetector.propose({ ...rescued, subtasks: null, failed: false })).toEqual({ boundaries: [] });
    expect(await rulesDetector.propose({ ...rescued, subtasks: null, failed: true })).toEqual({ boundaries: [], failure: { frame: 388, reason: '' } });
  });

  test('firstPass stores such a run as one unlabeled proposed segment, an empty proposal, and a rescue that is all correction', async () => {
    const rows = await firstPass({ runId: 'r', frames: 685, subtasks: null, failed: true, reasons: REASONS, segs: [{ kind: 'policy', start: 0, end: 428 }, { kind: 'correction', start: 428, end: 685 }] });
    expect(rows.subtask.map((x) => [x.label, x.subtaskId, x.startFrame, x.endFrame, x.source, x.confirmed])).toEqual([['', null, 0, 685, 'auto', false]]);
    expect(rows.proposal.proposal).toEqual({ boundaries: [], failure: { frame: 388, reason: '' } });
    expect(rows.failure).toEqual([{ runId: 'r', runFrames: 685, frame: 388, reasonId: null, source: 'auto', confirmed: false }]);
    expect(rows.drive.map((d) => [d.kind, d.startFrame, d.endFrame])).toEqual([['policy', 0, 428], ['correction', 428, 685]]);
  });

  test('a run with nothing proposed is neither suspect nor counted in agreement, whatever a person labels it', () => {
    const labelled: ComparedRun = { id: 'i', fps: 30, proposed: [], human: [{ label: 'reach', subtaskId: 'reach-id', start: 0, end: 300 }, { label: 'grasp', subtaskId: 'grasp-id', start: 300, end: 685 }] };
    expect(isSuspect(labelled)).toBe(false);
    expect(isSuspect({ ...labelled, human: [{ label: '', subtaskId: null, start: 0, end: 685 }] })).toBe(false);
    expect(agreement([labelled], SUBTASKS)).toEqual([
      { subtask: 'reach', agree: 0, total: 0 }, { subtask: 'grasp', agree: 0, total: 0 }, { subtask: 'lift', agree: 0, total: 0 }, { subtask: 'hold', agree: 0, total: 0 },
    ]);
  });
});

describe('the first-pass cuts for any number of subtasks', () => {
  test('four subtasks get the prototype cuts at 22, 42 and 66 percent', () => {
    expect(firstPassCuts(4, 685)).toEqual([0, 151, 288, 452, 685]);
    expect(firstPassCuts(4, 100)).toEqual([0, 22, 42, 66, 100]);
  });

  test('one to eight subtasks: one rule, read off the same curve', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => firstPassCuts(n, 1000))).toEqual([
      [0, 1000],
      [0, 420, 1000],
      [0, 287, 580, 1000],
      [0, 220, 420, 660, 1000],
      [0, 176, 340, 516, 728, 1000],
      [0, 147, 287, 420, 580, 773, 1000],
      [0, 126, 249, 363, 489, 626, 806, 1000],
      [0, 110, 220, 320, 420, 540, 660, 830, 1000],
    ]);
  });

  test('every cut is a whole frame inside the run, in order, for runs short and long', () => {
    for (const frames of [0, 1, 7, 100, 685, 3000]) {
      for (let n = 1; n <= 8; n++) {
        const cuts = firstPassCuts(n, frames);
        expect(cuts).toHaveLength(n + 1);
        expect([cuts[0], cuts[n]]).toEqual([0, frames]);
        expect(cuts.every((c, i) => Number.isInteger(c) && (i === 0 || c >= cuts[i - 1]))).toBe(true);
      }
    }
  });

  test('a run of a task with six subtasks is labelled end to end with no gap', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const labels = autoLabel({ e: 0, o: 's', n: 600, t: '', s: [['b', 0, 600]], tr: false }, names);
    expect(labels.task).toEqual([['a', 0, 88], ['b', 88, 172], ['c', 172, 252], ['d', 252, 348], ['e', 348, 464], ['f', 464, 600]]);
  });
});

describe('splitRescue', () => {
  test('the split is the first subtask boundary strictly inside the rescue', () => {
    expect(splitRescue({ start: 428, end: 685 }, [0, 151, 288, 452])).toBe(452);
    expect(splitRescue({ start: 100, end: 500 }, [0, 151, 288, 452])).toBe(151);
  });

  test('with no boundary inside, the whole rescue is correction', () => {
    expect(splitRescue({ start: 460, end: 685 }, [0, 151, 288, 452])).toBe(460);
    expect(splitRescue({ start: 452, end: 685 }, [0, 151, 288, 452])).toBe(452);
    expect(splitRescue({ start: 300, end: 452 }, [0, 151, 288, 452])).toBe(300);
  });
});

describe('firstPass', () => {
  test('a logged rescue is stored as recovery then correction, the labels as proposals, and the proposal next to them', async () => {
    const rows = await firstPass({
      runId: 'run-1', frames: 685, subtasks: SUBTASKS, failed: true, reasons: REASONS,
      segs: [{ kind: 'policy', start: 0, end: 428 }, { kind: 'correction', start: 428, end: 685 }],
    });
    expect(rows.drive.map((d) => [d.position, d.kind, d.startFrame, d.endFrame])).toEqual([[0, 'policy', 0, 428], [1, 'recovery', 428, 452], [2, 'correction', 452, 685]]);
    expect(rows.subtask.map((x) => [x.label, x.subtaskId, x.startFrame, x.endFrame, x.source, x.confirmed])).toEqual([
      ['reach', 'reach-id', 0, 151, 'auto', false],
      ['grasp', 'grasp-id', 151, 288, 'auto', false],
      ['lift', 'lift-id', 288, 452, 'auto', false],
      ['hold', 'hold-id', 452, 685, 'auto', false],
    ]);
    expect(rows.failure).toEqual([{ runId: 'run-1', runFrames: 685, frame: 388, reasonId: 'slip-id', source: 'auto', confirmed: false }]);
    expect(rows.proposal).toEqual({
      runId: 'run-1', detector: 'rules',
      proposal: {
        boundaries: [
          { label: 'reach', subtaskId: 'reach-id', start: 0, end: 151 },
          { label: 'grasp', subtaskId: 'grasp-id', start: 151, end: 288 },
          { label: 'lift', subtaskId: 'lift-id', start: 288, end: 452 },
          { label: 'hold', subtaskId: 'hold-id', start: 452, end: 685 },
        ],
        failure: { frame: 388, reason: 'Grasp slip' },
      },
    });
  });

  test('neighbouring human stretches are one rescue, and a log that already says recovery is kept as logged', async () => {
    const merged = await firstPass({
      runId: 'r', frames: 100, subtasks: SUBTASKS, failed: false, reasons: REASONS,
      segs: [{ kind: 'policy', start: 0, end: 10 }, { kind: 'correction', start: 10, end: 30 }, { kind: 'correction', start: 30, end: 100 }],
    });
    expect(merged.drive.map((d) => [d.kind, d.startFrame, d.endFrame])).toEqual([['policy', 0, 10], ['recovery', 10, 22], ['correction', 22, 100]]);
    const logged = await firstPass({
      runId: 'r', frames: 100, subtasks: SUBTASKS, failed: false, reasons: REASONS,
      segs: [{ kind: 'policy', start: 0, end: 10 }, { kind: 'recovery', start: 10, end: 80 }, { kind: 'correction', start: 80, end: 100 }],
    });
    expect(logged.drive.map((d) => [d.kind, d.startFrame, d.endFrame])).toEqual([['policy', 0, 10], ['recovery', 10, 80], ['correction', 80, 100]]);
  });

  test('confirmed marks every label, and an unknown detector is refused', async () => {
    const rows = await firstPass({ runId: 'r', frames: 685, subtasks: SUBTASKS, failed: true, reasons: REASONS, confirmed: true, segs: [{ kind: 'policy', start: 0, end: 428 }, { kind: 'correction', start: 428, end: 685 }] });
    expect([...rows.subtask, ...rows.failure].map((x) => x.confirmed)).toEqual([true, true, true, true, true]);
    await expect(firstPass({ runId: 'r', frames: 1, subtasks: [], failed: false, reasons: REASONS, segs: [], detector: 'nope' })).rejects.toThrow('no label detector "nope"');
  });
});

const span = (name: string, start: number, end: number): Boundary => ({ label: name, subtaskId: `${name}-id`, start, end });
const RULES = [span('reach', 0, 151), span('grasp', 151, 288), span('lift', 288, 452), span('hold', 452, 685)];
const compared = (id: string, human: Boundary[], fps = 30): ComparedRun => ({ id, fps, proposed: RULES, human });

describe('agreement between the detector and the confirmed labels', () => {
  test('0.3 s is 9 frames at 30 fps and 3 frames at 10 fps', () => {
    expect(toleranceFrames(30)).toBe(9);
    expect(toleranceFrames(10)).toBe(3);
  });

  test('a boundary 9 frames off agrees, one 10 frames off does not, and each subtask is counted by where it ends', () => {
    const runs = [
      compared('same', RULES),
      compared('nine', [span('reach', 0, 160), span('grasp', 160, 288), span('lift', 288, 452), span('hold', 452, 685)]),
      compared('ten', [span('reach', 0, 151), span('grasp', 151, 298), span('lift', 298, 452), span('hold', 452, 685)]),
    ];
    expect(agreement(runs, SUBTASKS)).toEqual([
      { subtask: 'reach', agree: 3, total: 3 },
      { subtask: 'grasp', agree: 2, total: 3 },
      { subtask: 'lift', agree: 3, total: 3 },
      { subtask: 'hold', agree: 3, total: 3 },
    ]);
    expect(runs.map((r) => isSuspect(r))).toEqual([false, false, true]);
  });

  test('a run without a subtask is not in that subtask\'s total, and a label the detector never proposed is a disagreement', () => {
    const noHold = compared('no-hold', [span('reach', 0, 151), span('grasp', 151, 288), span('lift', 288, 685)]);
    const extra = compared('extra', [...RULES.slice(0, 3), span('hold', 452, 600), { label: 'new subtask', subtaskId: null, start: 600, end: 685 }]);
    expect(agreement([noHold, extra], SUBTASKS)).toEqual([
      { subtask: 'reach', agree: 2, total: 2 },
      { subtask: 'grasp', agree: 2, total: 2 },
      { subtask: 'lift', agree: 1, total: 2 },
      { subtask: 'hold', agree: 0, total: 1 },
    ]);
    expect(isSuspect(noHold)).toBe(true);
    expect(isSuspect(extra)).toBe(true);
  });

  test('a renamed subtask is still found by its id, and an unlinked label by its name', () => {
    const renamed = compared('renamed', RULES.map((b) => ({ ...b, label: b.label.toUpperCase() })));
    expect(agreement([renamed], SUBTASKS).map((a) => a.agree)).toEqual([1, 1, 1, 1]);
    expect(isSuspect(renamed)).toBe(false);
    const byName: ComparedRun = { id: 'n', fps: 30, proposed: [{ label: 'reach', start: 0, end: 50 }], human: [{ label: 'reach', subtaskId: null, start: 0, end: 55 }] };
    expect(agreement([byName], SUBTASKS)[0]).toEqual({ subtask: 'reach', agree: 1, total: 1 });
  });

  test('the tolerance follows the run\'s frame rate', () => {
    const slow = compared('slow', [span('reach', 0, 155), span('grasp', 155, 288), span('lift', 288, 452), span('hold', 452, 685)], 10);
    expect(agreement([slow], SUBTASKS)[0]).toEqual({ subtask: 'reach', agree: 0, total: 1 });
    expect(isSuspect(slow)).toBe(true);
  });
});

describe('flagged episodes', () => {
  test('quartiles interpolate between ranks', () => {
    expect(quartiles([1, 2, 3, 4, 5])).toEqual({ q1: 2, median: 3, q3: 4 });
    expect(quartiles([4, 1, 3, 2])).toEqual({ q1: 1.75, median: 2.5, q3: 3.25 });
  });

  test('a length beyond 1.5 interquartile ranges is an outlier, in either direction', () => {
    const runs = [500, 510, 520, 530, 540, 550, 560, 1200, 40].map((frames, i) => ({ id: `r${i}`, frames }));
    // Sorted: 40, 500 to 560, 1200. Q1 = 510, Q3 = 550, so the fences are 450 and 610.
    expect([...flagEpisodes(runs)]).toEqual([['r7', ['outlier_length']], ['r8', ['outlier_length']]]);
  });

  test('low movement and jerk need the logger\'s quality_stats; a run without them is judged on length alone', () => {
    const runs = [
      { id: 'a', frames: 500, stats: { movement_sum: 100, jerk_rms: 1.0 } },
      { id: 'b', frames: 500, stats: { movement_sum: 110, jerk_rms: 1.1 } },
      { id: 'c', frames: 500, stats: { movement_sum: 90, jerk_rms: 0.9 } },
      { id: 'still', frames: 500, stats: { movement_sum: 20, jerk_rms: 1.0 } },
      { id: 'shaky', frames: 500, stats: { movement_sum: 105, jerk_rms: 4.0 } },
      { id: 'bare', frames: 500 },
      { id: 'null', frames: 500, stats: null },
    ];
    // Median movement 100, so the floor is 25. Jerk quartiles 1.0 and 1.1, so the fence is 1.25.
    expect([...flagEpisodes(runs)]).toEqual([['still', ['low_movement']], ['shaky', ['jerky']]]);
  });

  test('a pack of fewer than four episodes flags nothing, and one run can carry several flags', () => {
    expect(flagEpisodes([{ id: 'a', frames: 1 }, { id: 'b', frames: 500 }, { id: 'c', frames: 9000 }]).size).toBe(0);
    const runs = [
      ...[500, 510, 520, 530, 540].map((frames, i) => ({ id: `r${i}`, frames, stats: { movement_sum: 100, jerk_rms: 1 } })),
      { id: 'bad', frames: 30, stats: { movement_sum: 1, jerk_rms: 9 } },
    ];
    expect(flagEpisodes(runs).get('bad')).toEqual(['low_movement', 'jerky', 'outlier_length']);
  });
});

// Run #1 of the real session as the first pass stores it: the rescue 428 to 685 split at the "hold" boundary.
const doc = (): RunDoc => ({
  name: null,
  outcome: 'failed',
  outcomeSource: 'auto',
  outcomeConfirmed: false,
  quality: null,
  excluded: false,
  drive: [
    { id: 'd0', kind: 'policy', start: 0, end: 428 },
    { id: 'd1', kind: 'recovery', start: 428, end: 452 },
    { id: 'd2', kind: 'correction', start: 452, end: 685 },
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
const ctx = (): EditContext => ({ index: 1, frames: 685, subtasks: SUBTASKS, reasons: [{ id: 'slip-id', name: 'Grasp slip' }], newId: () => 'new-id' });
const drive = (d: RunDoc | null) => d!.drive.map((x) => [x.id, x.kind, x.start, x.end]);

describe('lanes: a rescue is one T1 stretch with a split inside', () => {
  test('recovery and correction read as one human lane', () => {
    expect(lanesOf(doc().drive)).toEqual([
      { human: false, start: 0, end: 428, split: 0, ids: { policy: 'd0' } },
      { human: true, start: 428, end: 685, split: 452, ids: { recovery: 'd1', correction: 'd2' } },
    ]);
    expect(lanesOf([{ id: 'c', kind: 'correction', start: 0, end: 9 }])).toEqual([{ human: true, start: 0, end: 9, split: 0, ids: { correction: 'c' } }]);
  });

  test('moving the takeover moves the edge of the rescue and keeps the split and the row ids', () => {
    expect(drive(applyEdit(doc(), { type: 'move_boundary', lane: 'drive', index: 1, frame: 400 }, ctx()))).toEqual([
      ['d0', 'policy', 0, 400], ['d1', 'recovery', 400, 452], ['d2', 'correction', 452, 685],
    ]);
  });

  test('a takeover moved past the split leaves a rescue that is all correction', () => {
    expect(drive(applyEdit(doc(), { type: 'move_boundary', lane: 'drive', index: 1, frame: 500 }, ctx()))).toEqual([['d0', 'policy', 0, 500], ['d2', 'correction', 500, 685]]);
  });

  test('the drive lane has one boundary here, as on the T1 timeline', () => {
    expect(() => applyEdit(doc(), { type: 'move_boundary', lane: 'drive', index: 2, frame: 500 }, ctx())).toThrow('the drive lane has no boundary 2');
  });
});

describe('the Review pro edits', () => {
  test('move_split moves where recovery ends, clamps to the rescue, and can remove or restore the recovery row', () => {
    expect(drive(applyEdit(doc(), { type: 'move_split', rescue: 0, frame: 500 }, ctx()))).toEqual([['d0', 'policy', 0, 428], ['d1', 'recovery', 428, 500], ['d2', 'correction', 500, 685]]);
    const none = applyEdit(doc(), { type: 'move_split', rescue: 0, frame: 0 }, ctx())!;
    expect(drive(none)).toEqual([['d0', 'policy', 0, 428], ['d2', 'correction', 428, 685]]);
    expect(drive(applyEdit(none, { type: 'move_split', rescue: 0, frame: 440 }, ctx()))).toEqual([['d0', 'policy', 0, 428], ['new-id', 'recovery', 428, 440], ['d2', 'correction', 440, 685]]);
    expect(drive(applyEdit(doc(), { type: 'move_split', rescue: 0, frame: 9999 }, ctx()))).toEqual([['d0', 'policy', 0, 428], ['d1', 'recovery', 428, 685]]);
    expect(applyEdit(doc(), { type: 'move_split', rescue: 0, frame: 452 }, ctx())).toBeNull();
    expect(() => applyEdit(doc(), { type: 'move_split', rescue: 1, frame: 500 }, ctx())).toThrow('the run has no rescue 1');
  });

  test('confirm_labels confirms the outcome and every label and keeps who made them', () => {
    const next = applyEdit(doc(), { type: 'confirm_labels' }, ctx())!;
    expect(next.outcomeConfirmed).toBe(true);
    expect(next.outcomeSource).toBe('auto');
    expect(next.subtask.map((x) => [x.source, x.confirmed])).toEqual([['auto', true], ['auto', true], ['auto', true], ['auto', true]]);
    expect(next.failure).toEqual({ frame: 388, reasonId: 'slip-id', source: 'auto', confirmed: true });
    expect(applyEdit(next, { type: 'confirm_labels' }, ctx())).toBeNull();
  });

  test('an edit confirms what it touches and nothing else', () => {
    const moved = applyEdit(doc(), { type: 'move_boundary', lane: 'subtask', index: 1, frame: 140 }, ctx())!;
    expect(moved.subtask.map((x) => [x.source, x.confirmed])).toEqual([['human', true], ['human', true], ['auto', false], ['auto', false]]);
    expect(moved.outcomeConfirmed).toBe(false);
    const judged = applyEdit(doc(), { type: 'set_outcome', outcome: 'failed' }, ctx())!;
    expect([judged.outcomeSource, judged.outcomeConfirmed]).toEqual(['human', true]);
    expect(judged.subtask.every((x) => !x.confirmed)).toBe(true);
  });

  test('set_quality and set_excluded set one field and are no edit when it already holds', () => {
    expect(applyEdit(doc(), { type: 'set_quality', quality: 4 }, ctx())!.quality).toBe(4);
    expect(applyEdit({ ...doc(), quality: 4 }, { type: 'set_quality', quality: null }, ctx())!.quality).toBeNull();
    expect(applyEdit(doc(), { type: 'set_quality', quality: null }, ctx())).toBeNull();
    expect(applyEdit(doc(), { type: 'set_excluded', excluded: true }, ctx())!.excluded).toBe(true);
    expect(applyEdit(doc(), { type: 'set_excluded', excluded: false }, ctx())).toBeNull();
  });

  test('set_subtask_segments replaces the lane with human labels and refuses a lane with a gap or the wrong length', () => {
    const next = applyEdit(doc(), { type: 'set_subtask_segments', segments: [{ label: 'reach', start: 0, end: 300 }, { label: 'regrasp', start: 300, end: 685 }] }, ctx())!;
    expect(next.subtask).toEqual([
      { id: 's0', label: 'reach', subtaskId: 'reach-id', start: 0, end: 300, source: 'human', confirmed: true },
      { id: 's1', label: 'regrasp', subtaskId: null, start: 300, end: 685, source: 'human', confirmed: true },
    ]);
    const gap = { type: 'set_subtask_segments' as const, segments: [{ label: 'reach', start: 0, end: 300 }, { label: 'hold', start: 301, end: 685 }] };
    expect(() => applyEdit(doc(), gap, ctx())).toThrow(EditError);
    expect(() => applyEdit(doc(), { type: 'set_subtask_segments', segments: [{ label: 'reach', start: 0, end: 600 }] }, ctx())).toThrow('must cover the run');
  });

  test('failure events are placed inside the run in frame order, moved and deleted by id, and the same placement twice is one event (SPEC B6)', () => {
    const a = '00000000-0000-4000-8000-00000000000a';
    const b = '00000000-0000-4000-8000-00000000000b';
    const c = '00000000-0000-4000-8000-00000000000c';
    const one = applyEdit(doc(), { type: 'add_failure_event', eventId: b, kind: 'collision', frame: 300 }, ctx())!;
    const two = applyEdit(one, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 120 }, ctx())!;
    const three = applyEdit(two, { type: 'add_failure_event', eventId: c, kind: 'wrong_grasp', frame: 9999 }, ctx())!;
    expect(three.events).toEqual([{ id: a, kind: 'drop', frame: 120 }, { id: b, kind: 'collision', frame: 300 }, { id: c, kind: 'wrong_grasp', frame: 684 }]);
    // Nothing else of the run changes: an event is not the failure marker, and it does not make the run failed or labelled by hand.
    expect({ ...three, events: [] }).toEqual(doc());
    expect(applyEdit(three, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 5 }, ctx())).toBeNull();

    const moved = applyEdit(three, { type: 'move_failure_event', eventId: a, frame: 500 }, ctx())!;
    expect(moved.events.map((x) => [x.id, x.frame])).toEqual([[b, 300], [a, 500], [c, 684]]);
    expect(applyEdit(three, { type: 'move_failure_event', eventId: a, frame: -40 }, ctx())!.events[0]).toEqual({ id: a, kind: 'drop', frame: 0 });
    expect(applyEdit(three, { type: 'move_failure_event', eventId: a, frame: 120 }, ctx())).toBeNull();
    expect(() => applyEdit(three, { type: 'move_failure_event', eventId: 'nope', frame: 1 }, ctx())).toThrow('the run has no such failure event');

    expect(applyEdit(three, { type: 'delete_failure_event', eventId: b }, ctx())!.events.map((x) => x.id)).toEqual([a, c]);
    expect(applyEdit(three, { type: 'delete_failure_event', eventId: 'nope' }, ctx())).toBeNull();

    // Two events of one kind on one frame are two events, in the order of their ids.
    const twice = applyEdit(two, { type: 'add_failure_event', eventId: c, kind: 'drop', frame: 120 }, ctx())!;
    expect(twice.events.map((x) => x.id)).toEqual([a, c, b]);
    const full: RunDoc = { ...doc(), events: Array.from({ length: 50 }, (_, i) => ({ id: `e${i}`, kind: 'drop' as const, frame: i })) };
    expect(() => applyEdit(full, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 1 }, ctx())).toThrow('a run holds at most 50 failure events');
  });

  test('a doc logged by code that does not know failure events leaves the events the run has now, and one that knows them writes its own back', () => {
    const current: RunDoc = { ...doc(), events: [{ id: 'e1', kind: 'drop', frame: 40 }] };
    const older: Partial<RunDoc> = doc();
    delete older.events;
    expect(restoredDoc(older as never, current).events).toEqual([{ id: 'e1', kind: 'drop', frame: 40 }]);
    expect(restoredDoc(doc(), current).events).toEqual([]);
    expect(restoredDoc({ ...doc(), events: [{ id: 'e2', kind: 'collision', frame: 7 }] }, current).events).toEqual([{ id: 'e2', kind: 'collision', frame: 7 }]);
  });

  test('a doc logged before Review pro comes back with the flags the run has now', () => {
    const current: RunDoc = { ...doc(), outcomeConfirmed: true, quality: 3, excluded: true, subtask: doc().subtask.map((x) => ({ ...x, confirmed: x.id !== 's3' })) };
    const old = {
      name: 'old', outcome: 'failed' as const, drive: doc().drive,
      subtask: [
        { id: 's0', label: 'reach', subtaskId: null, start: 0, end: 452, source: 'auto' as const },
        { id: 's3', label: 'hold', subtaskId: null, start: 452, end: 600, source: 'auto' as const },
        { id: 'gone', label: 'x', subtaskId: null, start: 600, end: 685, source: 'human' as const },
      ],
      failure: { frame: 10, reasonId: null, source: 'auto' as const },
    };
    const back = restoredDoc(old as never, current);
    expect([back.name, back.outcomeSource, back.outcomeConfirmed, back.quality, back.excluded]).toEqual(['old', 'auto', true, 3, true]);
    expect(back.subtask.map((x) => x.confirmed)).toEqual([true, false, true]);
    expect(back.failure).toEqual({ frame: 10, reasonId: null, source: 'auto', confirmed: false });
    expect(restoredDoc(doc(), current)).toEqual(doc());
  });
});

describe('request validation of the Review pro routes', () => {
  test('quality is 1 to 5 or null', () => {
    expect(reviewEdit.safeParse({ type: 'set_quality', quality: 5 }).success).toBe(true);
    expect(reviewEdit.safeParse({ type: 'set_quality', quality: null }).success).toBe(true);
    expect(reviewEdit.safeParse({ type: 'set_quality', quality: 0 }).success).toBe(false);
    expect(reviewEdit.safeParse({ type: 'set_quality', quality: 6 }).success).toBe(false);
    expect(reviewEdit.safeParse({ type: 'set_quality', quality: 2.5 }).success).toBe(false);
  });

  test('a bulk edit takes the T1 looks, needs at least one run and no run twice, and carries only edits that suit many runs', () => {
    const id = '8c5f1c1e-6f1d-4f43-9d0a-0d5c0f6f2f11';
    const run = '1c5f1c1e-6f1d-4f43-9d0a-0d5c0f6f2f12';
    expect(bulkEditRequest.safeParse({ id, runIds: [run], edit: { type: 'set_outcome', outcome: 's' } }).success).toBe(true);
    expect(bulkEditRequest.safeParse({ id, runIds: [run], edit: { type: 'set_outcome', outcome: 'aborted' } }).success).toBe(true);
    expect(bulkEditRequest.safeParse({ id, runIds: [], edit: { type: 'confirm_labels' } }).success).toBe(false);
    expect(bulkEditRequest.safeParse({ id, runIds: [run, run], edit: { type: 'confirm_labels' } }).success).toBe(false);
    expect(bulkEditRequest.safeParse({ id, runIds: [run], edit: { type: 'rename', name: 'x' } }).success).toBe(false);
  });

  test('a range runs from a lower to a higher run number', () => {
    const base = { id: '8c5f1c1e-6f1d-4f43-9d0a-0d5c0f6f2f11', sourceRunId: '1c5f1c1e-6f1d-4f43-9d0a-0d5c0f6f2f12', apply: { type: 'boundaries' } };
    expect(applyRangeRequest.safeParse({ ...base, from: 3, to: 9 }).success).toBe(true);
    expect(applyRangeRequest.safeParse({ ...base, from: 9, to: 3 }).success).toBe(false);
    expect(applyRangeRequest.safeParse({ ...base, from: 0, to: 0, apply: { type: 'relabel', index: 1, label: ' ' } }).success).toBe(false);
  });

  test('the manifest takes optional quality_stats and refuses a negative one', () => {
    const base = { frames: 10, fps_measured: { mean: 30, min: 30, max: 30 }, duration_s: 0.33, features_present: [], cameras: [], drivers: [], has_policy_action: true, task: 't', files: [] };
    expect(manifest.parse(base).quality_stats).toBeUndefined();
    expect(manifest.parse({ ...base, quality_stats: { movement_sum: 12.5, jerk_rms: 0.4 } }).quality_stats).toEqual({ movement_sum: 12.5, jerk_rms: 0.4 });
    expect(manifest.parse({ ...base, quality_stats: { movement_sum: 3 } }).quality_stats).toEqual({ movement_sum: 3 });
    expect(manifest.safeParse({ ...base, quality_stats: { jerk_rms: -1 } }).success).toBe(false);
  });
});

describe('the facts of the open pack in the store', () => {
  const facts = (packId: string) => ({ packId, counts: null, suspects: ['r1'], flagged: [{ runId: 'r2', flags: ['jerky' as const] }] });
  const start = () => {
    const state = initialState();
    state.packs[0].id = 'p0';
    state.packs[1].id = 'p1';
    return reducer(state, { type: 'server/facts', facts: facts('p0') });
  };

  test('facts of the open pack are kept, facts of another pack are dropped', () => {
    expect(start().review.facts).toEqual(facts('p0'));
    expect(reducer(start(), { type: 'server/facts', facts: facts('p1') }).review.facts).toEqual(facts('p0'));
  });

  test('picking the pack that is already open keeps its facts; picking another clears them until the server has said', () => {
    expect(reducer(start(), { type: 'review/setPack', pack: 0 }).review.facts).toEqual(facts('p0'));
    expect(reducer(start(), { type: 'review/setPack', pack: 1 }).review.facts).toBeNull();
  });
});
