import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Bootstrap } from '../../lib/contract';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';

// The ingest protocol against `next start`, a real Postgres and the fs file store writing to a real directory.

const STATION = 'so101-01';
const TASK = 'Pick up the tube by the cap and lift it';
const PARQUET = 'application/vnd.apache.parquet';

let database: TestDatabase;
let app: App;
let blobDir: string;
let key: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** A request as a logger makes it: the API key and no gate cookie. */
async function v1(pathname: string, init: { body?: unknown; key?: string | null } = {}): Promise<{ status: number; body: Json }> {
  const token = init.key === undefined ? key : init.key;
  const response = await fetch(app.base + pathname, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: response.status, body: await response.json() };
}

interface TestFile {
  name: string;
  bytes: Buffer;
  size: number;
  sha256: string;
  content_type: string;
}
const file = (name: string, bytes: Buffer = randomBytes(2000 + Math.floor(Math.random() * 500))): TestFile => ({
  name, bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), content_type: name.endsWith('.mp4') ? 'video/mp4' : PARQUET,
});
const listed = (files: TestFile[]) => files.map(({ name, size, sha256, content_type }) => ({ name, size, sha256, content_type }));

const startBody = (over: object = {}) => ({
  id: randomUUID(), station: STATION, task: TASK, fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'wrist', width: 640, height: 480 }],
  features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } },
  started_at: '2026-11-12T10:15:30.123456+00:00', source: 'logger', model: 'ingest test model', ...over,
});

const manifestOf = (files: TestFile[], over: object = {}) => ({
  frames: 300, fps_measured: { mean: 30, min: 29.5, max: 30.4 }, duration_s: 10,
  features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', 'observation.images.top', 'observation.images.wrist'],
  cameras: files.filter((f) => f.name.endsWith('.mp4')).map((f) => ({ name: f.name.slice(7, -4), frames: 300, width: 640, height: 480, codec: 'h264' })),
  drivers: [['policy', 0, 200], ['human', 200, 100]], has_policy_action: true, task: TASK,
  files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  ...over,
});

const put = (grant: Json, bytes: Buffer) => fetch(grant.url, { method: grant.method, headers: grant.headers, body: new Uint8Array(bytes) });

/** Starts an episode and stores its files. */
async function uploaded(start: object = {}, names = ['frames.parquet', 'videos/top.mp4', 'videos/wrist.mp4']) {
  const body = startBody(start);
  expect((await v1('/api/v1/episodes', { body })).status).toBe(201);
  const files = names.map((n) => file(n));
  const grants = (await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed(files) } })).body.files;
  for (const [i, grant] of grants.entries()) expect((await put(grant, files[i].bytes)).status).toBe(200);
  return { id: body.id, files };
}

const failureOf = (runId: string) =>
  database.query(`select f.frame, f.source, fr.name as reason from failure f left join failure_reason fr on fr.id = f.reason_id where f.run_id = $1`, [runId]);

/** A whole episode, ended. */
async function ingested(start: object = {}, end: { outcome?: string; manifest?: object } = {}) {
  const { id, files } = await uploaded(start);
  const answer = await v1(`/api/v1/episodes/${id}/end`, { body: { outcome: end.outcome ?? 'success', manifest: manifestOf(files, end.manifest) } });
  expect(answer.status).toBe(200);
  return { id, files, ...(answer.body as { run: { id: string; pack_id: string; index: number }; check: Json }) };
}

beforeAll(async () => {
  buildApp();
  blobDir = mkdtempSync(path.join(tmpdir(), 'aftershock-blobs-'));
  // A throwaway signing secret that exists only in this process tree.
  Object.assign(process.env, { AFTERSHOCK_BLOB_STORE: 'fs', AFTERSHOCK_BLOB_DIR: blobDir, AFTERSHOCK_BLOB_SECRET: randomBytes(32).toString('hex') });
  database = await createSeededDatabase();
  app = await startApp(database.url);
  key = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body.key;
});
afterAll(async () => {
  await app.stop();
  await database.drop();
  rmSync(blobDir, { recursive: true, force: true });
});

describe('API key', () => {
  test('every route group answers 401 without a key, with a malformed key and with an unknown key', async () => {
    const id = randomUUID();
    const routes: [string, unknown?][] = [
      ['/api/v1/episodes', {}], [`/api/v1/episodes/${id}/uploads`, {}], [`/api/v1/episodes/${id}/end`, {}], [`/api/v1/episodes/${id}/driver`, { driver: 'policy' }],
      [`/api/v1/stations/${STATION}`], [`/api/v1/stations/${STATION}/check`], [`/api/v1/packs?station=${STATION}`], [`/api/v1/runs/${id}`], [`/api/v1/runs/${id}/files`], ['/api/v1/store/check', {}],
    ];
    for (const [route, body] of routes) {
      for (const bad of [null, 'nope', `aftr_${'x'.repeat(32)}`]) {
        const answer = await v1(route, { body, key: bad });
        expect([route, answer.status, answer.body.error]).toEqual([route, 401, 'unauthorized']);
      }
    }
  });
});

