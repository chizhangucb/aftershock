import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ACCOUNT, HARDWARE, autoLabel } from '../../lib/domain';
import type { Bootstrap, PersistedState } from '../../lib/contract';
import type { ReviewEdit } from '../../lib/server/contract';
import { initialState, reducer, subtaskNames, type AppState } from '../../lib/store';
import { buildApp, startApp, type App } from '../server/app';
import { migrateDatabase } from '@aftershock/db/migrate';
import { createSeededDatabase, createTestDatabase, dump, type TestDatabase } from '../server/database';

const TODAY = '2026-11-12';
const RESCUED = [1, 10, 15, 16, 17, 24, 26, 28, 38];

/** The slices of the store state the database holds. */
const persisted = (state: AppState) => ({
  tasks: state.tasks,
  station: { name: state.station.name, robot: state.station.robot, policyHost: state.station.policyHost, hardware: state.station.hardware },
  crit: state.crit,
  planner: { llm: state.planner.llm, rules: state.planner.rules },
  run: { models: state.run.models },
  packs: state.packs,
  review: { ftypes: state.review.ftypes },
  train: { models: state.train.models, demos: state.train.demos },
  account: state.account,
});

/** The T1 store labels a pack when it is first opened; the database holds those same labels for every run from the start. */
function labeled(state: AppState): AppState {
  const next = structuredClone(state);
  const names = subtaskNames(next.tasks);
  next.packs.forEach((p) => p.runs.forEach((r) => (r.labels = autoLabel(r, names))));
  return next;
}

/** Drops what the API adds to the store shape: row ids, the four-value outcome, a pack's ISO date, a run's Review pro state and the account's list of stations. JSON also drops the store's undefined fields. */
const normalize = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (key, v) => (key === 'id' || key === 'outcome' || key === 'date' || key === 'review' || key === 'stations' ? undefined : v)));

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
const bootstrap = async (today = TODAY): Promise<Bootstrap> => (await app.api(`/api/bootstrap?today=${today}`)).body;
const edit = (runId: string, e: ReviewEdit, id: string = randomUUID()) => app.api(`/api/runs/${runId}/edits`, { body: { id, edit: e } });
const undo = (runId: string, id: string = randomUUID()) => app.api(`/api/runs/${runId}/undo`, { body: { id } });
const act = (action: object, id: string = randomUUID()) => app.api('/api/station/actions', { body: { id, action } });

/** The rows a Review edit may touch, as text. */
async function runRows(runId: string) {
  const one = async (sql: string) => (await database.query<{ row: string }>(sql, [runId])).map((r) => r.row);
  return {
    run: await one(`select (name, outcome)::text as row from run where id = $1`),
    drive: await one(`select t::text as row from drive_segment t where run_id = $1 order by position`),
    subtask: await one(`select t::text as row from subtask_segment t where run_id = $1 order by position`),
    failure: await one(`select t::text as row from failure t where run_id = $1`),
  };
}

beforeAll(() => buildApp());

describe('bootstrap', () => {
  beforeAll(fresh);
  afterAll(done);

  test('the data routes sit behind the gate cookie, the health check does not', async () => {
    expect((await app.anonymous('/api/bootstrap')).status).toBe(401);
    expect(await app.anonymous('/api/health')).toMatchObject({ status: 200, body: { ok: true, db: 'ok' } });
  });

  test('it equals the persisted part of the T1 initial state', async () => {
    const boot = await bootstrap();
    expect(normalize(boot.state)).toEqual(normalize(persisted(labeled(initialState()))));
    expect(boot.state.packs.map((p) => p.runs.length)).toEqual([40, 20, 20, 20]);
    expect(boot.state.packs.map((p) => [p.date, p.batch])).toEqual([['2026-10-26', 'round 2b'], ['2026-10-26', undefined], ['2026-10-25', undefined], ['2026-10-24', undefined]]);
    expect(boot.state.packs[0].runs[1]).toMatchObject({ e: 1, o: 'f', outcome: 'failed', n: 685, t: '08:37', labels: { fail: 388, ftype: 'Grasp slip' } });
  });

  test('it names the company, the station and its hardware', async () => {
    const boot = await bootstrap();
    expect(boot.company.name).toBe('Chad Tube Pick');
    expect(boot.station.name).toBe('so101-01');
    expect(boot.hardware).toEqual(HARDWARE);
    expect(boot.hasApiKey).toBe(false);
    expect(boot.state.account).toEqual({ company: 'Chad Tube Pick', key: 'aftr_••••••••3f9c', note: 'shown once', stations: ['so101-01'] });
    expect(boot.state.station).toMatchObject({ name: 'so101-01', hardware: HARDWARE });
  });

  test('a malformed today is refused', async () => {
    expect(await app.api('/api/bootstrap?today=tomorrow')).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  });
});

