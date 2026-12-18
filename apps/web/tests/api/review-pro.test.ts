import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { ApiRun, Bootstrap } from '../../lib/contract';
import type { ReviewEdit } from '../../lib/server/contract';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, dump, type TestDatabase } from '../server/database';

// Review pro (SPEC B3, B7, B15, B16) against `next start` and a real Postgres.

const TODAY = '2026-11-12';
const CONFIRMED = { source: 'auto', state: 'confirmed' };
const PROPOSED = { source: 'auto', state: 'proposed' };
const BY_HAND = { source: 'human', state: 'confirmed' };

let database: TestDatabase;
let app: App;

async function fresh() {
  database = await createSeededDatabase();
  app = await startApp(database.url);
}
async function done() {
  await app.stop();
  await database.drop();
}
const boot = async (): Promise<Bootstrap> => (await app.api(`/api/bootstrap?today=${TODAY}`)).body;
const packs = async () => (await boot()).state.packs;
const post = (path: string, body: object = {}, id: string = randomUUID()) => app.api(path, { body: { id, ...body } });
const edit = (runId: string, e: ReviewEdit, id?: string) => post(`/api/runs/${runId}/edits`, { edit: e }, id);
const undo = (runId: string, id?: string) => post(`/api/runs/${runId}/undo`, {}, id);
const redo = (runId: string, id?: string) => post(`/api/runs/${runId}/redo`, {}, id);
const get = async (path: string) => (await app.api(path)).body;
const runOf = async (runId: string): Promise<ApiRun> => (await get(`/api/runs/${runId}`)).run;

async function runRows(runId: string) {
  const one = async (sql: string) => (await database.query<{ row: string }>(sql, [runId])).map((r) => r.row);
  return {
    run: await one(`select (name, outcome, outcome_source, outcome_confirmed, quality, excluded)::text as row from run where id = $1`),
    drive: await one(`select t::text as row from drive_segment t where run_id = $1 order by position`),
    subtask: await one(`select t::text as row from subtask_segment t where run_id = $1 order by position`),
    failure: await one(`select t::text as row from failure t where run_id = $1`),
  };
}

beforeAll(() => buildApp());

describe('label state in the bootstrap', () => {
  beforeAll(fresh);
  afterAll(done);

  test('the real session is labelled and confirmed, with each rescue split into recovery and correction', async () => {
    const [real] = await packs();
    expect(real.runs.map((r) => r.review!.labelled)).toEqual(Array.from({ length: 40 }, () => true));
    // Run #1: takeover at 428, "hold" starts at 452. The T1 lanes still show one rescue stretch.
    expect(real.runs[1].s).toEqual([['b', 0, 428], ['e', 428, 257]]);
    expect(real.runs[1].labels!.drive).toEqual([['b', 0, 428], ['e', 428, 685]]);
    expect(real.runs[1].review).toEqual({
      labelled: true, outcome: CONFIRMED, task: [CONFIRMED, CONFIRMED, CONFIRMED, CONFIRMED], fail: CONFIRMED,
      detector: 'rules', quality: null, excluded: false, rescues: [{ start: 428, split: 452, end: 685 }],
    });
    expect(real.runs[0].review).toEqual({ labelled: true, outcome: CONFIRMED, task: [CONFIRMED, CONFIRMED, CONFIRMED, CONFIRMED], detector: 'rules', quality: null, excluded: false, rescues: [] });
    // Run #10: takeover at 901, after the last subtask boundary at 817, so the whole rescue is correction.
    expect(real.runs[10].review!.rescues).toEqual([{ start: 901, split: 901, end: 1238 }]);
  });

  test('the example packs are proposals', async () => {
    const all = await packs();
    expect(all.slice(1).map((p) => p.runs.filter((r) => r.review!.labelled).length)).toEqual([0, 0, 0]);
    expect(all[1].runs[0].review).toMatchObject({ labelled: false, outcome: PROPOSED, task: [PROPOSED, PROPOSED, PROPOSED, PROPOSED] });
  });
});