describe('file store check', () => {
  test('one object goes through the fs store by signed PUT, is read whole and by Range, listed and deleted, and nothing is left', async () => {
    const { status, body } = await v1('/api/v1/store/check', { body: {} });
    expect(status).toBe(200);
    expect(body).toMatchObject({ driver: 'fs', ok: true });
    expect(body.steps.map((s: { step: string; ok: boolean }) => [s.step, s.ok])).toEqual([
      ['head before upload', true], ['upload through a signed PUT', true], ['head after upload', true], ['read through a signed GET', true],
      ['read a Range through a signed GET', true], ['list by prefix', true], ['delete', true], ['list after delete', true],
    ]);
    expect(body.prefix).toMatch(/^selfcheck\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/$/);
    expect(existsSync(path.join(blobDir, body.prefix, '..')) ? readdirSync(path.join(blobDir, 'selfcheck'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : []).toEqual([]);
  });
});

describe('station', () => {
  test('the seeded station gives its task in use, its cameras and a passing check from the seeded episode', async () => {
    expect((await v1(`/api/v1/stations/${STATION}`)).body).toEqual({ name: STATION, task: TASK, cameras: ['top', 'side', 'wrist'] });
    const { status, body } = await v1(`/api/v1/stations/${STATION}/check`);
    expect(status).toBe(200);
    expect(body.last_episode).toMatchObject({ status: 'complete', check: { ok: true, fields: { cameras: true, joints: true, driver: true, policy_action: true, outcome: true }, reasons: [] } });
    expect(await database.query(`select e.source, r.index, p.position from episode e join run r on r.id = e.run_id join pack p on p.id = r.pack_id`)).toEqual([{ source: 'logger', index: 39, position: 0 }]);
  });

  test('an unknown station is 404', async () => {
    expect((await v1('/api/v1/stations/nowhere/check')).status).toBe(404);
    expect((await v1('/api/v1/packs?station=nowhere')).status).toBe(404);
  });
});

describe('POST /api/v1/episodes', () => {
  test('201 the first time, 200 with the same body on a replay, 409 for the same id with another request', async () => {
    const body = startBody();
    expect(await v1('/api/v1/episodes', { body })).toEqual({ status: 201, body: { episode_id: body.id, status: 'open' } });
    expect(await v1('/api/v1/episodes', { body })).toEqual({ status: 200, body: { episode_id: body.id, status: 'open' } });
    expect((await v1('/api/v1/episodes', { body: { ...body, fps: 15 } })).status).toBe(409);
    expect(await database.query(`select count(*)::int as n from episode where id = $1`, [body.id])).toEqual([{ n: 1 }]);
  });

  test('an unknown station is 404 and a body off the contract is 400 with issues', async () => {
    const missing = await v1('/api/v1/episodes', { body: startBody({ station: 'nowhere' }) });
    expect([missing.status, missing.body.reason]).toEqual([404, 'There is no station named "nowhere".']);
    const invalid = await v1('/api/v1/episodes', { body: { ...startBody(), fps: 'fast' } });
    expect([invalid.status, invalid.body.error, invalid.body.issues[0].path]).toEqual([400, 'invalid_request', ['fps']]);
  });

  test('a logger episode with a camera the station does not have is refused with a sentence, and nothing is stored', async () => {
    const body = startBody({ cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'front', width: 640, height: 480 }] });
    const answer = await v1('/api/v1/episodes', { body });
    expect(answer.status).toBe(422);
    expect(answer.body.reasons).toEqual(['The station has no camera named "front". It has: top, side, wrist.']);
    expect(answer.body.reason).toBe(answer.body.reasons[0]);
    expect(await database.query(`select 1 from episode where id = $1`, [body.id])).toEqual([]);
  });

  test('an import with other camera names is accepted, and so is the LeRobot spelling of a station camera', async () => {
    expect((await v1('/api/v1/episodes', { body: startBody({ source: 'import', cameras: [{ name: 'up', width: 640, height: 480 }] }) })).status).toBe(201);
    expect((await v1('/api/v1/episodes', { body: startBody({ cameras: [{ name: 'observation.images.side', width: 640, height: 480 }] }) })).status).toBe(201);
  });

  test('an episode without a task gets the task the station has in use', async () => {
    for (const task of [undefined, '', '   ']) {
      const body = startBody({ task });
      expect((await v1('/api/v1/episodes', { body })).status).toBe(201);
      expect(await database.query(`select task from episode where id = $1`, [body.id])).toEqual([{ task: TASK }]);
    }
  });

  test('an episode without a task is refused only when the station has no task in use', async () => {
    await database.query(`update task set in_use = false where name = $1`, [TASK]);
    try {
      const answer = await v1('/api/v1/episodes', { body: startBody({ task: undefined }) });
      expect([answer.status, answer.body.error, answer.body.reasons]).toEqual([
        422, 'refused', [`The episode has no task and the station "${STATION}" has no task in use. Say what the robot should do in plain words.`],
      ]);
      expect((await v1(`/api/v1/stations/${STATION}`)).body.task).toBeNull();
      expect((await v1('/api/v1/episodes', { body: startBody({ task: 'Stack the cups' }) })).status).toBe(201);
    } finally {
      await database.query(`update task set in_use = true where name = $1`, [TASK]);
    }
  });
});

describe('uploads', () => {
  test('an unknown episode is 404 and a file the episode cannot have is refused', async () => {
    expect((await v1(`/api/v1/episodes/${randomUUID()}/uploads`, { body: { files: listed([file('frames.parquet')]) } })).status).toBe(404);
    const body = startBody();
    await v1('/api/v1/episodes', { body });
    for (const name of ['notes.txt', 'videos/side.mp4', 'videos/../../etc.mp4']) {
      const answer = await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed([file(name)]) } });
      expect([name, answer.status]).toEqual([name, 422]);
      expect(answer.body.reasons[0]).toBe(`"${name}" is not a file of this episode. It takes frames.parquet, videos/top.mp4, videos/wrist.mp4.`);
    }
  });

  test('a signed PUT stores the bytes; wrong bytes, a changed URL and a missing signature store nothing', async () => {
    const body = startBody();
    await v1('/api/v1/episodes', { body });
    const frames = file('frames.parquet');
    const { status, body: answer } = await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed([frames]) } });
    expect(status).toBe(200);
    const [grant] = answer.files;
    expect(grant).toMatchObject({ name: 'frames.parquet', method: 'PUT', headers: { 'content-type': PARQUET } });
    expect(new Date(grant.expires_at).getTime()).toBeGreaterThan(Date.now());
    const onDisk = path.join(blobDir, 'episodes', body.id, frames.sha256, 'frames.parquet');

    const sameSize = Buffer.from(frames.bytes);
    sameSize[0] ^= 0xff;
    const wrong = await put(grant, sameSize);
    expect([wrong.status, (await wrong.json()).error]).toEqual([422, 'hash_mismatch']);
    const short = await put(grant, frames.bytes.subarray(0, 100));
    expect([short.status, (await short.json()).error]).toEqual([422, 'size_mismatch']);
    const long = await put(grant, Buffer.concat([frames.bytes, frames.bytes]));
    expect([long.status, (await long.json()).error]).toEqual([422, 'size_mismatch']);
    expect((await put({ ...grant, url: grant.url.replace(/size=\d+/, 'size=100') }, frames.bytes.subarray(0, 100))).status).toBe(403);
    expect((await put({ ...grant, url: grant.url.split('?')[0] }, frames.bytes)).status).toBe(403);
    expect((await fetch(grant.url)).status).toBe(403);
    expect(existsSync(onDisk)).toBe(false);

    const stored = await put(grant, frames.bytes);
    expect([stored.status, await stored.json()]).toEqual([200, { stored: true, size: frames.size, sha256: frames.sha256 }]);
    expect(readFileSync(onDisk).equals(frames.bytes)).toBe(true);
  });

  test('asking again resumes: a stored file says "stored": true, the others get fresh URLs', async () => {
    const body = startBody();
    await v1('/api/v1/episodes', { body });
    const files = [file('frames.parquet'), file('videos/top.mp4')];
    const first = (await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed(files) } })).body.files;
    await put(first[0], files[0].bytes);
    const second = (await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed(files) } })).body.files;
    expect(second[0]).toEqual({ name: 'frames.parquet', stored: true });
    expect(second[1]).toMatchObject({ name: 'videos/top.mp4', method: 'PUT' });
    expect((await put(second[1], files[1].bytes)).status).toBe(200);

    // The client re-encoded the video: the same name with another hash is a new upload, and the old bytes are gone.
    const again = file('videos/top.mp4');
    const third = (await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed([files[0], again]) } })).body.files;
    expect(third[0]).toEqual({ name: 'frames.parquet', stored: true });
    expect(third[1].url).toContain(again.sha256);
    expect(existsSync(path.join(blobDir, 'episodes', body.id, files[1].sha256, 'videos', 'top.mp4'))).toBe(false);
  });

  test('a 24 MB file goes through the signed URL whole', async () => {
    const body = startBody();
    await v1('/api/v1/episodes', { body });
    const big = file('videos/top.mp4', randomBytes(24 * 1024 * 1024));
    const [grant] = (await v1(`/api/v1/episodes/${body.id}/uploads`, { body: { files: listed([big]) } })).body.files;
    expect((await put(grant, big.bytes)).status).toBe(200);
    const onDisk = readFileSync(path.join(blobDir, 'episodes', body.id, big.sha256, 'videos', 'top.mp4'));
    expect(createHash('sha256').update(onDisk).digest('hex')).toBe(big.sha256);
  });
});