describe('Review edits', () => {
  beforeAll(fresh);
  afterAll(done);

  test('every kind of edit is applied and survives a server restart', async () => {
    const run = (await bootstrap()).state.packs[0].runs[1];
    const edits: ReviewEdit[] = [
      { type: 'rename', name: ' tube slipped ' },
      { type: 'set_outcome', outcome: 'completed_with_help' },
      { type: 'move_boundary', lane: 'drive', index: 1, frame: 400 },
      { type: 'move_boundary', lane: 'subtask', index: 2, frame: 300 },
      { type: 'add_subtask_segment' },
      { type: 'relabel_subtask_segment', index: 4, label: 'regrasp' },
      { type: 'delete_subtask_segment', index: 0 },
      { type: 'move_failure', frame: 350 },
      { type: 'set_failure_reason', reason: 'Tube bent' },
      { type: 'add_reason', name: 'Collision' },
    ];
    let last;
    for (const e of edits) {
      last = await edit(run.id, e);
      expect(last).toMatchObject({ status: 200, body: { applied: true } });
    }
    const expected = {
      run: {
        id: run.id, outcome: 'completed_with_help', e: 1, o: 's', n: 685, t: '08:37', tr: true, name: 'tube slipped',
        s: [['b', 0, 400], ['e', 400, 285]],
        labels: {
          drive: [['b', 0, 400], ['e', 400, 685]],
          task: [['grasp', 0, 300], ['lift', 300, 452], ['hold', 452, 569], ['regrasp', 569, 685]],
          fail: 350,
          ftype: 'Tube bent',
        },
        review: {
          labelled: true,
          outcome: { source: 'human', state: 'confirmed' },
          task: Array.from({ length: 4 }, () => ({ source: 'human', state: 'confirmed' })),
          fail: { source: 'human', state: 'confirmed' },
          detector: 'rules', quality: null, excluded: false,
          // The takeover moved from 428 to 400; recovery still ends where "hold" began in the first pass.
          rescues: [{ start: 400, split: 452, end: 685 }],
        },
      },
      undoDepth: 9,
      redoDepth: 0,
      ftypes: ['Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach", 'Tube bent', 'Collision'],
      subtasks: ['reach', 'grasp', 'lift', 'hold', 'regrasp'],
    };
    expect(last!.body).toEqual({ applied: true, ...expected });

    await app.restart();
    expect((await app.api(`/api/runs/${run.id}`)).body).toEqual(expected);
    const boot = await bootstrap();
    expect(boot.state.packs[0].runs[1]).toEqual(expected.run);
    expect(boot.state.review.ftypes).toEqual(expected.ftypes);
    expect(boot.state.tasks[0].subtasks.at(-1)).toEqual({ name: 'regrasp', desc: '' });
    expect(await database.query(`select source, count(*)::int as n from subtask_segment where run_id = $1 group by 1`, [run.id])).toEqual([{ source: 'human', n: 4 }]);
  });

  test('undo restores the exact previous rows after each kind of edit', async () => {
    // Run #10: 1238 frames, takeover at 901.
    const run = (await bootstrap()).state.packs[0].runs[10];
    const edits: ReviewEdit[] = [
      { type: 'rename', name: 'long one' },
      { type: 'set_outcome', outcome: 'aborted' },
      { type: 'move_boundary', lane: 'drive', index: 1, frame: 800 },
      { type: 'move_boundary', lane: 'subtask', index: 1, frame: 200 },
      { type: 'add_subtask_segment' },
      { type: 'delete_subtask_segment', index: 2 },
      { type: 'relabel_subtask_segment', index: 0, label: 'hold' },
      { type: 'move_failure', frame: 12 },
      { type: 'set_failure_reason', reason: 'No grasp' },
    ];
    const original = await runRows(run.id);
    expect(original.drive).toHaveLength(2);
    expect(original.subtask).toHaveLength(4);
    expect(original.failure).toHaveLength(1);
    for (const e of edits) {
      expect((await edit(run.id, e)).body.undoDepth).toBe(1);
      expect(await runRows(run.id), e.type).not.toEqual(original);
      expect(await undo(run.id)).toMatchObject({ status: 200, body: { applied: true, undoDepth: 0 } });
      expect(await runRows(run.id), e.type).toEqual(original);
    }
  });

  test('undo walks back through a stack of edits, newest first, and then has nothing left', async () => {
    const run = (await bootstrap()).state.packs[0].runs[15];
    const original = await runRows(run.id);
    await edit(run.id, { type: 'delete_subtask_segment', index: 1 });
    const afterOne = await runRows(run.id);
    await edit(run.id, { type: 'move_failure', frame: 100 });
    const afterTwo = await runRows(run.id);
    await edit(run.id, { type: 'set_outcome', outcome: 'completed_with_help' });

    await undo(run.id);
    expect(await runRows(run.id)).toEqual(afterTwo);
    await undo(run.id);
    expect(await runRows(run.id)).toEqual(afterOne);
    await undo(run.id);
    expect(await runRows(run.id)).toEqual(original);
    expect(await undo(run.id)).toMatchObject({ status: 409, body: { error: 'conflict', reason: 'nothing to undo on this run' } });
  });

  test('a replayed edit id or undo id changes nothing', async () => {
    const run = (await bootstrap()).state.packs[0].runs[16];
    const editId = randomUUID();
    const first = await edit(run.id, { type: 'add_subtask_segment' }, editId);
    const replay = await edit(run.id, { type: 'add_subtask_segment' }, editId);
    expect(first.body.run.labels.task).toHaveLength(5);
    expect(replay.body).toEqual({ ...first.body, applied: false });
    expect(await database.query(`select count(*)::int as n from edit_log where run_id = $1`, [run.id])).toEqual([{ n: 1 }]);

    await edit(run.id, { type: 'rename', name: 'kept' });
    const undoId = randomUUID();
    expect((await undo(run.id, undoId)).body).toMatchObject({ applied: true, undoDepth: 1 });
    const again = await undo(run.id, undoId);
    expect(again.body).toMatchObject({ applied: false, undoDepth: 1 });
    expect(again.body.run.labels.task).toHaveLength(5);
  });

  test('an edit that cannot apply is refused and leaves every row alone', async () => {
    const run = (await bootstrap()).state.packs[0].runs[17];
    const before = await dump(database);
    expect(await edit(run.id, { type: 'set_outcome', outcome: 'rescued' } as never)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await edit(run.id, { type: 'move_boundary', lane: 'drive', index: 7, frame: 10 })).toMatchObject({
      status: 422, body: { error: 'cannot_apply', reason: 'the drive lane has no boundary 7' },
    });
    expect(await edit(randomUUID(), { type: 'rename', name: 'ghost' })).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await app.api(`/api/runs/not-a-uuid`)).toMatchObject({ status: 400 });
    expect(await dump(database)).toEqual(before);
  });
});