describe('redo', () => {
  beforeAll(fresh);
  afterAll(done);

  test('redo writes back exactly what undo took away, and every answer carries both depths', async () => {
    const run = (await packs())[0].runs[1];
    const original = await runRows(run.id);
    expect((await edit(run.id, { type: 'move_failure', frame: 100 })).body).toMatchObject({ applied: true, undoDepth: 1, redoDepth: 0 });
    const edited = await runRows(run.id);
    expect(edited).not.toEqual(original);

    expect((await undo(run.id)).body).toMatchObject({ applied: true, undoDepth: 0, redoDepth: 1, run: { labels: { fail: 388 } } });
    expect(await runRows(run.id)).toEqual(original);
    expect((await redo(run.id)).body).toMatchObject({ applied: true, undoDepth: 1, redoDepth: 0, run: { labels: { fail: 100 } } });
    expect(await runRows(run.id)).toEqual(edited);
    expect(await redo(run.id)).toMatchObject({ status: 409, body: { error: 'conflict', reason: 'nothing to redo on this run' } });
    expect(await get(`/api/runs/${run.id}`)).toMatchObject({ undoDepth: 1, redoDepth: 0 });
  });

  test('redo walks forward through the undone edits, oldest first', async () => {
    const run = (await packs())[0].runs[10];
    await edit(run.id, { type: 'rename', name: 'first' });
    const afterOne = await runRows(run.id);
    await edit(run.id, { type: 'set_quality', quality: 2 });
    const afterTwo = await runRows(run.id);
    await undo(run.id);
    expect((await undo(run.id)).body).toMatchObject({ undoDepth: 0, redoDepth: 2 });

    expect((await redo(run.id)).body).toMatchObject({ undoDepth: 1, redoDepth: 1, run: { name: 'first', review: { quality: null } } });
    expect(await runRows(run.id)).toEqual(afterOne);
    expect((await redo(run.id)).body).toMatchObject({ undoDepth: 2, redoDepth: 0, run: { name: 'first', review: { quality: 2 } } });
    expect(await runRows(run.id)).toEqual(afterTwo);
  });

  test('a new edit after an undo clears the redo stack', async () => {
    const run = (await packs())[0].runs[15];
    await edit(run.id, { type: 'rename', name: 'gone' });
    expect((await undo(run.id)).body.redoDepth).toBe(1);
    expect((await edit(run.id, { type: 'rename', name: 'kept' })).body).toMatchObject({ undoDepth: 1, redoDepth: 0, run: { name: 'kept' } });
    expect((await redo(run.id)).status).toBe(409);
    expect((await runOf(run.id)).name).toBe('kept');
    expect(await database.query(`select edit->>'name' as name, undone_at is not null as undone, discarded_at is not null as discarded from edit_log where run_id = $1 order by seq`, [run.id])).toEqual([
      { name: 'gone', undone: true, discarded: true },
      { name: 'kept', undone: false, discarded: false },
    ]);
  });

  test('a replayed redo id, or an undo id replayed after the redo, changes nothing', async () => {
    const run = (await packs())[0].runs[16];
    await edit(run.id, { type: 'rename', name: 'named' });
    const undoId = randomUUID();
    const redoId = randomUUID();
    await undo(run.id, undoId);
    expect((await redo(run.id, redoId)).body).toMatchObject({ applied: true, undoDepth: 1, redoDepth: 0 });
    expect((await redo(run.id, redoId)).body).toMatchObject({ applied: false, undoDepth: 1, redoDepth: 0, run: { name: 'named' } });
    expect((await undo(run.id, undoId)).body).toMatchObject({ applied: false, undoDepth: 1, redoDepth: 0, run: { name: 'named' } });
  });

  test('a batch carries redo and confirm, and a redo with nothing to redo does not stop it', async () => {
    const run = (await packs())[1].runs[5];
    const batch = await app.api('/api/batch', {
      body: { requests: [
        { path: `/api/runs/${run.id}/redo`, body: { id: randomUUID() } },
        { path: `/api/runs/${run.id}/confirm`, body: { id: randomUUID() } },
      ] },
    });
    expect(batch.body).toEqual({ applied: 2 });
    expect((await runOf(run.id)).review!.labelled).toBe(true);
  });
});