describe('import', () => {
  const ref = 'someone/tube_demos@0123abc#4';
  const imported = (over: object = {}) => startBody({ source: 'import', source_ref: ref, model: undefined, cameras: [{ name: 'up', width: 640, height: 480 }], ...over });

  test('an import is known by its station and source_ref: importing it again, from another machine or after its end, answers the same episode and run', async () => {
    const first = imported();
    expect(await v1('/api/v1/episodes', { body: first })).toEqual({ status: 201, body: { episode_id: first.id, status: 'open' } });
    // The outbox was deleted and the import started over: another start time, the same episode of the same dataset revision.
    const later = imported({ id: first.id, started_at: '2026-11-13T08:00:00+00:00' });
    expect(await v1('/api/v1/episodes', { body: later })).toEqual({ status: 200, body: { episode_id: first.id, status: 'open' } });
    // A client that names it otherwise is told the id the import already has.
    expect(await v1('/api/v1/episodes', { body: imported({ started_at: '2026-11-14T08:00:00+00:00' }) })).toEqual({ status: 200, body: { episode_id: first.id, status: 'open' } });

    const files = [file('frames.parquet'), file('videos/up.mp4')];
    const grants = (await v1(`/api/v1/episodes/${first.id}/uploads`, { body: { files: listed(files) } })).body.files;
    for (const [i, grant] of grants.entries()) expect((await put(grant, files[i].bytes)).status).toBe(200);
    const end = { outcome: 'success', manifest: manifestOf(files, { drivers: [['human', 0, 300]], has_policy_action: false }) };
    const ended = await v1(`/api/v1/episodes/${first.id}/end`, { body: end });
    expect(ended.status).toBe(200);

    expect(await v1('/api/v1/episodes', { body: imported({ started_at: '2026-11-15T08:00:00+00:00' }) })).toEqual({ status: 200, body: { episode_id: first.id, status: 'complete' } });
    // Its re-encoded files need not be the ones it ended with: the end answers the run it already is.
    const again = await v1(`/api/v1/episodes/${first.id}/end`, { body: { ...end, manifest: manifestOf([file('frames.parquet'), file('videos/up.mp4')]) } });
    expect(again).toEqual(ended);
    expect(await database.query(`select count(*)::int as n from episode where source_ref = $1`, [ref])).toEqual([{ n: 1 }]);
    expect(await database.query(`select m.name as model, p.day::text as day, count(r.id)::int as runs from pack p join model m on m.id = p.model_id join run r on r.pack_id = p.id where p.id = $1 group by 1, 2`, [ended.body.run.pack_id])).toEqual([
      { model: 'someone/tube_demos', day: '2026-11-12', runs: 1 },
    ]);
  });

  test('an import keeps its own task and borrows no subtasks: its run is one unlabeled segment', async () => {
    const task = 'pink lego brick into the transparent box';
    const start = imported({ source_ref: 'someone/lego@77aa#0', task });
    expect((await v1('/api/v1/episodes', { body: start })).status).toBe(201);
    const files = [file('frames.parquet'), file('videos/up.mp4')];
    const grants = (await v1(`/api/v1/episodes/${start.id}/uploads`, { body: { files: listed(files) } })).body.files;
    for (const [i, grant] of grants.entries()) expect((await put(grant, files[i].bytes)).status).toBe(200);
    const ended = await v1(`/api/v1/episodes/${start.id}/end`, { body: { outcome: 'failure', manifest: manifestOf(files, { task }) } });
    expect(ended.status).toBe(200);

    const run = (await v1(`/api/v1/runs/${ended.body.run.id}`)).body.run;
    expect([run.task, run.subtask]).toEqual([task, [{ label: '', start: 0, end: 300, subtask_index: null, source: 'auto' }]]);
    expect(await database.query(`select t.name from run r left join task t on t.id = r.task_id where r.id = $1`, [run.id])).toEqual([{ name: null }]);
    // The page gets the same single segment, and the failure reason is not guessed from another task's subtasks.
    const state = ((await app.api('/api/bootstrap?today=2026-11-12')).body as Bootstrap).state;
    const shown = state.packs.find((p) => p.id === run.pack_id)!.runs[0];
    expect(shown.labels).toEqual({ drive: [['b', 0, 200], ['e', 200, 300]], task: [['', 0, 300]], fail: 160 });

    // Review can label it: the segment takes a subtask of the task in use, and a split makes a second one.
    const edit = (e: object) => app.api(`/api/runs/${run.id}/edits`, { body: { id: randomUUID(), edit: e } });
    expect((await edit({ type: 'relabel_subtask_segment', index: 0, label: 'reach' })).body.run.labels.task).toEqual([['reach', 0, 300]]);
    expect((await edit({ type: 'add_subtask_segment' })).body.run.labels.task).toEqual([['reach', 0, 150], ['grasp', 150, 300]]);
  });

  test('a logger episode of a task the station lists is cut by that task, and one of a task it does not list is one unlabeled segment', async () => {
    const rack = await ingested({ model: 'own task model', task: 'Put the tube back in the rack' }, { manifest: { task: 'Put the tube back in the rack' } });
    const labels = async (runId: string) => (await database.query<{ label: string }>(`select label from subtask_segment where run_id = $1 order by position`, [runId])).map((r) => r.label);
    expect(await labels(rack.run.id)).toEqual(['reach', 'grasp', 'carry', 'place']);
    const cups = await ingested({ model: 'own task model', task: 'Stack the cups' }, { manifest: { task: 'Stack the cups' } });
    expect(await labels(cups.run.id)).toEqual(['']);
    expect((await v1(`/api/v1/runs/${cups.run.id}`)).body.run.task).toBe('Stack the cups');
  });

  test('another episode or another revision of the dataset is another import', async () => {
    for (const other of ['someone/tube_demos@0123abc#5', 'someone/tube_demos@9999fff#4']) {
      const body = imported({ source_ref: other });
      expect(await v1('/api/v1/episodes', { body })).toEqual({ status: 201, body: { episode_id: body.id, status: 'open' } });
    }
  });
});