describe('Station actions', () => {
  beforeAll(fresh);
  afterAll(done);

  test('the store actions persist and survive a restart', async () => {
    const actions = [
      { type: 'subtask/rename', task: 0, sub: 2, name: ' Raise ' },
      { type: 'subtask/describe', task: 0, sub: 2, desc: 'Lift the tube 5 cm.' },
      { type: 'task/rename', task: 1, name: 'Rack the tube' },
      { type: 'task/add' },
      { type: 'task/use', task: 1 },
      { type: 'subtask/remove', task: 1, sub: 0 },
      { type: 'subtask/add', task: 1 },
      { type: 'task/setDemo', task: 1, demo: 'img/demo_t0' },
      { type: 'station/setRobot', robot: 'koch' },
      { type: 'station/setPolicyHost', host: 'server' },
      { type: 'crit/edit', group: 'cok', row: 1, field: 1, text: 'The tube comes up 5 cm.' },
      { type: 'crit/add', group: 'cstep' },
      { type: 'planner/importRules' },
    ];
    let last;
    for (const action of actions) {
      last = await act(action);
      expect(last, action.type).toMatchObject({ status: 200, body: { applied: true } });
    }
    const { applied, ...slices } = last!.body;
    expect(applied).toBe(true);
    expect(normalize(slices.tasks)).toEqual([
      {
        name: 'Pick up the tube by the cap and lift it', inUse: false, demo: 'img/demo_t0',
        subtasks: [
          { name: 'reach', desc: 'Move the open gripper over the tube until the cap is between the fingers.' },
          { name: 'grasp', desc: 'Close the gripper on the cap so the tube is held firmly.' },
          { name: 'raise', desc: 'Lift the tube 5 cm.' },
          { name: 'hold', desc: 'Keep the tube up and steady for about 2 seconds.' },
        ],
      },
      {
        name: 'Rack the tube', inUse: true, demo: 'img/demo_t0',
        subtasks: [
          { name: 'grasp', desc: 'Close the gripper on the cap and lift the tube a little.' },
          { name: 'carry', desc: 'Carry the tube over an empty slot in the rack.' },
          { name: 'place', desc: 'Lower the tube into the slot and open the gripper.' },
          { name: 'new subtask', desc: 'Describe what the arm does in this step.' },
        ],
      },
      {
        name: 'Describe the task in plain words', inUse: false, demo: '',
        subtasks: [{ name: 'reach', desc: 'Move the open gripper to the object.' }, { name: 'grasp', desc: 'Close the gripper on the object.' }],
      },
    ]);
    expect(slices.station).toMatchObject({ name: 'so101-01', robot: 'koch', policyHost: 'server' });
    expect(slices.crit.cok[1]).toEqual(['Lift', 'The tube comes up 5 cm.']);
    expect(slices.crit.cstep).toHaveLength(3);
    expect(slices.crit.cstep[2]).toEqual(['New', 'Describe it in plain words']);
    expect(slices.planner.rules).toBe('file');

    await app.restart();
    const boot = await bootstrap();
    expect({ tasks: boot.state.tasks, station: boot.state.station, crit: boot.state.crit, planner: boot.state.planner }).toEqual(slices);
  });

  test('renaming a subtask renames it on every labeled run', async () => {
    const boot = await bootstrap();
    for (const pack of boot.state.packs) {
      for (const run of pack.runs) expect(run.labels!.task.map((x) => x[0])).toEqual(['reach', 'grasp', 'raise', 'hold']);
    }
  });

  test('a rename finds run labels by name, and only when the task is the one in use', async () => {
    const labels = async () => (await bootstrap()).state.packs[0].runs[1].labels!.task.map((x) => x[0]);
    await act({ type: 'task/use', task: 0 });
    // Typed through "reach": the labels of the subtask that is called reach go along.
    for (const name of ['reach', 'reachy']) await act({ type: 'subtask/rename', task: 0, sub: 1, name });
    expect(await labels()).toEqual(['reachy', 'reachy', 'raise', 'hold']);
    await act({ type: 'task/use', task: 1 });
    await act({ type: 'subtask/rename', task: 0, sub: 3, name: 'steady' });
    expect(await labels()).toEqual(['reachy', 'reachy', 'raise', 'hold']);
    await act({ type: 'subtask/add', task: 1 });
    await act({ type: 'subtask/rename', task: 1, sub: 2, name: 'hold' });
    await act({ type: 'subtask/rename', task: 1, sub: 2, name: 'keep' });
    expect(await labels()).toEqual(['reachy', 'reachy', 'raise', 'keep']);
    await act({ type: 'task/use', task: 0 });
  });

  test('a planner key is kept only as a hash', async () => {
    const key = `sk-test-${randomUUID()}`;
    const saved = await act({ type: 'planner/saveKey', llm: 1, key });
    expect(saved.body.planner.llm[1]).toEqual({ name: 'Claude Haiku', connected: true, cost: '~$3/h' });
    expect(await database.query(`select key_hash from planner_llm where name = 'Claude Haiku'`)).toEqual([{ key_hash: createHash('sha256').update(key).digest('hex') }]);
    expect(JSON.stringify(await dump(database))).not.toContain(key);
  });

  test('a replayed action id changes nothing, and a missing row is a 404', async () => {
    const id = randomUUID();
    expect((await act({ type: 'task/add' }, id)).body.tasks).toHaveLength(4);
    expect(await act({ type: 'task/add' }, id)).toMatchObject({ status: 200, body: { applied: false } });
    expect((await bootstrap()).state.tasks).toHaveLength(4);
    expect(await act({ type: 'task/rename', task: 9, name: 'x' })).toMatchObject({ status: 404, body: { reason: 'the station has no task 9' } });
    expect(await act({ type: 'station/setRobot', robot: 'r2d2' })).toMatchObject({ status: 400 });
  });
});