describe('proposed and confirmed labels', () => {
  beforeAll(fresh);
  afterAll(done);

  test('one call confirms a run\'s proposals; it is an edit, so undo takes it back', async () => {
    const run = (await packs())[1].runs[0];
    const id = randomUUID();
    const confirmed = await post(`/api/runs/${run.id}/confirm`, {}, id);
    expect(confirmed.body).toMatchObject({ applied: true, undoDepth: 1, run: { review: { labelled: true, outcome: CONFIRMED, task: [CONFIRMED, CONFIRMED, CONFIRMED, CONFIRMED] } } });
    expect((await post(`/api/runs/${run.id}/confirm`, {}, id)).body).toMatchObject({ applied: false, undoDepth: 1 });
    expect((await post(`/api/runs/${run.id}/confirm`)).body).toMatchObject({ applied: false, undoDepth: 1 });
    expect((await undo(run.id)).body.run.review).toMatchObject({ labelled: false, outcome: PROPOSED, task: [PROPOSED, PROPOSED, PROPOSED, PROPOSED] });
  });

  test('an edit confirms only what it touches, so the run is labelled once the rest is confirmed', async () => {
    const run = (await packs())[1].runs[1];
    const moved = (await edit(run.id, { type: 'move_boundary', lane: 'subtask', index: 1, frame: 50 })).body.run.review;
    expect(moved).toMatchObject({ labelled: false, outcome: PROPOSED, task: [BY_HAND, BY_HAND, PROPOSED, PROPOSED] });
    const judged = (await edit(run.id, { type: 'set_outcome', outcome: 'autonomous_success' })).body.run.review;
    expect(judged).toMatchObject({ labelled: false, outcome: BY_HAND });
    const all = (await edit(run.id, { type: 'confirm_labels' })).body.run.review;
    expect(all).toMatchObject({ labelled: true, outcome: BY_HAND, task: [BY_HAND, BY_HAND, CONFIRMED, CONFIRMED] });
  });

  test('a run saved from the Run screen has a person\'s outcome and proposed labels, and is the next unlabelled one', async () => {
    expect(await get('/api/review/next-unlabelled')).toEqual({ runId: null, packId: null, index: null, remaining: 0 });
    const all = await packs();
    const saved = await post('/api/runs', { model: 'pi0.5 LoRA v2', planner: '', outcome: 's', frames: 300, segs: [['b', 0, 300]], clock: '14:05', date: TODAY, currentPackId: all[0].id });
    expect(saved.body.run.review).toMatchObject({ labelled: false, outcome: BY_HAND, task: [PROPOSED, PROPOSED, PROPOSED, PROPOSED] });
    expect(await get('/api/review/next-unlabelled')).toEqual({ runId: saved.body.run.id, packId: all[0].id, index: 40, remaining: 1 });
    await post(`/api/runs/${saved.body.run.id}/confirm`);
    expect(await get('/api/review/next-unlabelled')).toEqual({ runId: null, packId: null, index: null, remaining: 0 });
  });

  test('next unlabelled of one pack is its most recent unlabelled run, example or not', async () => {
    const example = (await packs())[2];
    // The example pack's last run started last.
    expect(await get(`/api/review/next-unlabelled?pack=${example.id}`)).toEqual({ runId: example.runs[19].id, packId: example.id, index: 19, remaining: 20 });
    await post(`/api/runs/${example.runs[19].id}/confirm`);
    expect(await get(`/api/review/next-unlabelled?pack=${example.id}`)).toEqual({ runId: example.runs[18].id, packId: example.id, index: 18, remaining: 19 });
    expect(await app.api(`/api/review/next-unlabelled?pack=${randomUUID()}`)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect((await app.api('/api/review/next-unlabelled?pack=nope')).status).toBe(400);
  });
});

describe('agreement and suspect labels', () => {
  beforeAll(fresh);
  afterAll(done);
  const perSubtask = (reach: number[], grasp: number[], lift: number[], hold: number[]) =>
    [['reach', reach], ['grasp', grasp], ['lift', lift], ['hold', hold]].map(([subtask, [agree, total]]) => ({ subtask, agree, total }));

  test('on the untouched seed the rules agree with all 40 labelled runs, and the example packs are not counted', async () => {
    expect(await get('/api/review/agreement')).toEqual({
      detector: 'rules', toleranceS: 0.3, runs: 40, agreement: perSubtask([40, 40], [40, 40], [40, 40], [40, 40]), suspects: [],
    });
    expect(await get('/api/review/suspects')).toEqual({ detector: 'rules', toleranceS: 0.3, runs: 40, runIds: [] });
  });

  test('a boundary moved 9 frames still agrees; one moved 10 frames does not, and its run is suspect', async () => {
    const real = (await packs())[0];
    // Run #1 ends "reach" at 151, run #3 (715 frames) at 157.
    await edit(real.runs[1].id, { type: 'move_boundary', lane: 'subtask', index: 1, frame: 160 });
    expect(await get('/api/review/agreement')).toMatchObject({ agreement: perSubtask([40, 40], [40, 40], [40, 40], [40, 40]), suspects: [] });

    await edit(real.runs[3].id, { type: 'move_boundary', lane: 'subtask', index: 1, frame: 167 });
    expect(await get('/api/review/agreement')).toEqual({
      detector: 'rules', toleranceS: 0.3, runs: 40, agreement: perSubtask([39, 40], [40, 40], [40, 40], [40, 40]), suspects: [real.runs[3].id],
    });
    expect(await get(`/api/review/suspects?pack=${real.id}`)).toEqual({ detector: 'rules', toleranceS: 0.3, runs: 40, runIds: [real.runs[3].id] });
  });

  test('a run that lost a subtask leaves that subtask\'s total, and a renamed subtask is still compared', async () => {
    const real = (await packs())[0];
    await edit(real.runs[5].id, { type: 'delete_subtask_segment', index: 3 });
    await app.api('/api/station/actions', { body: { id: randomUUID(), action: { type: 'subtask/rename', task: 0, sub: 0, name: 'approach' } } });
    const answer = await get('/api/review/agreement');
    // Deleting "hold" hands its frames to "lift", which now ends at the end of the run.
    expect(answer.agreement).toEqual([
      { subtask: 'approach', agree: 39, total: 40 }, { subtask: 'grasp', agree: 40, total: 40 }, { subtask: 'lift', agree: 39, total: 40 }, { subtask: 'hold', agree: 39, total: 39 },
    ]);
    expect(answer.suspects).toEqual([real.runs[3].id, real.runs[5].id]);
  });

  test('a named pack is counted on its own, and only its labelled runs', async () => {
    const example = (await packs())[1];
    expect(await get(`/api/review/agreement?pack=${example.id}`)).toMatchObject({ runs: 0, agreement: perSubtask([0, 0], [0, 0], [0, 0], [0, 0]).map((a) => ({ ...a, subtask: a.subtask === 'reach' ? 'approach' : a.subtask })), suspects: [] });
    await post(`/api/runs/${example.runs[0].id}/confirm`);
    expect((await get(`/api/review/agreement?pack=${example.id}`)).agreement.map((a: { agree: number; total: number }) => [a.agree, a.total])).toEqual([[1, 1], [1, 1], [1, 1], [1, 1]]);
    expect((await app.api(`/api/review/agreement?pack=${randomUUID()}`)).status).toBe(404);
  });
});

describe('outcome filters and the override log', () => {
  beforeAll(fresh);
  afterAll(done);

  test('the filter counts of every pack, and of one', async () => {
    const all = await packs();
    expect(await get('/api/review/counts')).toEqual({
      packs: [
        { packId: all[0].id, all: 40, autonomous: 31, helped: 0, failed: 9, aborted: 0 },
        { packId: all[1].id, all: 20, autonomous: 17, helped: 0, failed: 3, aborted: 0 },
        { packId: all[2].id, all: 20, autonomous: 10, helped: 0, failed: 10, aborted: 0 },
        { packId: all[3].id, all: 20, autonomous: 14, helped: 0, failed: 6, aborted: 0 },
      ],
    });
    expect(await get(`/api/review/counts?pack=${all[2].id}`)).toEqual({ packs: [{ packId: all[2].id, all: 20, autonomous: 10, helped: 0, failed: 10, aborted: 0 }] });
    expect((await app.api(`/api/review/counts?pack=${randomUUID()}`)).status).toBe(404);
  });

  test('a hand override is logged with who and when, also when undo or redo makes it; the same outcome again is not an override', async () => {
    const real = (await packs())[0];
    const run = real.runs[1];
    const before = Date.now();
    await edit(run.id, { type: 'set_outcome', outcome: 'completed_with_help' });
    await edit(run.id, { type: 'set_outcome', outcome: 'completed_with_help' });
    await edit(run.id, { type: 'set_outcome', outcome: 'aborted' });
    await undo(run.id);
    await redo(run.id);
    const { overrides } = await get(`/api/runs/${run.id}/overrides`);
    expect(overrides.map((o: { from: string; to: string; by: string }) => [o.from, o.to, o.by])).toEqual([
      ['failed', 'completed_with_help', 'gate-user'],
      ['completed_with_help', 'aborted', 'gate-user'],
      ['aborted', 'completed_with_help', 'gate-user'],
      ['completed_with_help', 'aborted', 'gate-user'],
    ]);
    for (const o of overrides) expect(Math.abs(new Date(o.at).getTime() - before)).toBeLessThan(60_000);
    expect(await get(`/api/review/counts?pack=${real.id}`)).toEqual({ packs: [{ packId: real.id, all: 40, autonomous: 31, helped: 0, failed: 8, aborted: 1 }] });
    expect((await get(`/api/runs/${real.runs[0].id}/overrides`)).overrides).toEqual([]);
    expect((await app.api(`/api/runs/${randomUUID()}/overrides`)).status).toBe(404);
  });
});

describe('bulk labeling', () => {
  beforeAll(fresh);
  afterAll(done);

  test('one Success press over many runs resolves per run by who drove, in one request with one undo entry each', async () => {
    const real = (await packs())[0];
    const [clean, rescued, other] = [real.runs[0], real.runs[1], real.runs[10]];
    const id = randomUUID();
    const bulk = await post('/api/review/bulk-outcome', { runIds: [rescued.id, clean.id], outcome: 's' }, id);
    expect(bulk.status).toBe(200);
    expect(bulk.body.applied).toBe(2);
    expect(bulk.body.runs.map((r: { run: ApiRun; undoDepth: number; redoDepth: number }) => [r.run.id, r.run.outcome, r.run.review!.outcome, r.undoDepth, r.redoDepth])).toEqual([
      [rescued.id, 'completed_with_help', BY_HAND, 1, 0],
      [clean.id, 'autonomous_success', BY_HAND, 1, 0],
    ]);
    expect(await database.query(`select from_outcome, to_outcome from outcome_override`)).toEqual([{ from_outcome: 'failed', to_outcome: 'completed_with_help' }]);

    const replay = await post('/api/review/bulk-outcome', { runIds: [rescued.id, clean.id], outcome: 's' }, id);
    expect(replay.body.applied).toBe(0);
    expect(replay.body.runs).toEqual(bulk.body.runs);
    expect(await database.query(`select count(*)::int as n from edit_log`)).toEqual([{ n: 2 }]);

    expect((await undo(rescued.id)).body.run.outcome).toBe('failed');
    expect((await runOf(clean.id)).review!.outcome).toEqual(BY_HAND);
    expect((await runOf(other.id)).outcome).toBe('failed');
  });

  test('a four-value outcome is taken as it is, and one unknown run refuses the whole request', async () => {
    const real = (await packs())[0];
    const ids = [real.runs[20].id, real.runs[21].id];
    const aborted = await post('/api/review/bulk-outcome', { runIds: ids, outcome: 'aborted' });
    expect(aborted.body.runs.map((r: { run: ApiRun }) => r.run.outcome)).toEqual(['aborted', 'aborted']);

    const before = await dump(database);
    expect(await post('/api/review/bulk-outcome', { runIds: [real.runs[22].id, randomUUID()], outcome: 'f' })).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await post('/api/review/bulk-outcome', { runIds: [], outcome: 'f' })).toMatchObject({ status: 400 });
    expect(await post('/api/review/bulk-outcome', { runIds: ids, outcome: 'rescued' })).toMatchObject({ status: 400 });
    expect(await dump(database)).toEqual(before);
  });

  test('the general bulk route confirms, rates and excludes many runs at once', async () => {
    const example = (await packs())[3];
    const ids = example.runs.slice(0, 3).map((r) => r.id);
    expect((await post('/api/review/bulk', { runIds: ids, edit: { type: 'confirm_labels' } })).body.runs.map((r: { run: ApiRun }) => r.run.review!.labelled)).toEqual([true, true, true]);
    expect((await post('/api/review/bulk', { runIds: ids, edit: { type: 'set_quality', quality: 4 } })).body.runs.map((r: { run: ApiRun }) => r.run.review!.quality)).toEqual([4, 4, 4]);
    const excluded = await post('/api/review/bulk', { runIds: ids.slice(0, 2), edit: { type: 'set_excluded', excluded: true } });
    expect(excluded.body.applied).toBe(2);
    expect((await packs())[3].runs.slice(0, 3).map((r) => r.review!.excluded)).toEqual([true, true, false]);
    expect((await post('/api/review/bulk', { runIds: ids, edit: { type: 'rename', name: 'x' } })).status).toBe(400);
  });

  test('apply to range scales one run\'s boundaries onto the others of its pack', async () => {
    const real = (await packs())[0];
    // Run #0 is 337 frames long, run #1 685 and run #2 397.
    await edit(real.runs[0].id, { type: 'set_subtask_segments', segments: [{ label: 'reach', start: 0, end: 100 }, { label: 'grasp', start: 100, end: 200 }, { label: 'hold', start: 200, end: 337 }] });
    const id = randomUUID();
    const ranged = await post('/api/review/apply-range', { sourceRunId: real.runs[0].id, from: 0, to: 2, apply: { type: 'boundaries' } }, id);
    expect(ranged.status).toBe(200);
    expect(ranged.body.applied).toBe(2);
    expect(ranged.body.runs.map((r: { run: ApiRun; undoDepth: number }) => [r.run.e, r.run.labels!.task, r.undoDepth])).toEqual([
      [1, [['reach', 0, 203], ['grasp', 203, 407], ['hold', 407, 685]], 1],
      [2, [['reach', 0, 118], ['grasp', 118, 236], ['hold', 236, 397]], 1],
    ]);
    expect(ranged.body.runs[0].run.review.task).toEqual([BY_HAND, BY_HAND, BY_HAND]);
    expect((await post('/api/review/apply-range', { sourceRunId: real.runs[0].id, from: 0, to: 2, apply: { type: 'boundaries' } }, id)).body.applied).toBe(0);
    expect((await runOf(real.runs[3].id)).labels!.task).toHaveLength(4);
    expect((await undo(real.runs[2].id)).body.run.labels.task).toEqual([['reach', 0, 87], ['grasp', 87, 167], ['lift', 167, 262], ['hold', 262, 397]]);
  });

  test('apply to range relabels the same segment on every run of the range that has it', async () => {
    const real = (await packs())[0];
    // Runs #0 and #1 have three segments since the last test, run #2 has four again.
    const ranged = await post('/api/review/apply-range', { sourceRunId: real.runs[0].id, from: 0, to: 2, apply: { type: 'relabel', index: 3, label: 'settle' } });
    expect(ranged.body.applied).toBe(1);
    expect(ranged.body.runs.map((r: { run: ApiRun }) => r.run.labels!.task.map((t) => t[0]))).toEqual([['reach', 'grasp', 'hold'], ['reach', 'grasp', 'hold'], ['reach', 'grasp', 'lift', 'settle']]);
    expect((await boot()).state.tasks[0].subtasks.map((x) => x.name)).toEqual(['reach', 'grasp', 'lift', 'hold', 'settle']);
    expect(await post('/api/review/apply-range', { sourceRunId: randomUUID(), from: 0, to: 2, apply: { type: 'boundaries' } })).toMatchObject({ status: 404 });
    expect(await post('/api/review/apply-range', { sourceRunId: real.runs[0].id, from: 2, to: 0, apply: { type: 'boundaries' } })).toMatchObject({ status: 400 });
  });
});