describe('end', () => {
  test('an episode ends as a run in the pack of its model and day, with drive segments and the auto-labeled first pass', async () => {
    const done = await ingested();
    expect(done.check).toEqual({ ok: true, fields: { cameras: true, joints: true, driver: true, policy_action: true, outcome: true }, reasons: [] });
    expect(done.run.index).toBe(0);
    expect(await database.query(`select m.name as model, p.planner, p.day::text as day, p.is_example as ex from pack p join model m on m.id = p.model_id where p.id = $1`, [done.run.pack_id])).toEqual([
      { model: 'ingest test model', planner: null, day: '2026-11-12', ex: false },
    ]);
    expect(await database.query(`select r.outcome, r.frames, r.started_at::text as started, t.name as task from run r left join task t on t.id = r.task_id where r.id = $1`, [done.run.id])).toEqual([
      { outcome: 'completed_with_help', frames: 300, started: '2026-11-12 10:15:30', task: TASK },
    ]);
    expect(await database.query(`select kind, start_frame as a, end_frame as b from drive_segment where run_id = $1 order by position`, [done.run.id])).toEqual([
      { kind: 'policy', a: 0, b: 200 },
      { kind: 'correction', a: 200, b: 300 },
    ]);
    expect(await database.query(`select label, start_frame as a, end_frame as b, source from subtask_segment where run_id = $1 order by position`, [done.run.id])).toEqual([
      { label: 'reach', a: 0, b: 66, source: 'auto' },
      { label: 'grasp', a: 66, b: 126, source: 'auto' },
      { label: 'lift', a: 126, b: 198, source: 'auto' },
      { label: 'hold', a: 198, b: 300, source: 'auto' },
    ]);
    expect(await failureOf(done.run.id), 'a success with help did not fail').toEqual([]);
    expect(await database.query(`select status, outcome, (run_id = $2) as run, (ended_at is not null) as ended from episode where id = $1`, [done.id, done.run.id])).toEqual([
      { status: 'complete', outcome: 'success', run: true, ended: true },
    ]);
    expect(await database.query(`select count(*)::int as n from episode_file where episode_id = $1 and stored_at is not null`, [done.id])).toEqual([{ n: 3 }]);
  });

  test('ending again answers the same run and makes no second one; the next episode of the pack is run 1', async () => {
    const { id, files } = await uploaded({ model: 'replay model' });
    const end = { outcome: 'success', manifest: manifestOf(files) };
    const first = await v1(`/api/v1/episodes/${id}/end`, { body: end });
    const second = await v1(`/api/v1/episodes/${id}/end`, { body: end });
    expect(second).toEqual(first);
    expect(await database.query(`select count(*)::int as n from run where pack_id = $1`, [first.body.run.pack_id])).toEqual([{ n: 1 }]);
    const next = await ingested({ model: 'replay model' });
    expect([next.run.pack_id, next.run.index]).toEqual([first.body.run.pack_id, 1]);
    // After the end, asking for uploads again is a replay too.
    expect((await v1(`/api/v1/episodes/${id}/uploads`, { body: { files: listed(files) } })).body.files).toEqual(files.map((f) => ({ name: f.name, stored: true })));
    expect((await v1(`/api/v1/episodes/${id}/uploads`, { body: { files: listed([file('frames.parquet')]) } })).status).toBe(409);
  });

  test('the first pass marks a failure only on a failed run: 40 frames before the takeover, with the reason of the subtask under it', async () => {
    const all = [['policy', 0, 300]];
    const marker = [{ frame: 160, source: 'auto', reason: 'Grasp slip' }];
    const cases: [string, object, object[]][] = [
      ['failure', {}, marker],
      ['failure', { drivers: all }, []],
      ['success', {}, []],
      ['success', { drivers: all }, []],
      ['aborted', {}, []],
    ];
    for (const [outcome, manifest, failure] of cases) {
      const done = await ingested({ model: 'first pass model' }, { outcome, manifest });
      expect([outcome, manifest, await failureOf(done.run.id)]).toEqual([outcome, manifest, failure]);
      expect('fail' in (await v1(`/api/v1/runs/${done.run.id}`)).body.run).toBe(failure.length > 0);
    }
  });

  test('a success with help that Review marks failed gets the first-pass marker then, and undo takes it away again', async () => {
    const done = await ingested({ model: 'marked failed model' });
    const edit = await app.api(`/api/runs/${done.run.id}/edits`, { body: { id: randomUUID(), edit: { type: 'set_outcome', outcome: 'failed' } } });
    expect(edit.status).toBe(200);
    expect(await failureOf(done.run.id)).toEqual([{ frame: 160, source: 'auto', reason: 'Grasp slip' }]);
    expect((await v1(`/api/v1/runs/${done.run.id}`)).body.run.fail).toEqual({ frame: 160, reason: 'Grasp slip', source: 'auto' });
    expect((await app.api(`/api/runs/${done.run.id}/undo`, { body: { id: randomUUID() } })).status).toBe(200);
    expect(await failureOf(done.run.id)).toEqual([]);
  });

  test('the outcome and who drove give the four-value outcome', async () => {
    const all = [['policy', 0, 300]];
    const cases: [string, object, string][] = [
      ['success', { drivers: all }, 'autonomous_success'],
      ['success', {}, 'completed_with_help'],
      ['failure', {}, 'failed'],
      ['failure', { drivers: all }, 'failed'],
      ['aborted', {}, 'aborted'],
    ];
    for (const [outcome, manifest, four] of cases) {
      const done = await ingested({ model: 'outcome model' }, { outcome, manifest });
      expect([outcome, (await database.query(`select outcome from run where id = $1`, [done.run.id]))[0].outcome]).toEqual([outcome, four]);
    }
  });

  test('a missing required field refuses the episode with one sentence each; it stays open and the station check says why', async () => {
    const { id, files } = await uploaded();
    const unstored = file('videos/wrist.mp4');
    const manifest = manifestOf(files, {
      features_present: ['frame_index', 'timestamp', 'action'], cameras: [], drivers: [['policy', 0, 100], ['human', 150, 150]],
      files: [...files.slice(0, 2), { name: unstored.name, size: unstored.size, sha256: unstored.sha256 }].map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    });
    const answer = await v1(`/api/v1/episodes/${id}/end`, { body: { manifest } });
    expect(answer.status).toBe(422);
    expect(answer.body.reasons).toEqual([
      'The episode has no camera stream.',
      'The episode has no joint state (observation.state).',
      'The episode does not say who drove: it has no driver column.',
      'The episode has no outcome. End it with success, failure or aborted.',
      'The driver segments do not cover every frame from 0 to 300.',
      'The file "videos/wrist.mp4" is not stored, or its size or hash differs from the manifest.',
    ]);
    expect(answer.body.check).toMatchObject({ ok: false, fields: { cameras: false, joints: false, driver: false, policy_action: true, outcome: false } });
    expect(await database.query(`select status, run_id from episode where id = $1`, [id])).toEqual([{ status: 'open', run_id: null }]);
    const check = (await v1(`/api/v1/stations/${STATION}/check`)).body.last_episode;
    expect(check).toMatchObject({ id, status: 'open', ended_at: null, check: { ok: false } });
    expect(check.check.reasons).toEqual(answer.body.reasons);

    // The same episode, sent whole, is accepted.
    const fixed = await v1(`/api/v1/episodes/${id}/end`, { body: { outcome: 'success', manifest: manifestOf(files) } });
    expect([fixed.status, fixed.body.check.ok]).toEqual([200, true]);
    expect((await v1(`/api/v1/stations/${STATION}/check`)).body.last_episode).toMatchObject({ id, status: 'complete', check: { ok: true } });
  });

  test('a file whose size differs from the manifest refuses the episode', async () => {
    const { id, files } = await uploaded();
    const manifest = manifestOf(files);
    manifest.files[0].size += 1;
    const answer = await v1(`/api/v1/episodes/${id}/end`, { body: { outcome: 'success', manifest } });
    expect([answer.status, answer.body.reasons]).toEqual([422, ['The file "frames.parquet" is not stored, or its size or hash differs from the manifest.']]);
  });

  test('an unstable frame rate and a missing policy action are accepted and fail the check', async () => {
    const done = await ingested({ model: 'soft model' }, { manifest: { has_policy_action: false, fps_measured: { mean: 29, min: 25.5, max: 30.2 } } });
    expect(done.check).toEqual({
      ok: false,
      fields: { cameras: true, joints: true, driver: true, policy_action: false, outcome: true },
      reasons: ['The frame rate was not stable: it ran between 25.5 and 30.2 fps at a nominal 30.', 'The episode has no policy action.'],
    });
    expect((await v1(`/api/v1/stations/${STATION}/check`)).body.last_episode).toMatchObject({ id: done.id, status: 'complete', check: { ok: false } });
  });

  test('an import lands in one pack named after its dataset, and its foreign camera name is a check reason', async () => {
    const start = { source: 'import', model: undefined, cameras: [{ name: 'up', width: 640, height: 480 }], fps: 29.97 };
    const one = await uploaded({ ...start, source_ref: 'lerobot/svla_so101_pickplace#0' }, ['frames.parquet', 'videos/up.mp4']);
    const answer = await v1(`/api/v1/episodes/${one.id}/end`, { body: { outcome: 'success', manifest: manifestOf(one.files, { has_policy_action: false, drivers: [['human', 0, 300]] }) } });
    expect(answer.status).toBe(200);
    expect(answer.body.check.reasons).toEqual(['The episode has no policy action.', 'The station has no camera named "up". It has: top, side, wrist.']);
    const two = await uploaded({ ...start, source_ref: 'lerobot/svla_so101_pickplace#1' }, ['frames.parquet', 'videos/up.mp4']);
    const second = await v1(`/api/v1/episodes/${two.id}/end`, { body: { outcome: 'success', manifest: manifestOf(two.files, { drivers: [['human', 0, 300]] }) } });
    expect([second.body.run.pack_id, second.body.run.index]).toEqual([answer.body.run.pack_id, 1]);
    expect(await database.query(`select m.name from pack p join model m on m.id = p.model_id where p.id = $1`, [answer.body.run.pack_id])).toEqual([{ name: 'lerobot/svla_so101_pickplace' }]);
  });
});