describe('Train', () => {
  beforeAll(fresh);
  afterAll(done);
  const jobId = randomUUID();

  test('starting a job on the seed picks gives the state the T1 store reaches', async () => {
    const started = await app.api(`/api/train/jobs?today=${TODAY}`, { body: { id: jobId, base: 'pi0.5 LoRA v2', method: 'lora' } });
    expect(started.status).toBe(201);
    expect(normalize(started.body.state)).toEqual(normalize(persisted(labeled(reducer(initialState(), { type: 'train/start' })))));
    expect(started.body.job).toMatchObject({
      model: 'pi0.5 LoRA v3', base: 'pi0.5 LoRA v2', method: 'lora', state: 'queued', steps: 10000,
      recipe: 'Teleop + DAgger', data: '20 teleop + 9 rescues', prompts: 'Task + 4 subtasks',
    });
    const state: PersistedState = started.body.state;
    expect(started.body.job.sources).toEqual([
      { kind: 'teleop', source: state.train.demos[0].id, runs: Array.from({ length: 20 }, (_, i) => i) },
      { kind: 'rec', source: state.packs[0].id, runs: RESCUED },
    ]);
    expect(state.packs[4]).toMatchObject({ model: 'pi0.5 LoRA v3', day: 'Not run yet', pending: true, runs: [], base: 'pi0.5 LoRA v2', method: 'LoRA' });
    expect(state.run.models[0]).toBe('pi0.5 LoRA v3');
  });

  test('a replayed job id starts nothing, and a taken model name is refused', async () => {
    const replay = await app.api(`/api/train/jobs?today=${TODAY}`, { body: { id: jobId, base: 'pi0.5 LoRA v2', method: 'lora' } });
    expect(replay).toMatchObject({ status: 200, body: { applied: false, job: { model: 'pi0.5 LoRA v3' } } });
    expect(replay.body.state.packs).toHaveLength(5);
    expect(await app.api('/api/train/jobs', { body: { id: randomUUID(), base: 'pi0.5 LoRA v2', method: 'lora', name: 'pi0.5 LoRA v3' } })).toMatchObject({
      status: 409, body: { reason: 'a model named "pi0.5 LoRA v3" already exists' },
    });
    expect(await app.api('/api/train/jobs', { body: { id: randomUUID(), base: 'GR00T', method: 'lora' } })).toMatchObject({ status: 404 });
  });

  test('the job list and one job survive a restart', async () => {
    await app.restart();
    const { jobs } = (await app.api('/api/train/jobs')).body;
    expect(jobs.map((j: { model: string; state: string }) => [j.model, j.state])).toEqual([
      ['pi0.5 LoRA v2', 'done'], ['pi0.5 LoRA v1b', 'done'], ['pi0.5 LoRA v1', 'done'], ['pi0.5 LoRA v3', 'queued'],
    ]);
    expect((await app.api(`/api/train/jobs/${jobs[3].id}`)).body).toEqual({ job: jobs[3], log: [], loss: [], events: [] });
    expect((await bootstrap()).state.packs[4]).toMatchObject({ model: 'pi0.5 LoRA v3', pending: true });
  });

  test('picking sources sets episodes and rescued runs, one or a whole pack at a time', async () => {
    const { state } = await bootstrap();
    const select = (body: object) => app.api('/api/train/selection', { body: { id: randomUUID(), ...body } });

    const one = await select({ kind: 'teleop', source: state.train.demos[1].id, run: 3, on: true });
    expect(one.body.runs.filter((r: { tr: boolean }) => r.tr)).toEqual([{ e: 3, tr: true }]);
    const pack = await select({ kind: 'teleop', source: state.train.demos[0].id, on: false });
    expect(pack.body.runs).toEqual(Array.from({ length: 20 }, (_, e) => ({ e, tr: false })));

    const rec = await select({ kind: 'rec', source: state.packs[0].id, on: false });
    expect(rec.body).toMatchObject({ applied: true, kind: 'rec', runs: RESCUED.map((e) => ({ e, tr: false })) });
    // A run without a rescue is not recovery data, so the pack tick leaves its flag alone.
    expect(await database.query(`select count(*)::int as n from run where pack_id = $1 and train_selected`, [state.packs[0].id])).toEqual([{ n: 31 }]);
    const single = await select({ kind: 'rec', source: state.packs[0].id, run: 24, on: true });
    expect(single.body.runs.filter((r: { tr: boolean }) => r.tr)).toEqual([{ e: 24, tr: true }]);

    await app.restart();
    const after = (await bootstrap()).state;
    expect(after.train.demos[1].runs.filter((r) => r.tr).map((r) => r.e)).toEqual([3]);
    expect(after.train.demos[0].runs.some((r) => r.tr)).toBe(false);
    expect(after.packs[0].runs.filter((r) => r.tr && RESCUED.includes(r.e)).map((r) => r.e)).toEqual([24]);
    expect(await select({ kind: 'rec', source: randomUUID(), on: true })).toMatchObject({ status: 404 });
  });

  test('a job needs at least one picked run', async () => {
    const { state } = await bootstrap();
    for (const body of [{ kind: 'teleop', source: state.train.demos[1].id, on: false }, { kind: 'rec', source: state.packs[0].id, on: false }]) {
      await app.api('/api/train/selection', { body: { id: randomUUID(), ...body } });
    }
    expect(await app.api('/api/train/jobs', { body: { id: randomUUID(), base: 'pi0.5', method: 'full' } })).toMatchObject({
      status: 422, body: { error: 'cannot_apply', reason: 'Pick at least one run.' },
    });
  });

  test('the page state is read whole while jobs are started beside it', async () => {
    // Each job makes a model and the pack that points at it. A state read that listed the models before that and the packs after it had a pack with no model.
    const { state } = await bootstrap();
    expect(await app.api('/api/train/selection', { body: { id: randomUUID(), kind: 'teleop', source: state.train.demos[1].id, on: true } })).toMatchObject({ status: 200 });
    let writing = true;
    const answers: number[] = [];
    const reader = (async () => {
      while (writing) answers.push((await app.api('/api/bootstrap')).status);
    })();
    const started: number[] = [];
    for (let i = 0; i < 25; i++) started.push((await app.api('/api/train/jobs', { body: { id: randomUUID(), base: 'pi0.5 LoRA v2', method: 'lora', name: `read whole ${i}` } })).status);
    writing = false;
    await reader;
    expect(started).toEqual(Array(25).fill(201));
    expect(answers.length).toBeGreaterThan(25);
    expect(answers.filter((status) => status !== 200)).toEqual([]);
  });
});