describe('quality, exclusion, flags and the recovery split', () => {
  beforeAll(fresh);
  afterAll(done);

  test('a quality of 1 to 5 is kept and cleared, and anything else is refused', async () => {
    const run = (await packs())[0].runs[0];
    expect((await edit(run.id, { type: 'set_quality', quality: 5 })).body.run.review.quality).toBe(5);
    expect(await database.query(`select quality from run where id = $1`, [run.id])).toEqual([{ quality: 5 }]);
    expect((await edit(run.id, { type: 'set_quality', quality: null })).body.run.review.quality).toBeNull();
    expect((await edit(run.id, { type: 'set_quality', quality: 6 } as never)).status).toBe(400);
    expect((await edit(run.id, { type: 'set_quality', quality: 0 } as never)).status).toBe(400);
  });

  test('the recovery option of Train is stored, and the frame counts follow it', async () => {
    // The 9 picked rescues: 3,119 human frames, 249 of them recovery (runs #1, #16, #24 and #28).
    expect(await get('/api/train/options')).toEqual({ includeRecovery: true, rescues: 9, recoveryFrames: 249, correctionFrames: 2870, frames: 3119 });
    const id = randomUUID();
    expect((await post('/api/train/options', { includeRecovery: false }, id)).body).toEqual({ applied: true, includeRecovery: false, rescues: 9, recoveryFrames: 249, correctionFrames: 2870, frames: 2870 });
    await post('/api/train/options', { includeRecovery: true });
    expect((await post('/api/train/options', { includeRecovery: false }, id)).body).toMatchObject({ applied: false, includeRecovery: true, frames: 3119 });
    await app.restart();
    expect((await get('/api/train/options')).includeRecovery).toBe(true);
  });

  test('an excluded run is in no pack: Train stops counting it and will not tick it, until it is included again', async () => {
    const real = (await packs())[0];
    const run = real.runs[1];
    expect(run.tr).toBe(true);
    const excluded = (await edit(run.id, { type: 'set_excluded', excluded: true })).body.run;
    expect([excluded.tr, excluded.review.excluded]).toEqual([false, true]);
    // Run #1 carried 24 recovery and 233 correction frames.
    expect(await get('/api/train/options')).toEqual({ includeRecovery: true, rescues: 8, recoveryFrames: 225, correctionFrames: 2637, frames: 2862 });

    const select = (body: object) => post('/api/train/selection', { kind: 'rec', source: real.id, ...body });
    expect(await select({ run: 1, on: true })).toMatchObject({ status: 422, body: { error: 'cannot_apply', reason: 'this run is excluded from packs in Review; include it there first' } });
    await select({ on: false });
    const whole = (await select({ on: true })).body.runs;
    expect(whole.map((r: { e: number; tr: boolean }) => [r.e, r.tr])).toEqual([[1, false], [10, true], [15, true], [16, true], [17, true], [24, true], [26, true], [28, true], [38, true]]);

    const started = await app.api(`/api/train/jobs?today=${TODAY}`, { body: { id: randomUUID(), base: 'pi0.5 LoRA v2', method: 'lora' } });
    expect(started.body.job).toMatchObject({ data: '20 teleop + 8 rescues' });
    expect(started.body.job.sources[1].runs).toEqual([10, 15, 16, 17, 24, 26, 28, 38]);

    expect((await undo(run.id)).body.run.review.excluded).toBe(false);
    expect((await get('/api/train/options')).rescues).toBe(8);
    expect((await select({ run: 1, on: true })).body.runs[0]).toEqual({ e: 1, tr: true });
    expect((await get('/api/train/options')).rescues).toBe(9);
  });

  test('the split of a rescue moves by hand, stays inside the rescue, and comes back with undo', async () => {
    const run = (await packs())[0].runs[16];
    // Run #16: 986 frames, takeover at 286, recovery up to 414.
    expect(run.review!.rescues).toEqual([{ start: 286, split: 414, end: 986 }]);
    const original = await runRows(run.id);
    const moved = (await edit(run.id, { type: 'move_split', rescue: 0, frame: 600 })).body.run;
    expect(moved.review.rescues).toEqual([{ start: 286, split: 600, end: 986 }]);
    expect(moved.s).toEqual(run.s);
    expect(await database.query(`select kind, start_frame, end_frame from drive_segment where run_id = $1 order by position`, [run.id])).toEqual([
      { kind: 'policy', start_frame: 0, end_frame: 286 },
      { kind: 'recovery', start_frame: 286, end_frame: 600 },
      { kind: 'correction', start_frame: 600, end_frame: 986 },
    ]);
    expect((await edit(run.id, { type: 'move_split', rescue: 0, frame: 10 })).body.run.review.rescues).toEqual([{ start: 286, split: 286, end: 986 }]);
    expect(await database.query(`select kind from drive_segment where run_id = $1 order by position`, [run.id])).toEqual([{ kind: 'policy' }, { kind: 'correction' }]);
    expect(await edit(run.id, { type: 'move_split', rescue: 1, frame: 600 })).toMatchObject({ status: 422, body: { reason: 'the run has no rescue 1' } });
    await undo(run.id);
    await undo(run.id);
    expect(await runRows(run.id)).toEqual(original);
  });

  test('no run of the real session is an outlier by length; a run five times as long is, and it can be excluded in one request', async () => {
    const real = (await packs())[0];
    expect(await get(`/api/review/flags?pack=${real.id}`)).toEqual({ flagged: [] });
    const saved = await post('/api/runs', { model: 'pi0.5 LoRA v2', planner: '', outcome: 's', frames: 3000, segs: [['b', 0, 3000]], clock: '14:05', date: TODAY, currentPackId: real.id });
    const flag = { packId: real.id, runId: saved.body.run.id, index: 40, flags: ['outlier_length'], excluded: false };
    expect(await get(`/api/review/flags?pack=${real.id}`)).toEqual({ flagged: [flag] });
    expect((await get('/api/review/flags')).flagged).toEqual([flag]);
    await post('/api/review/bulk', { runIds: [saved.body.run.id], edit: { type: 'set_excluded', excluded: true } });
    expect(await get(`/api/review/flags?pack=${real.id}`)).toEqual({ flagged: [{ ...flag, excluded: true }] });
  });
});