describe('subtasks the control loop logged', () => {
  const runOf = async (start: object, manifest: object) => (await v1(`/api/v1/runs/${(await ingested({ model: `logged subtasks ${randomUUID()}`, ...start }, { manifest })).run.id}`)).body.run;
  const rowsOf = (runId: string) => database.query(`select position, label, start_frame as a, end_frame as b, source, confirmed, subtask_id is not null as linked from subtask_segment where run_id = $1 order by position`, [runId]);

  test('indices without names count through the station task: the logged stretches are the labels, an auto proposal nobody confirmed', async () => {
    const run = await runOf({}, { subtasks: [[0, 0, 50], [1, 50, 100], [3, 150, 100], [null, 250, 30], [9, 280, 20]] });
    expect(run.subtask).toEqual([
      { label: 'reach', start: 0, end: 50, subtask_index: 0, source: 'auto' },
      { label: 'grasp', start: 50, end: 150, subtask_index: 1, source: 'auto' },
      { label: 'hold', start: 150, end: 250, subtask_index: 3, source: 'auto' },
      // A stretch the loop did not name, and an index the task has no subtask for.
      { label: '', start: 250, end: 280, subtask_index: null, source: 'auto' },
      { label: '', start: 280, end: 300, subtask_index: null, source: 'auto' },
    ]);
    expect((await rowsOf(run.id)).map((r) => [r.confirmed, r.linked])).toEqual([[false, true], [false, true], [false, true], [false, false], [false, false]]);
    // The rules detector's answer is still what is kept as its proposal.
    const [{ proposal }] = await database.query<{ proposal: { boundaries: { label: string; start: number; end: number }[] } }>(`select proposal from label_proposal where run_id = $1 and detector = 'rules'`, [run.id]);
    expect(proposal.boundaries.map((b) => [b.label, b.start, b.end])).toEqual([['reach', 0, 66], ['grasp', 66, 126], ['lift', 126, 198], ['hold', 198, 300]]);
  });

  test('indices with names are those names, linked to the task subtask of the same name, also when the station does not list the task', async () => {
    const names = ['pick up duster', 'grasp', 'dust top shelf'];
    const run = await runOf({}, { subtasks: [[2, 0, 120], [1, 120, 80], [0, 200, 100]], subtask_names: names });
    expect(run.subtask).toEqual([
      { label: 'dust top shelf', start: 0, end: 120, subtask_index: null, source: 'auto' },
      { label: 'grasp', start: 120, end: 200, subtask_index: 1, source: 'auto' },
      { label: 'pick up duster', start: 200, end: 300, subtask_index: null, source: 'auto' },
    ]);
    const other = await runOf({ task: 'Dust the shelves' }, { task: 'Dust the shelves', subtasks: [[2, 0, 120], [0, 120, 180]], subtask_names: names });
    expect(other.subtask.map((x: Json) => [x.label, x.start, x.end, x.subtask_index])).toEqual([['dust top shelf', 0, 120, null], ['pick up duster', 120, 300, null]]);
    // Without names an index means a place in a task the station does not have: one unlabeled segment, as before.
    const unnamed = await runOf({ task: 'Dust the shelves' }, { task: 'Dust the shelves', subtasks: [[2, 0, 120], [0, 120, 180]] });
    expect(unnamed.subtask).toEqual([{ label: '', start: 0, end: 300, subtask_index: null, source: 'auto' }]);
  });

  test('a rescue turns from recovery into correction at the first logged boundary inside it', async () => {
    const run = await runOf({}, { drivers: [['policy', 0, 100], ['human', 100, 100], ['policy', 200, 100]], subtasks: [[0, 0, 90], [1, 90, 60], [2, 150, 150]] });
    expect(run.drive).toEqual([{ kind: 'policy', start: 0, end: 100 }, { kind: 'recovery', start: 100, end: 150 }, { kind: 'correction', start: 150, end: 200 }, { kind: 'policy', start: 200, end: 300 }]);
  });

  test('a loop that named no subtask on any frame is cut by the rules, and stretches that leave frames out are refused', async () => {
    const silent = await runOf({}, { subtasks: [[null, 0, 300]] });
    expect(silent.subtask.map((x: Json) => [x.label, x.start, x.end])).toEqual([['reach', 0, 66], ['grasp', 66, 126], ['lift', 126, 198], ['hold', 198, 300]]);

    const { id, files } = await uploaded();
    const answer = await v1(`/api/v1/episodes/${id}/end`, { body: { outcome: 'success', manifest: manifestOf(files, { subtasks: [[0, 0, 100], [1, 120, 180]] }) } });
    expect(answer.status).toBe(422);
    expect(answer.body.reasons).toEqual(['The subtask segments do not cover every frame from 0 to 300.']);
  });
});