describe('saved runs', () => {
  beforeAll(fresh);
  afterAll(done);
  const save = (body: object, id: string = randomUUID()) => app.api('/api/runs', { body: { id, clock: '14:05', date: TODAY, ...body } });

  test('a plain-model run joins the real session as #40 with its first-pass labels', async () => {
    const { state } = await bootstrap();
    const id = randomUUID();
    const body = { model: 'pi0.5 LoRA v2', planner: '', outcome: 'f', frames: 600, segs: [['b', 0, 400], ['e', 400, 200]], currentPackId: state.packs[0].id };
    const saved = await save(body, id);
    expect(saved.status).toBe(201);
    expect(saved.body.pack).toBe(0);
    const expected = {
      outcome: 'failed', e: 40, o: 'f', n: 600, t: '14:05', tr: false,
      s: [['b', 0, 400], ['e', 400, 200]],
      labels: {
        drive: [['b', 0, 400], ['e', 400, 600]],
        task: [['reach', 0, 132], ['grasp', 132, 252], ['lift', 252, 396], ['hold', 396, 600]],
        fail: 360,
        ftype: 'Grasp slip',
      },
      // A person pressed Fail on the Run screen; the labels are the rules detector's proposal. No subtask starts inside the rescue.
      review: {
        labelled: false,
        outcome: { source: 'human', state: 'confirmed' },
        task: Array.from({ length: 4 }, () => ({ source: 'auto', state: 'proposed' })),
        fail: { source: 'auto', state: 'proposed' },
        detector: 'rules', quality: null, excluded: false,
        rescues: [{ start: 400, split: 400, end: 600 }],
      },
    };
    expect(saved.body.run).toEqual({ id: saved.body.run.id, ...expected });
    expect(saved.body.state.packs[0].runs).toHaveLength(41);
    expect(saved.body.state.packs[0].day).toBe('Oct 26');

    const replay = await save(body, id);
    expect(replay).toMatchObject({ status: 200, body: { applied: false, pack: 0, run: { id: saved.body.run.id, e: 40 } } });
    expect(replay.body.state.packs[0].runs).toHaveLength(41);
  });

  test('a planner run opens a pack for today, and the next one joins it', async () => {
    const { state } = await bootstrap();
    const first = await save({ model: 'pi0.5 LoRA v2', planner: 'Rules', outcome: 's', frames: 300, segs: [['b', 0, 300]], currentPackId: state.packs[0].id });
    expect(first.body).toMatchObject({ applied: true, pack: 4, run: { e: 0, o: 's', outcome: 'autonomous_success' } });
    expect(first.body.state.packs[4]).toMatchObject({ model: 'pi0.5 LoRA v2', planner: 'Rules', day: 'Today', base: 'pi0.5', recipe: 'Teleop', method: 'LoRA', prompts: 'Task + 4 subtasks' });
    expect(first.body.state.packs[4].ex).toBeUndefined();

    const helped = await save({
      model: 'pi0.5 LoRA v2', planner: 'Rules', outcome: 's', frames: 300, segs: [['policy', 0, 100], ['recovery', 100, 50], ['correction', 150, 150], ['policy', 300, 0]],
      currentPackId: first.body.state.packs[4].id,
    });
    expect(helped.body).toMatchObject({ pack: 4, run: { e: 1, o: 's', outcome: 'completed_with_help', s: [['b', 0, 100], ['e', 100, 200]], review: { rescues: [{ start: 100, split: 150, end: 300 }] } } });
    expect(await database.query(`select kind, start_frame, end_frame from drive_segment where run_id = $1 order by position`, [helped.body.run.id])).toEqual([
      { kind: 'policy', start_frame: 0, end_frame: 100 },
      { kind: 'recovery', start_frame: 100, end_frame: 150 },
      { kind: 'correction', start_frame: 150, end_frame: 300 },
    ]);

    await app.restart();
    const tomorrow = (await bootstrap('2026-11-13')).state;
    expect(tomorrow.packs[4]).toMatchObject({ day: 'Nov 12', planner: 'Rules' });
    expect(tomorrow.packs[4].runs.map((r) => [r.e, r.t, r.outcome])).toEqual([[0, '14:05', 'autonomous_success'], [1, '14:05', 'completed_with_help']]);
    expect(tomorrow.packs[0].runs[40]).toMatchObject({ e: 40, outcome: 'failed', labels: { fail: 360 } });
  });

  test('a run failed with no takeover has no marker; it takes a reason, and Fail then marks its middle', async () => {
    const saved = await save({ model: 'smolvla_100', planner: '', outcome: 'f', frames: 60, segs: [['b', 0, 60]] });
    const run = saved.body.run;
    expect(run.labels).toEqual({ drive: [['b', 0, 60]], task: [['reach', 0, 13], ['grasp', 13, 25], ['lift', 25, 40], ['hold', 40, 60]] });
    const reasoned = await edit(run.id, { type: 'set_failure_reason', reason: 'No grasp' });
    expect(reasoned.status).toBe(200);
    expect(reasoned.body.run.labels).toMatchObject({ ftype: 'No grasp' });
    expect(reasoned.body.run.labels.fail).toBeUndefined();
    const marked = await edit(run.id, { type: 'set_outcome', outcome: 'failed' });
    expect(marked.body.run.labels).toMatchObject({ fail: 30, ftype: 'No grasp' });
    expect((await undo(run.id)).body.run.labels.fail).toBeUndefined();
    expect((await undo(run.id)).body.run.labels).toEqual(run.labels);
  });

  test('a run ended the moment it began is kept with no frames and a zero-length row per subtask', async () => {
    const saved = await save({ model: 'smolvla_100', planner: '', outcome: 's', frames: 0, segs: [['b', 0, 0]] });
    expect(saved.status).toBe(201);
    expect(saved.body.run).toMatchObject({ o: 's', n: 0, s: [], labels: { drive: [], task: [['reach', 0, 0], ['grasp', 0, 0], ['lift', 0, 0], ['hold', 0, 0]] } });
    const relabeled = await edit(saved.body.run.id, { type: 'relabel_subtask_segment', index: 3, label: 'reach' });
    expect(relabeled.body.run.labels.task[3]).toEqual(['reach', 0, 0]);
    const failed = await edit(saved.body.run.id, { type: 'set_outcome', outcome: 'failed' });
    expect(failed.body.run.labels.fail).toBe(0);
  });

  test('a batch applies its requests in order under their own ids, skips the ones already applied and stops at a refusal', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const rename = (i: number, name: string) => ({ path: '/api/station/actions', body: { id: ids[i], action: { type: 'task/rename', task: 1, name } } });
    await act({ type: 'task/rename', task: 1, name: 'R' }, ids[0]);
    const batch = await app.api('/api/batch', { body: { requests: [rename(0, 'R'), rename(1, 'Ra'), rename(2, 'Rack')] } });
    expect(batch).toMatchObject({ status: 200, body: { applied: 3 } });
    expect((await bootstrap()).state.tasks[1].name).toBe('Rack');
    // Sent again, as a page that did not leave after all does, nothing changes.
    await act({ type: 'task/rename', task: 1, name: 'Ra' }, ids[1]);
    expect((await bootstrap()).state.tasks[1].name).toBe('Rack');

    const refused = await app.api('/api/batch', {
      body: { requests: [{ path: '/api/station/actions', body: { id: randomUUID(), action: { type: 'task/use', task: 9 } } }, rename(2, 'never'), { path: '/api/account/api-key', body: {} }] },
    });
    expect(refused.body).toMatchObject({ applied: 0, refused: { path: '/api/station/actions', status: 404 } });
    expect(await app.api('/api/batch', { body: { requests: [{ path: '/api/account/api-key', body: {} }] } })).toMatchObject({ status: 400 });
  });

  test('a run of an unknown model, or with a gap between segments, is refused', async () => {
    const before = await dump(database);
    expect(await save({ model: 'GR00T', planner: '', outcome: 's', frames: 300, segs: [['b', 0, 300]] })).toMatchObject({ status: 404, body: { reason: 'no model named "GR00T"' } });
    expect(await save({ model: 'pi0.5 LoRA v2', planner: '', outcome: 's', frames: 300, segs: [['b', 0, 100], ['e', 150, 150]] })).toMatchObject({ status: 422 });
    expect(await save({ model: 'pi0.5 LoRA v2', planner: '', outcome: 's', frames: 300, segs: [['b', 0, 300]], clock: '9:5' })).toMatchObject({ status: 400 });
    expect(await dump(database)).toEqual(before);
  });
});

