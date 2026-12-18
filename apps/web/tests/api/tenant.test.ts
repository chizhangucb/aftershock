import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashKey, newKey } from '../../lib/server/auth';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';
import { ingestEpisode, keyClient, type Ingested, type KeyClient } from '../server/episodes';

// Tenant isolation against `next start` and a real Postgres: a second company with its own key, station, run, open episode and
// training job, and every route of the first company's key and of the browser session asked for the second company's rows.

let database: TestDatabase;
let app: App;
let blobDir: string;
let mine: KeyClient;
let theirs: KeyClient;
let theirRun: Ingested;
const other = { company: randomUUID(), station: randomUUID(), task: randomUUID(), model: randomUUID(), base: randomUUID(), job: randomUUID(), openEpisode: randomUUID() };

beforeAll(async () => {
  buildApp();
  blobDir = mkdtempSync(path.join(tmpdir(), 'aftershock-blobs-'));
  Object.assign(process.env, { AFTERSHOCK_BLOB_STORE: 'fs', AFTERSHOCK_BLOB_DIR: blobDir, AFTERSHOCK_BLOB_SECRET: randomBytes(32).toString('hex') });
  database = await createSeededDatabase();
  app = await startApp(database.url);
  const myKey = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body.key;
  mine = keyClient(() => app.base, () => myKey);

  // The second company is made behind the app's back: no route creates a company yet. It is newer, so the browser session is the first one's.
  const theirKey = newKey();
  await database.query(`insert into company (id, slug, name, created_at) values ($1, 'other-lab', 'Other Lab', now() + interval '1 hour')`, [other.company]);
  await database.query(`insert into station (id, company_id, name) values ($1, $2, 'their-arm')`, [other.station, other.company]);
  await database.query(`insert into hardware (station_id, position, title, model, img, is_arm, drive_detail, log_detail, camera) values ($1, 0, 'Top camera', 'c', '', false, 'd', 'l', 'top'), ($1, 1, 'Wrist camera', 'c', '', false, 'd', 'l', 'wrist')`, [other.station]);
  await database.query(`insert into task (id, station_id, position, name, in_use) values ($1, $2, 0, 'Sort the screws', true)`, [other.task, other.station]);
  await database.query(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, $3)`, [other.company, hashKey(theirKey), theirKey.slice(-4)]);
  await database.query(`insert into model (id, company_id, name, family, is_base, train_order) values ($1, $3, 'SmolVLA', 'SmolVLA', true, 0), ($2, $3, 'their model', 'SmolVLA', false, null)`, [other.base, other.model, other.company]);
  await database.query(`insert into train_job (id, company_id, model_id, base_model_id, method, steps, recipe, data, prompts) values ($1, $2, $3, $4, 'full', 100, 'Teleop', '1 teleop', 'Task only')`, [other.job, other.company, other.model, other.base]);
  theirs = keyClient(() => app.base, () => theirKey);
  theirRun = await ingestEpisode(theirs, { station: 'their-arm', model: 'their model', start: { task: 'Sort the screws' }, manifest: { task: 'Sort the screws' } });
  const open = await theirs('/api/v1/episodes', {
    body: {
      id: other.openEpisode, station: 'their-arm', task: 'Sort the screws', fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }],
      features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } }, started_at: '2026-11-13T10:15:30.123456+00:00', source: 'logger', model: 'their model',
    },
  });
  expect(open.status).toBe(201);
});
afterAll(async () => {
  await app.stop();
  await database.drop();
  rmSync(blobDir, { recursive: true, force: true });
});

const untouched = async () => ({
  run: await database.query(`select name, outcome, quality from run where id = $1`, [theirRun.runId]),
  episode: await database.query(`select status from episode where id = $1`, [other.openEpisode]),
  job: await database.query(`select state, runner_id, last_seq from train_job where id = $1`, [other.job]),
  files: await database.query(`select count(*)::int as n from episode_file f join episode e on e.id = f.episode_id where e.station_id = $1`, [other.station]),
});

describe('a key of one company asked for the rows of another', () => {
  test('the other company can read its own run, so the rows asked for below do exist', async () => {
    expect((await theirs(`/api/v1/runs/${theirRun.runId}`)).status).toBe(200);
    expect((await theirs(`/api/v1/runs/${theirRun.runId}/files`)).body.files).toHaveLength(3);
    expect((await theirs('/api/v1/whoami')).body).toMatchObject({ company: { name: 'Other Lab' }, stations: [{ name: 'their-arm' }] });
  });

  test('whoami and the pack list name only the key\'s own company', async () => {
    const who = (await mine('/api/v1/whoami')).body;
    expect(who.company.name).toBe('Chad Tube Pick');
    expect(who.stations.map((x: { name: string }) => x.name)).toEqual(['so101-01']);
    expect((await mine('/api/v1/packs?station=their-arm')).status).toBe(404);
    expect((await mine('/api/v1/stations/their-arm')).status).toBe(404);
    expect((await mine('/api/v1/stations/their-arm/check')).status).toBe(404);
  });

  test('its run, the files of its run and its training data answer 404, with no signed URL in the answer', async () => {
    for (const pathname of [`/api/v1/runs/${theirRun.runId}`, `/api/v1/runs/${theirRun.runId}/files`, `/api/v1/train-jobs/${other.job}/dataset`]) {
      const answer = await mine(pathname);
      expect(answer.status, pathname).toBe(404);
      expect(JSON.stringify(answer.body), pathname).not.toMatch(/sig=|blobs\//);
    }
  });

  test('its open episode takes no upload grant, no driver and no end from the wrong key, and an episode started on its station is refused', async () => {
    const before = await untouched();
    const file = { name: 'frames.parquet', size: 10, sha256: 'ab'.repeat(32), content_type: 'application/vnd.apache.parquet' };
    expect((await mine(`/api/v1/episodes/${other.openEpisode}/uploads`, { body: { files: [file] } })).status).toBe(404);
    expect((await mine(`/api/v1/episodes/${other.openEpisode}/driver`, { body: { driver: 'human' } })).status).toBe(404);
    expect(await database.query(`select driver from episode where id = $1`, [other.openEpisode])).toEqual([{ driver: null }]);
    expect((await mine(`/api/v1/episodes/${other.openEpisode}/end`, { body: { outcome: 'success', manifest: {} } })).status).toBeGreaterThanOrEqual(400);
    const started = await mine('/api/v1/episodes', {
      body: {
        id: randomUUID(), station: 'their-arm', task: 'x', fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }],
        features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } }, started_at: '2026-11-13T10:15:30.123456+00:00', source: 'logger', model: 'm',
      },
    });
    expect(started.status).toBe(404);
    expect(await untouched()).toEqual(before);
  });

  test('a runner of the first company is never handed the other company\'s job and cannot report on it', async () => {
    const before = await untouched();
    const runner = (await mine('/api/v1/runner/register', { body: { id: randomUUID(), name: 'mine', host: 'box', gpus: [], backends: ['lerobot', 'openpi'], version: '0.1.0' } })).body.runner_id;
    expect(runner).toMatch(/^[0-9a-f-]{36}$/);
    for (let i = 0; i < 3; i++) {
      const claim = await mine('/api/v1/runner/claim', { body: { id: randomUUID(), runner_id: runner } });
      expect(claim.status).toBe(200);
      expect(claim.body.job?.id).not.toBe(other.job);
    }
    const event = await mine(`/api/v1/runner/jobs/${other.job}/events`, { body: { id: randomUUID(), seq: 1, claim: randomUUID(), state: 'failed', reason: 'from the wrong company' } });
    expect(event.status).toBe(404);
    expect(await untouched()).toEqual(before);
  });
});

describe('the browser session of the first company asked for the rows of another', () => {
  test('a station cookie that names the other company\'s station is ignored: every read is the first company\'s own station', async () => {
    const cookie = `as_station=${other.station}`;
    const boot = (await app.api('/api/bootstrap?today=2026-11-13', { cookie })).body;
    expect(boot.company.name).toBe('Chad Tube Pick');
    expect(boot.station.name).toBe('so101-01');
    expect(JSON.stringify(boot)).not.toMatch(/their-arm|Sort the screws|their model|Other Lab/);
    expect(JSON.stringify((await app.api('/api/stations', { cookie })).body)).not.toMatch(/their-arm/);
    expect((await app.html('/', cookie)).text).not.toMatch(/their-arm|Sort the screws|Other Lab/);
    expect((await app.api('/api/stations/current', { body: { station: other.station } })).status).toBe(404);
    // SPEC B12: the other company's arm cannot be taken over, and a report under its station's cookie lands on the first company's own station.
    expect((await app.api('/api/stations/takeover', { body: { station: other.station } })).status).toBe(404);
    const page = { 'x-aftershock-station': 'so101-01' };
    expect((await app.api('/api/stations/arm', { cookie, body: { state: 'human_driving' }, headers: page })).status).toBe(200);
    expect(await database.query(`select c.name as company, s.arm_state, s.takeover_target from station s join company c on c.id = s.company_id order by 1`)).toEqual([
      { company: 'Chad Tube Pick', arm_state: 'human_driving', takeover_target: true },
      { company: 'Other Lab', arm_state: 'idle', takeover_target: false },
    ]);
    expect((await app.api('/api/stations/arm', { body: { state: 'idle' }, headers: page })).status).toBe(200);
  });

  test('its run cannot be edited, undone, confirmed or read, its job cannot be read or cancelled, and nothing of it changed', async () => {
    const before = await untouched();
    const id = () => randomUUID();
    expect((await app.api(`/api/runs/${theirRun.runId}/edits`, { body: { id: id(), edit: { type: 'rename', name: 'taken over' } } })).status).toBe(404);
    expect((await app.api(`/api/runs/${theirRun.runId}/undo`, { body: { id: id() } })).status).toBe(404);
    expect((await app.api('/api/review/bulk', { body: { id: id(), runIds: [theirRun.runId], edit: { type: 'set_quality', quality: 1 } } })).status).toBeGreaterThanOrEqual(400);
    expect((await app.api(`/api/train/jobs/${other.job}`)).status).toBe(404);
    expect((await app.api(`/api/train/jobs/${other.job}/cancel`, { body: { id: id() } })).status).toBe(404);
    expect((await app.api('/api/train/jobs')).body.jobs.map((j: { id: string }) => j.id)).not.toContain(other.job);
    expect(await untouched()).toEqual(before);
  });
});