describe('failure events the control loop marked (SPEC B6)', () => {
  const stored = (runId: string) => database.query(`select kind, frame, run_frames from failure_event where run_id = $1 order by frame, kind`, [runId]);
  const reviewOf = async (runId: string) => (await app.api(`/api/runs/${runId}`)).body.run.review;

  test('the events of the manifest land on the timeline of the run in frame order, whatever its outcome, and the same mark twice is one event', async () => {
    const done = await ingested({}, {
      manifest: { failure_events: [{ kind: 'collision', frame: 250 }, { kind: 'drop', frame: 120 }, { kind: 'drop', frame: 120 }, { kind: 'wrong_grasp', frame: 0 }] },
    });
    expect(await stored(done.run.id)).toEqual([
      { kind: 'wrong_grasp', frame: 0, run_frames: 300 }, { kind: 'drop', frame: 120, run_frames: 300 }, { kind: 'collision', frame: 250, run_frames: 300 },
    ]);
    const review = await reviewOf(done.run.id);
    expect(review.events.map((x: Json) => [x.kind, x.frame])).toEqual([['wrong_grasp', 0], ['drop', 120], ['collision', 250]]);
    // The events change neither the outcome nor the failure marker: a success with help stays one, with no marker.
    expect((await v1(`/api/v1/runs/${done.run.id}`)).body.run).toMatchObject({
      outcome: 'completed_with_help', events: [{ kind: 'wrong_grasp', frame: 0 }, { kind: 'drop', frame: 120 }, { kind: 'collision', frame: 250 }],
    });
    expect(await failureOf(done.run.id)).toEqual([]);
  });

  test('a person moves, deletes and adds to what the logger sent, undo brings it back, and export reads what Review left', async () => {
    const done = await ingested({}, { outcome: 'failure', manifest: { failure_events: [{ kind: 'drop', frame: 120 }] } });
    const [sent] = (await reviewOf(done.run.id)).events;
    const edit = (body: object) => app.api(`/api/runs/${done.run.id}/edits`, { body: { id: randomUUID(), edit: body } });
    const exported = async () => (await v1(`/api/v1/runs/${done.run.id}`)).body.run.events;
    expect((await edit({ type: 'move_failure_event', eventId: sent.id, frame: 150 })).status).toBe(200);
    expect((await edit({ type: 'add_failure_event', eventId: randomUUID(), kind: 'collision', frame: 40 })).status).toBe(200);
    expect(await exported()).toEqual([{ kind: 'collision', frame: 40 }, { kind: 'drop', frame: 150 }]);
    expect((await edit({ type: 'delete_failure_event', eventId: sent.id })).status).toBe(200);
    expect(await exported()).toEqual([{ kind: 'collision', frame: 40 }]);
    expect((await app.api(`/api/runs/${done.run.id}/undo`, { body: { id: randomUUID() } })).status).toBe(200);
    expect((await reviewOf(done.run.id)).events).toEqual([{ id: expect.any(String), kind: 'collision', frame: 40 }, { id: sent.id, kind: 'drop', frame: 150 }]);
  });

  test('an episode without events has none, and ending it again adds none', async () => {
    const { id, files } = await uploaded();
    const body = { outcome: 'success', manifest: manifestOf(files, { failure_events: [{ kind: 'drop', frame: 7 }] }) };
    const first = await v1(`/api/v1/episodes/${id}/end`, { body });
    expect((await v1(`/api/v1/episodes/${id}/end`, { body })).body.run).toEqual(first.body.run);
    expect(await stored(first.body.run.id)).toEqual([{ kind: 'drop', frame: 7, run_frames: 300 }]);
    const plain = await ingested();
    expect(await stored(plain.run.id)).toEqual([]);
    expect((await reviewOf(plain.run.id)).events).toBeUndefined();
  });

  test('an event outside the episode is refused with a sentence; a kind outside the three and a 51st event are 400', async () => {
    const { id, files } = await uploaded();
    const end = (failure_events: unknown) => v1(`/api/v1/episodes/${id}/end`, { body: { outcome: 'success', manifest: manifestOf(files, { failure_events }) } });
    const outside = await end([{ kind: 'drop', frame: 300 }]);
    expect(outside.status).toBe(422);
    expect(outside.body.reasons).toEqual(['A failure event is on frame 300, but the episode has 300 frames.']);
    expect((await end([{ kind: 'slip', frame: 1 }])).status).toBe(400);
    expect((await end(Array.from({ length: 51 }, (_, frame) => ({ kind: 'drop', frame })))).status).toBe(400);
    expect((await end(Array.from({ length: 50 }, (_, frame) => ({ kind: 'drop', frame })))).status).toBe(200);
  });
});