describe('API keys', () => {
  beforeAll(fresh);
  afterAll(done);
  const whoami = (key?: string, scheme = 'Bearer') => app.anonymous('/api/v1/whoami', key === undefined ? {} : { authorization: `${scheme} ${key}` });

  test('before a key exists the account shows the seed look and no key works', async () => {
    expect((await app.api('/api/account')).body).toEqual({
      company: 'Chad Tube Pick', stations: ['so101-01'], apiKey: { display: ACCOUNT.key, note: 'shown once', exists: false, createdAt: null },
    });
    expect(await whoami()).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    expect((await whoami(`aftr_${'a'.repeat(32)}`)).status).toBe(401);
  });

  test('create, whoami, rotate: the old key stops, the new one works, and no plaintext is stored', async () => {
    expect((await app.anonymous('/api/account/api-key')).status).toBe(401);
    const created = await app.api('/api/account/api-key', { method: 'POST' });
    expect(created.status).toBe(201);
    const first: string = created.body.key;
    expect(first).toMatch(/^aftr_[A-Za-z0-9_-]{32}$/);
    expect(created.body).toMatchObject({ rotated: false, suffix: first.slice(-4), display: `aftr_••••••••${first.slice(-4)}` });

    const boot = await bootstrap();
    const me = await whoami(first);
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ company: { id: boot.company.id, name: 'Chad Tube Pick' }, stations: [{ id: boot.station.id, name: 'so101-01' }] });
    expect(boot.hasApiKey).toBe(true);
    expect(boot.state.account).toEqual({ company: 'Chad Tube Pick', key: `aftr_••••••••${first.slice(-4)}`, note: 'shown once', stations: ['so101-01'] });
    expect((await whoami(first, 'Basic')).status).toBe(401);
    expect((await whoami(first.slice(0, -1) + (first.endsWith('A') ? 'B' : 'A'))).status).toBe(401);

    const rotated = await app.api('/api/account/api-key', { method: 'POST' });
    const second: string = rotated.body.key;
    expect(rotated.body.rotated).toBe(true);
    expect(second).not.toBe(first);
    expect((await whoami(first)).status).toBe(401);
    expect((await whoami(second)).status).toBe(200);

    const sha = (key: string) => createHash('sha256').update(key).digest('hex');
    expect(await database.query(`select key_hash, suffix, revoked_at is null as active from api_key order by created_at`)).toEqual([
      { key_hash: sha(first), suffix: first.slice(-4), active: false },
      { key_hash: sha(second), suffix: second.slice(-4), active: true },
    ]);
    const everything = JSON.stringify(await dump(database));
    expect(everything).not.toContain(first);
    expect(everything).not.toContain(second);
    expect(everything).toContain(sha(second));

    await app.restart();
    expect((await whoami(second)).status).toBe(200);
    expect((await whoami(first)).status).toBe(401);
    expect((await app.api('/api/account')).body.apiKey).toMatchObject({ display: `aftr_••••••••${second.slice(-4)}`, exists: true });
  });
});