describe('failure events on the timeline (SPEC B6)', () => {
  beforeAll(fresh);
  afterAll(done);

  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const stored = (runId: string) => database.query(`select id, kind, frame from failure_event where run_id = $1 order by frame`, [runId]);
  let runId = '';
  let frames = 0;

  test('a run starts with none, and several are placed on one run, each kept inside it and listed in frame order', async () => {
    const run = (await packs())[0].runs[1];
    [runId, frames] = [run.id, run.n];
    expect(run.review!.events).toBeUndefined();
    const before = await runRows(runId);

    expect((await edit(runId, { type: 'add_failure_event', eventId: b, kind: 'collision', frame: 300 })).body).toMatchObject({ applied: true, run: { review: { events: [{ id: b, kind: 'collision', frame: 300 }] } } });
    await edit(runId, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 120 });
    const third = await edit(runId, { type: 'add_failure_event', eventId: c, kind: 'wrong_grasp', frame: 999999 });
    expect(third.body.run.review.events).toEqual([{ id: a, kind: 'drop', frame: 120 }, { id: b, kind: 'collision', frame: 300 }, { id: c, kind: 'wrong_grasp', frame: frames - 1 }]);
    expect(await stored(runId)).toEqual(third.body.run.review.events);
    // An event is not the failure marker: the outcome, the segments, the marker and its reason are as they were, and the run is still labelled.
    expect(await runRows(runId)).toEqual(before);
    expect((await packs())[0].runs[1].review).toMatchObject({ labelled: true, fail: CONFIRMED, events: third.body.run.review.events });
  });

  test('the same placement sent twice is one event, and an event id of another run is refused', async () => {
    const again = await edit(runId, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 120 });
    expect(again.body).toMatchObject({ applied: false });
    const other = (await packs())[0].runs[2].id;
    expect(await edit(other, { type: 'add_failure_event', eventId: a, kind: 'drop', frame: 5 })).toMatchObject({ status: 409, body: { reason: 'this failure event id was used on another run' } });
    expect(await stored(other)).toEqual([]);
    expect(await stored(runId)).toHaveLength(3);
  });

  test('an event moves and is deleted by its id; an unknown id and a kind outside the three are refused in words', async () => {
    const moved = await edit(runId, { type: 'move_failure_event', eventId: a, frame: 500 });
    expect(moved.body.run.review.events.map((x: { id: string; frame: number }) => [x.id, x.frame])).toEqual([[b, 300], [a, 500], [c, frames - 1]]);
    expect(await edit(runId, { type: 'move_failure_event', eventId: randomUUID(), frame: 1 })).toMatchObject({ status: 422, body: { reason: 'the run has no such failure event' } });
    expect((await edit(runId, { type: 'add_failure_event', eventId: randomUUID(), kind: 'slip', frame: 1 } as never)).status).toBe(400);
    const gone = await edit(runId, { type: 'delete_failure_event', eventId: b });
    expect(gone.body.run.review.events.map((x: { id: string }) => x.id)).toEqual([a, c]);
    expect((await edit(runId, { type: 'delete_failure_event', eventId: b })).body).toMatchObject({ applied: false });
  });

  test('undo and redo take the events back and forth with the same ids', async () => {
    expect((await undo(runId)).body.run.review.events.map((x: { id: string }) => x.id)).toEqual([b, a, c]);
    expect((await undo(runId)).body.run.review.events.map((x: { id: string; frame: number }) => [x.id, x.frame])).toEqual([[a, 120], [b, 300], [c, frames - 1]]);
    expect((await redo(runId)).body.run.review.events.map((x: { id: string; frame: number }) => [x.id, x.frame])).toEqual([[b, 300], [a, 500], [c, frames - 1]]);
    expect((await redo(runId)).body.run.review.events.map((x: { id: string }) => x.id)).toEqual([a, c]);
    expect((await stored(runId)).map((x) => x.id)).toEqual([a, c]);
  });

  test('an undo logged by code that does not know the events leaves them where they are', async () => {
    // What a preview of an older branch writes for an edit: the labels before it, with no events in them.
    const [{ inverse }] = await database.query<{ inverse: Record<string, unknown> }>(`select inverse from edit_log where run_id = $1 order by seq limit 1`, [runId]);
    const older = { ...inverse };
    delete older.events;
    await database.query(`insert into edit_log (run_id, edit_id, edit, inverse) values ($1, gen_random_uuid(), '{"type": "rename", "name": "older preview"}', $2)`, [runId, JSON.stringify(older)]);
    await database.query(`update run set name = 'older preview' where id = $1`, [runId]);
    const back = await undo(runId);
    expect(back.body.run.name).toBeUndefined();
    expect(back.body.run.review.events.map((x: { id: string }) => x.id)).toEqual([a, c]);
  });

  test('deleting every event leaves a run with no event list', async () => {
    await edit(runId, { type: 'delete_failure_event', eventId: a });
    const last = await edit(runId, { type: 'delete_failure_event', eventId: c });
    expect(last.body.run.review.events).toBeUndefined();
    expect(await stored(runId)).toEqual([]);
  });
});