describe('export and playback', () => {
  let done: Awaited<ReturnType<typeof ingested>>;
  beforeAll(async () => {
    done = await ingested({ model: 'export model', planner: 'Rules', robot_type: 'so101_follower' });
  });

  test('packs list the pack with its runs', async () => {
    const { status, body } = await v1(`/api/v1/packs?station=${STATION}`);
    expect(status).toBe(200);
    expect(body.packs.slice(0, 4).map((p: Json) => [p.model, p.planner, p.day, p.batch, p.example, p.runs.length])).toEqual([
      ['pi0.5 LoRA v2', null, '2026-10-26', 'round 2b', false, 40],
      ['pi0.5 LoRA v2', 'Rules', '2026-10-26', null, true, 20],
      ['pi0.5 LoRA v1b', null, '2026-10-25', null, true, 20],
      ['pi0.5 LoRA v1', null, '2026-10-24', null, true, 20],
    ]);
    expect(body.packs.find((p: Json) => p.id === done.run.pack_id)).toEqual({
      id: done.run.pack_id, model: 'export model', planner: 'Rules', day: '2026-11-12', batch: null, example: false,
      runs: [{ id: done.run.id, index: 0, outcome: 'completed_with_help' }],
    });
  });

  test('a run carries its outcome, drive segments, subtask segments and failure marker, and follows Review edits', async () => {
    const before = (await v1(`/api/v1/runs/${done.run.id}`)).body.run;
    expect(before).toEqual({
      id: done.run.id, pack_id: done.run.pack_id, index: 0, name: null, episode_id: done.id, task: TASK, robot_type: 'so101_follower', fps: 30, frames: 300,
      started_at: '2026-11-12T10:15:30', outcome: 'completed_with_help', episode_outcome: 'success',
      drive: [{ kind: 'policy', start: 0, end: 200 }, { kind: 'correction', start: 200, end: 300 }],
      subtask: [
        { label: 'reach', start: 0, end: 66, subtask_index: 0, source: 'auto' },
        { label: 'grasp', start: 66, end: 126, subtask_index: 1, source: 'auto' },
        { label: 'lift', start: 126, end: 198, subtask_index: 2, source: 'auto' },
        { label: 'hold', start: 198, end: 300, subtask_index: 3, source: 'auto' },
      ],
      corrections: [],
      events: [],
    });
    expect((await app.api(`/api/runs/${done.run.id}/edits`, { body: { id: randomUUID(), edit: { type: 'move_boundary', lane: 'drive', index: 1, frame: 180 } } })).status).toBe(200);
    expect((await v1(`/api/v1/runs/${done.run.id}`)).body.run.drive).toEqual([{ kind: 'policy', start: 0, end: 180 }, { kind: 'correction', start: 180, end: 300 }]);

    const seeded = (await v1(`/api/v1/packs?station=${STATION}`)).body.packs[0].runs[1];
    expect((await v1(`/api/v1/runs/${seeded.id}`)).body.run).toMatchObject({ index: 1, episode_id: null, episode_outcome: null, outcome: 'failed', fps: 30, frames: 685, task: TASK });
    expect((await v1(`/api/v1/runs/${seeded.id}/files`)).body).toEqual({ files: [] });
    expect((await v1(`/api/v1/runs/${randomUUID()}`)).status).toBe(404);
  });

  test('files come back with signed URLs that need no key and serve the stored bytes, whole and by Range', async () => {
    const { status, body } = await v1(`/api/v1/runs/${done.run.id}/files`);
    expect(status).toBe(200);
    expect(body.files.map((f: Json) => [f.name, f.size, f.sha256])).toEqual(done.files.map((f) => [f.name, f.size, f.sha256]));
    for (const [i, f] of body.files.entries()) {
      const whole = await fetch(f.url);
      expect([whole.status, whole.headers.get('accept-ranges'), whole.headers.get('content-type')]).toEqual([200, 'bytes', done.files[i].content_type]);
      expect(Buffer.from(await whole.arrayBuffer()).equals(done.files[i].bytes)).toBe(true);
    }
    const video = body.files[1];
    const bytes = done.files[1].bytes;
    const ranges: [string, number, number][] = [['bytes=0-99', 0, 99], ['bytes=500-', 500, bytes.length - 1], ['bytes=-10', bytes.length - 10, bytes.length - 1], [`bytes=100-${bytes.length + 50}`, 100, bytes.length - 1]];
    for (const [range, start, end] of ranges) {
      const part = await fetch(video.url, { headers: { range } });
      expect([range, part.status, part.headers.get('content-range')]).toEqual([range, 206, `bytes ${start}-${end}/${bytes.length}`]);
      expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(start, end + 1))).toBe(true);
    }
    const beyond = await fetch(video.url, { headers: { range: `bytes=${bytes.length}-` } });
    expect([beyond.status, beyond.headers.get('content-range')]).toEqual([416, `bytes */${bytes.length}`]);
    expect((await fetch(video.url.replace(/sig=../, 'sig=00'))).status).toBe(403);
    expect((await fetch(video.url.replace('op=get', 'op=put'), { method: 'PUT', body: 'x' })).status).toBe(403);
    expect((await fetch(video.url, { method: 'HEAD' })).status).toBe(200);
  });

  test('the browser gets the same files behind the gate, and the page state names the cameras of the run', async () => {
    const files = await app.api(`/api/runs/${done.run.id}/files`);
    expect([files.status, files.body.files.map((f: Json) => f.name)]).toEqual([200, ['frames.parquet', 'videos/top.mp4', 'videos/wrist.mp4']]);
    expect((await app.anonymous(`/api/runs/${done.run.id}/files`)).status).toBe(401);
    const boot: Bootstrap = (await app.api('/api/bootstrap?today=2026-11-12')).body;
    const pack = boot.state.packs.find((p) => p.id === done.run.pack_id)!;
    expect([pack.model, pack.planner, pack.day]).toEqual(['export model', 'Rules', 'Today']);
    expect(pack.runs[0]).toMatchObject({ id: done.run.id, e: 0, o: 's', n: 300, t: '10:15', cams: ['top', 'wrist'], outcome: 'completed_with_help' });
    expect(boot.state.packs[0].runs.every((r) => r.cams === undefined)).toBe(true);
  });
});