describe('without a working database', () => {
  afterAll(() => app.stop());

  test('with no DATABASE_URL the health check answers and the data routes say why they cannot', async () => {
    app = await startApp(undefined);
    expect((await app.api('/api/health')).body).toMatchObject({ ok: true, db: 'unconfigured' });
    const boot = await app.api('/api/bootstrap');
    expect(boot.status).toBe(503);
    expect(boot.body.error).toBe('database_unconfigured');
    expect(boot.body.reason).toContain('DATABASE_URL is not set');
    expect((await app.anonymous('/api/v1/whoami', { authorization: `Bearer aftr_${'a'.repeat(32)}` })).status).toBe(503);
    expect((await app.api('/api/runs', { body: {} })).status).toBe(503);
    await sorry('DATABASE_URL is not set, so this deployment has no database. Set it and run pnpm db:migrate and pnpm db:seed.');
    await app.stop();
  });

  /** The page says why in one sentence, in a card, and shows no screen of the app and no stack trace. */
  async function sorry(reason: string) {
    const page = await app.html('/');
    expect(page.status).toBe(200);
    expect(page.text).toContain(`<b style="font-size:20px;font-weight:500">AfterShock</b><span>${reason}</span>`);
    expect(page.text).not.toContain('v-review');
    expect(page.text).not.toMatch(/\bat .*\.(js|ts):\d+|node_modules|ECONNREFUSED/);
  }

  test('with a database that has no tables, or tables and no account, the page says to migrate and seed', async () => {
    const empty = await createTestDatabase();
    try {
      app = await startApp(empty.url);
      expect((await app.api('/api/health')).body).toMatchObject({ ok: true, db: 'ok' });
      await sorry('The database has no account yet. Run pnpm db:migrate and pnpm db:seed.');
      await migrateDatabase(empty.url);
      await sorry('The database has no account yet. Run pnpm db:migrate and pnpm db:seed.');
      expect(await app.api('/api/bootstrap')).toMatchObject({ status: 503, body: { error: 'database_not_seeded' } });
    } finally {
      await app.stop();
      await empty.drop();
    }
  });

  test('with a database that does not answer, health says down and the data routes answer 503', async () => {
    app = await startApp('postgres://aftershock@127.0.0.1:9/aftershock');
    expect((await app.api('/api/health')).body).toMatchObject({ ok: true, db: 'down' });
    expect(await app.api('/api/bootstrap')).toMatchObject({ status: 503, body: { error: 'database_down' } });
    await sorry('The database did not answer.');
  });
});