describe('Watch mode polling', () => {
  test('a poll answers nothing new until an episode ends, then that run once', async () => {
    const start = (await app.api('/api/watch?after=0&today=2026-11-12')).body;
    expect(start.arrivals.length).toBeGreaterThan(0);
    const idle = (await app.api(`/api/watch?after=${start.cursor}&today=2026-11-12`)).body;
    expect([idle.cursor, idle.arrivals]).toEqual([start.cursor, []]);

    const done = await ingested({ model: 'watch model' });
    const next = (await app.api(`/api/watch?after=${start.cursor}&today=2026-11-12`)).body;
    expect(next.cursor).toBeGreaterThan(start.cursor);
    expect(next.arrivals).toHaveLength(1);
    expect(next.arrivals[0].pack).toMatchObject({ id: done.run.pack_id, model: 'watch model', day: 'Today' });
    expect(next.arrivals[0].pack.runs).toBeUndefined();
    expect(next.arrivals[0].run).toMatchObject({ id: done.run.id, e: 0, o: 's', outcome: 'completed_with_help', cams: ['top', 'wrist'], s: [['b', 0, 200], ['e', 200, 100]] });
    expect(next.last).toMatchObject({ id: done.id, check: { ok: true } });
    expect((await app.api(`/api/watch?after=${next.cursor}&today=2026-11-12`)).body.arrivals).toEqual([]);
    expect((await app.anonymous('/api/watch?after=0')).status).toBe(401);
  });
});

describe('Review pro on ingested runs', () => {
  test('an ingested run arrives as a proposal and keeps its quality_stats, and Review flags the still and the shaky episode', async () => {
    const stats = [[100, 1], [110, 1.1], [90, 0.9], [20, 1], [105, 4]];
    const runs = [];
    for (const [movement_sum, jerk_rms] of stats) runs.push(await ingested({ model: 'flag model' }, { manifest: { quality_stats: { movement_sum, jerk_rms } } }));
    const bare = await ingested({ model: 'flag model' });
    const packId = runs[0].run.pack_id;

    expect(await database.query(`select manifest->'quality_stats' as stats from episode where id = $1`, [runs[3].id])).toEqual([{ stats: { movement_sum: 20, jerk_rms: 1 } }]);
    expect(await database.query(`select manifest ? 'quality_stats' as has from episode where id = $1`, [bare.id])).toEqual([{ has: false }]);
    // Median movement 100, so anything under 25 is still; jerk quartiles 1.0 and 1.1, so anything over 1.25 is shaky. All six are 300 frames long.
    expect((await app.api(`/api/review/flags?pack=${packId}`)).body).toEqual({
      flagged: [
        { packId, runId: runs[3].run.id, index: 3, flags: ['low_movement'], excluded: false },
        { packId, runId: runs[4].run.id, index: 4, flags: ['jerky'], excluded: false },
      ],
    });

    const proposed = { source: 'auto', state: 'proposed' };
    // The run ended a success with help, so the first pass proposes no failure.
    expect((await app.api(`/api/runs/${bare.run.id}`)).body.run.review).toEqual({
      labelled: false, outcome: proposed, task: [proposed, proposed, proposed, proposed],
      detector: 'rules', quality: null, excluded: false, rescues: [{ start: 200, split: 200, end: 300 }],
    });
    expect((await app.api(`/api/review/next-unlabelled?pack=${packId}`)).body).toEqual({ runId: bare.run.id, packId, index: 5, remaining: 6 });
    expect((await app.api(`/api/runs/${bare.run.id}/confirm`, { body: { id: randomUUID() } })).body.run.review.labelled).toBe(true);
    expect((await app.api(`/api/review/next-unlabelled?pack=${packId}`)).body).toEqual({ runId: runs[4].run.id, packId, index: 4, remaining: 5 });
  });
});

describe('a rotated key', () => {
  test('stops working the moment a new one is made', async () => {
    const old = key;
    key = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body.key;
    expect((await v1(`/api/v1/stations/${STATION}/check`, { key: old })).status).toBe(401);
    expect((await v1(`/api/v1/stations/${STATION}/check`)).status).toBe(200);
  });
});
