import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { ApiStation, ApiStationResults, Bootstrap } from '../../lib/contract';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';
import { ingestEpisode, keyClient, type KeyClient } from '../server/episodes';

// SPEC B12 against `next start`, a real Postgres and the fs file store: more than one station in a company, each with its own tasks, hardware and runs.

let database: TestDatabase;
let app: App;
let blobDir: string;
let v1: KeyClient;
const second = { id: randomUUID(), name: 'so101-02' };
let on2 = '';
/** The episode a logger opened on the second station and never ended. */
let open = '';

const stations = async (cookie?: string): Promise<ApiStation[]> => (await app.api('/api/stations', { cookie })).body.stations;
const bootstrap = async (cookie?: string): Promise<Bootstrap> => (await app.api('/api/bootstrap?today=2026-11-13', { cookie })).body;

beforeAll(async () => {
  buildApp();
  blobDir = mkdtempSync(path.join(tmpdir(), 'aftershock-blobs-'));
  Object.assign(process.env, { AFTERSHOCK_BLOB_STORE: 'fs', AFTERSHOCK_BLOB_DIR: blobDir, AFTERSHOCK_BLOB_SECRET: randomBytes(32).toString('hex') });
  database = await createSeededDatabase();
  app = await startApp(database.url);
  const key = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body.key;
  v1 = keyClient(() => app.base, () => key);
});
afterAll(async () => {
  await app.stop();
  await database.drop();
  rmSync(blobDir, { recursive: true, force: true });
});

describe('stations of one company', () => {
  test('the seeded company has one station, idle, with its 100 runs and its task in use', async () => {
    expect(await stations()).toEqual([
      { id: expect.any(String), name: 'so101-01', robot: 'so101', state: 'idle', driver: null, arm: 'idle', takeoverTarget: false, runs: 100, task: 'Pick up the tube by the cap and lift it', current: true },
    ]);
  });

  test('a name a logger could not pass is refused with the rule in words, and nothing is added', async () => {
    for (const name of ['', 'has space', '-leading', 'x'.repeat(41), 'semi;colon']) {
      const answer = await app.api('/api/stations', { body: { id: randomUUID(), name } });
      expect(answer.status).toBe(400);
      expect(answer.body.issues[0].message).toBe('A station name is 1 to 40 letters, digits, dots, dashes or underscores, and starts with a letter or digit.');
    }
    expect(await stations()).toHaveLength(1);
  });

  test('adding a station is applied once, and the same request again changes nothing', async () => {
    const made = await app.api('/api/stations', { body: second });
    expect(made).toMatchObject({ status: 200, body: { applied: true, station: second } });
    const again = await app.api('/api/stations', { body: second });
    expect(again).toMatchObject({ status: 200, body: { applied: false, station: second } });
    expect((await stations()).map((x) => [x.name, x.runs, x.task, x.current])).toEqual([
      ['so101-01', 100, 'Pick up the tube by the cap and lift it', true],
      ['so101-02', 0, 'Describe the task in plain words', false],
    ]);
    expect(await database.query(`select count(*)::int as n from hardware h join station s on s.id = h.station_id where s.name = 'so101-02'`)).toEqual([{ n: 5 }]);
  });

  test('a second station with a name that is taken is refused in words', async () => {
    const answer = await app.api('/api/stations', { body: { id: randomUUID(), name: 'so101-02' } });
    expect(answer).toMatchObject({ status: 409, body: { error: 'conflict', reason: 'A station named so101-02 already exists. Pick another name.' } });
    expect(await stations()).toHaveLength(2);
  });

  test('picking a station that does not exist is refused and sets no cookie', async () => {
    const answer = await app.api('/api/stations/current', { body: { station: randomUUID() } });
    expect(answer.status).toBe(404);
    expect(answer.setCookie).toEqual([]);
  });

  test('picking the second station sets an http-only cookie, and every read with it is that station: no runs, one task, hardware not set up', async () => {
    const picked = await app.api('/api/stations/current', { body: { station: second.id } });
    expect(picked.status).toBe(200);
    expect(picked.setCookie).toHaveLength(1);
    expect(picked.setCookie[0]).toMatch(new RegExp(`^as_station=${second.id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax$`));
    on2 = picked.setCookie[0].split(';')[0];

    const boot = await bootstrap(on2);
    expect(boot.station).toEqual(second);
    expect(boot.state.station).toMatchObject({ name: 'so101-02', fresh: true, robot: 'so101' });
    expect(boot.state.station.hardware.map((c) => [c.title, c.model, c.img])).toEqual([
      ['Robot arm', 'SO-101', 'img/st_arm.png'], ['Leader arm', 'SO-101', 'img/st_leader.png'],
      ['Top camera', 'not set up', ''], ['Side camera', 'not set up', ''], ['Wrist camera', 'not set up', ''],
    ]);
    expect(boot.state.packs).toEqual([]);
    expect(boot.state.train.demos).toEqual([]);
    expect(boot.state.tasks.map((t) => [t.name, t.inUse, t.subtasks.map((x) => x.name)])).toEqual([['Describe the task in plain words', true, ['reach', 'grasp']]]);
    expect(boot.state.crit).toEqual({ cstep: [], cok: [] });
    expect(boot.state.planner.llm.map((m) => m.connected)).toEqual([false, false, false]);
    expect(boot.state.account.stations).toEqual(['so101-01', 'so101-02']);
    expect((await stations(on2)).map((x) => [x.name, x.current])).toEqual([['so101-01', false], ['so101-02', true]]);

    const first = await bootstrap();
    expect(first.station.name).toBe('so101-01');
    expect(first.state.station.fresh).toBeUndefined();
    expect(first.state.packs).toHaveLength(4);
  });

  test('the page itself is served for the picked station', async () => {
    expect((await app.html('/', on2)).text).toContain('so101-02');
    expect((await app.html('/')).text).not.toContain('so101-02</h2>');
  });

  test('a station cookie that names no station of the company falls back to the first station', async () => {
    const boot = await bootstrap(`as_station=${randomUUID()}`);
    expect(boot.station.name).toBe('so101-01');
    expect((await bootstrap('as_station=not-a-uuid')).station.name).toBe('so101-01');
  });

  test('a task renamed on the second station leaves the first station as it was', async () => {
    const before = (await bootstrap()).state.tasks;
    const renamed = await app.api('/api/station/actions', { cookie: on2, body: { id: randomUUID(), action: { type: 'task/rename', task: 0, name: 'Stack the two cubes' } } });
    expect(renamed.status).toBe(200);
    expect((await bootstrap(on2)).state.tasks[0].name).toBe('Stack the two cubes');
    expect((await bootstrap()).state.tasks).toEqual(before);
  });

  test('an episode a logger sends to the second station by name lands in its runs and nowhere else, and the station is no longer fresh', async () => {
    const sent = await ingestEpisode(v1, { station: 'so101-02', model: 'second station model', start: { task: 'Stack the two cubes' }, manifest: { task: 'Stack the two cubes' } });
    const boot = await bootstrap(on2);
    expect(boot.state.packs.map((p) => [p.model, p.runs.map((r) => r.id)])).toEqual([['second station model', [sent.runId]]]);
    expect(boot.state.station.fresh).toBeUndefined();
    const first = await bootstrap();
    expect(first.state.packs.flatMap((p) => p.runs.map((r) => r.id))).not.toContain(sent.runId);
    expect(first.state.packs).toHaveLength(4);
    expect((await stations()).map((x) => [x.name, x.runs])).toEqual([['so101-01', 100], ['so101-02', 1]]);
  });

  test('a run of the other station cannot be read or edited through the picked station', async () => {
    const mine = (await bootstrap(on2)).state.packs[0].runs[0].id!;
    const edited = await app.api(`/api/runs/${mine}/edits`, { body: { id: randomUUID(), edit: { type: 'rename', name: 'from the wrong station' } } });
    expect(edited.status).toBe(404);
    expect(await database.query(`select name from run where id = $1`, [mine])).toEqual([{ name: null }]);
  });

  test('an episode that is open now shows the station as recording', async () => {
    const id = randomUUID();
    const start = await v1('/api/v1/episodes', {
      body: {
        id, station: 'so101-02', task: 'Stack the two cubes', fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }],
        features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } }, started_at: '2026-11-13T10:15:30.123456+00:00', source: 'logger', model: 'second station model',
      },
    });
    expect(start.status).toBe(201);
    expect((await stations()).map((x) => [x.name, x.state])).toEqual([['so101-01', 'idle'], ['so101-02', 'recording']]);
    open = id;
  });
});

describe('who drives the episode a logger has open', () => {
  const doing = async () => (await stations()).map((x) => [x.name, x.state, x.driver]);
  const say = (driver: unknown, episode = open) => v1(`/api/v1/episodes/${episode}/driver`, { body: { driver } });

  test('an open episode whose logger has not said who drives is recording with no driver', async () => {
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', null]]);
  });

  test('the station names the driver the logger said last', async () => {
    expect(await say('policy')).toEqual({ status: 200, body: { status: 'open' } });
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', 'policy']]);
    expect(await say('human')).toEqual({ status: 200, body: { status: 'open' } });
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', 'human']]);
  });

  test('a driver outside the two is 400, an unknown episode is 404, a call without the key is 401, and none of them changes the driver', async () => {
    expect((await say('robot')).status).toBe(400);
    expect((await say('policy', randomUUID())).status).toBe(404);
    expect((await v1(`/api/v1/episodes/${open}/driver`, { body: { driver: 'policy' }, key: null })).status).toBe(401);
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', 'human']]);
  });

  test('a logger that stopped saying who drives leaves the station recording with no driver after 15 seconds', async () => {
    await database.query(`update episode set driver_at = now() - interval '16 seconds' where id = $1`, [open]);
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', null]]);
  });

  test('an episode that began long ago is still recording while its logger says who drives, and idle once it stops', async () => {
    await database.query(`update episode set created_at = now() - interval '11 minutes' where id = $1`, [open]);
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'idle', null]]);
    expect((await say('policy')).status).toBe(200);
    expect(await doing()).toEqual([['so101-01', 'idle', null], ['so101-02', 'recording', 'policy']]);
  });

  test('a report for an episode that has ended answers complete and the station stays idle', async () => {
    const [ended] = await database.query<{ id: string }>(`select e.id from episode e join station st on st.id = e.station_id where st.name = 'so101-01' and e.status = 'complete' limit 1`);
    expect(await say('human', ended.id)).toEqual({ status: 200, body: { status: 'complete' } });
    expect((await doing())[0]).toEqual(['so101-01', 'idle', null]);
    expect(await database.query(`select driver, driver_at from episode where id = $1`, [ended.id])).toEqual([{ driver: null, driver_at: null }]);
  });
});

describe('arm states and the one Take over target (SPEC B12)', () => {
  let third = '';
  let on3 = '';
  const arms = async () => (await stations()).map((x) => [x.name, x.arm, x.takeoverTarget]);
  // The Run screen names the station of its page; here it is always the station the cookie picks.
  const pageOf = (cookie?: string) => ({ 'x-aftershock-station': cookie === on2 ? 'so101-02' : cookie === on3 ? 'so101-03' : 'so101-01' });
  const report = (state: string, cookie?: string) => app.api('/api/stations/arm', { cookie, body: { state }, headers: pageOf(cookie) });
  const takeOver = (station: string, cookie?: string) => app.api('/api/stations/takeover', { cookie, body: { station } });

  beforeAll(async () => {
    third = randomUUID();
    await app.api('/api/stations', { body: { id: third, name: 'so101-03' } });
    on3 = `as_station=${third}`;
  });

  test('every station starts idle and none is the target', async () => {
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'idle', false], ['so101-03', 'idle', false]]);
  });

  test('a report names the arm state of the station the browser works on, and only the four states are taken', async () => {
    expect((await report('policy_running', on2)).status).toBe(200);
    expect((await report('needs_help', on3)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'policy_running', false], ['so101-03', 'needs_help', false]]);
    expect((await report('recording', on2)).status).toBe(400);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'policy_running', false], ['so101-03', 'needs_help', false]]);
  });

  test('taking over a station makes it the target and the station the browser works on', async () => {
    const taken = await takeOver(second.id);
    expect(taken).toMatchObject({ status: 200, body: { station: second } });
    expect(taken.setCookie[0]).toMatch(new RegExp(`^as_station=${second.id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax$`));
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'policy_running', true], ['so101-03', 'needs_help', false]]);
  });

  test('taking over another station moves the target: there is one at a time', async () => {
    expect((await takeOver(third)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'policy_running', false], ['so101-03', 'needs_help', true]]);
    expect(await database.query(`select count(*)::int as n from station where takeover_target`)).toEqual([{ n: 1 }]);
  });

  test('an arm a person starts to drive becomes the target, whichever station was the target before', async () => {
    expect((await report('human_driving', on2)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'human_driving', true], ['so101-03', 'needs_help', false]]);
  });

  test('the repeated report of an arm a person already drives does not take the target back from a station taken over after it', async () => {
    expect((await takeOver(third)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'human_driving', false], ['so101-03', 'needs_help', true]]);
    // The Run screen of so101-02 repeats its report every few seconds while its run is on.
    expect((await report('human_driving', on2)).status).toBe(200);
    expect((await report('human_driving', on2)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'human_driving', false], ['so101-03', 'needs_help', true]]);
    // Handed back and taken again, it is a new takeover, and the target follows it.
    expect((await report('policy_running', on2)).status).toBe(200);
    expect((await report('human_driving', on2)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'human_driving', true], ['so101-03', 'needs_help', false]]);
  });

  test('an idle arm and an arm a person drives cannot be taken over, and the refusal says why', async () => {
    const [first] = await stations();
    expect(await takeOver(first.id)).toMatchObject({ status: 409, body: { reason: 'so101-01 is idle, so there is nothing to take over.' } });
    expect(await takeOver(second.id)).toMatchObject({ status: 409, body: { reason: 'A person is already driving so101-02.' } });
    expect(await takeOver(randomUUID())).toMatchObject({ status: 404, body: { reason: 'The company has no such station.' } });
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'human_driving', true], ['so101-03', 'needs_help', false]]);
  });

  test('an arm that goes idle is no target any more', async () => {
    expect((await report('idle', on2)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'idle', false], ['so101-03', 'needs_help', false]]);
    expect(await database.query(`select count(*)::int as n from station where takeover_target`)).toEqual([{ n: 0 }]);
  });

  test('a report that stopped coming goes stale after 15 seconds, and the arm reads as idle and is no target', async () => {
    expect((await takeOver(third)).status).toBe(200);
    expect(await arms()).toEqual([['so101-01', 'idle', false], ['so101-02', 'idle', false], ['so101-03', 'needs_help', true]]);
    await database.query(`update station set arm_state_at = now() - interval '14 seconds' where id = $1`, [third]);
    expect((await arms())[2]).toEqual(['so101-03', 'needs_help', true]);
    await database.query(`update station set arm_state_at = now() - interval '16 seconds' where id = $1`, [third]);
    expect((await arms())[2]).toEqual(['so101-03', 'idle', false]);
    expect(await takeOver(third)).toMatchObject({ status: 409, body: { reason: 'so101-03 is idle, so there is nothing to take over.' } });
  });

  test('two browsers that take over different stations at once leave one target', async () => {
    await report('policy_running', on2);
    await report('policy_running', on3);
    for (let round = 0; round < 5; round++) {
      const answers = await Promise.all([takeOver(second.id), takeOver(third)]);
      expect(answers.map((a) => a.status)).toEqual([200, 200]);
      expect(await database.query(`select count(*)::int as n from station where takeover_target`)).toEqual([{ n: 1 }]);
    }
    await report('idle', on2);
    await report('idle', on3);
  });
});

describe('Take over in the station list is left for the Run screen that drives the arm (SPEC B12)', () => {
  const pageOf = (cookie?: string) => ({ 'x-aftershock-station': cookie === on2 ? 'so101-02' : 'so101-01' });
  const report = (state: string, cookie?: string) => app.api('/api/stations/arm', { cookie, body: { state }, headers: pageOf(cookie) });
  const takeOver = (station: string) => app.api('/api/stations/takeover', { body: { station } });
  const command = async (cookie?: string) => (await app.api('/api/stations/arm', { cookie, headers: pageOf(cookie) })).body.command;
  const requestedAt = async () => (await database.query<{ at: Date | null }>(`select takeover_requested_at as at from station where id = $1`, [second.id]))[0].at;

  test('a Run screen is asked nothing while nobody pressed Take over for its station', async () => {
    await report('policy_running', on2);
    expect(await app.api('/api/stations/arm', { cookie: on2, headers: pageOf(on2) })).toMatchObject({ status: 200, body: { command: null } });
  });

  test('a Run screen left open on one station after the browser switched to another is refused, so it never relays that station\'s Take over', async () => {
    expect((await takeOver(second.id)).status).toBe(200);
    expect((await command(on2)).kind).toBe('takeover');
    // The page of so101-01 still polls, and the shared cookie now picks so101-02.
    const stale = { cookie: on2, headers: { 'x-aftershock-station': 'so101-01' } };
    expect(await app.api('/api/stations/arm', stale)).toMatchObject({
      status: 409,
      body: { error: 'station_changed', reason: 'This page works on so101-01, and this browser has switched to so101-02 since it was loaded. Reload the page.' },
    });
    expect(await app.api('/api/stations/arm', { ...stale, body: { state: 'human_driving' } })).toMatchObject({ status: 409, body: { error: 'station_changed' } });
    // A page that does not say its station is refused too.
    expect(await app.api('/api/stations/arm', { cookie: on2 })).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect((await app.api('/api/stations/arm', { cookie: on2, body: { state: 'human_driving' } })).status).toBe(400);
    // Nothing of so101-02 changed: its arm is still the policy's and its Take over still waits for its own Run screen.
    expect((await stations()).find((x) => x.id === second.id)?.arm).toBe('policy_running');
    expect((await command(on2)).kind).toBe('takeover');
    await database.query(`update station set takeover_requested_at = null where id = $1`, [second.id]);
  });

  test('a press from a browser on another station leaves one take-over command for the pressed station only, and reading it does not use it up', async () => {
    expect((await takeOver(second.id)).status).toBe(200);
    const at = (await requestedAt())!;
    expect(await command(on2)).toEqual({ kind: 'takeover', id: at.toISOString() });
    expect(await command(on2)).toEqual({ kind: 'takeover', id: at.toISOString() });
    expect(await command()).toBeNull();
  });

  test('a second press while the first waits is the same command, so two presses are one takeover', async () => {
    const first = await command(on2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await takeOver(second.id)).status).toBe(200);
    expect(await command(on2)).toEqual(first);
  });

  test('the command is gone once the arm is a person\'s, and handing back does not bring it back', async () => {
    await report('human_driving', on2);
    expect(await command(on2)).toBeNull();
    expect(await requestedAt()).toBeNull();
    await report('policy_running', on2);
    expect(await command(on2)).toBeNull();
  });

  test('a press after that is a new command with its own id', async () => {
    await database.query(`update station set takeover_requested_at = '2026-01-01T00:00:00Z' where id = $1`, [second.id]);
    expect(await command(on2)).toBeNull();
    expect((await takeOver(second.id)).status).toBe(200);
    const next = await command(on2);
    expect(next).toEqual({ kind: 'takeover', id: (await requestedAt())!.toISOString() });
    expect(next.id > '2026-11').toBe(true);
  });

  test('a command nobody acted on is dropped after 15 seconds', async () => {
    await database.query(`update station set takeover_requested_at = now() - interval '14 seconds' where id = $1`, [second.id]);
    expect((await command(on2)).kind).toBe('takeover');
    await database.query(`update station set takeover_requested_at = now() - interval '16 seconds' where id = $1`, [second.id]);
    expect(await command(on2)).toBeNull();
  });

  test('an arm whose reports stopped, and an arm that went idle, have no command', async () => {
    expect((await takeOver(second.id)).status).toBe(200);
    expect((await command(on2)).kind).toBe('takeover');
    await database.query(`update station set arm_state_at = now() - interval '16 seconds' where id = $1`, [second.id]);
    expect(await command(on2)).toBeNull();
    await report('needs_help', on2);
    expect((await command(on2)).kind).toBe('takeover');
    await report('idle', on2);
    expect(await command(on2)).toBeNull();
    expect(await requestedAt()).toBeNull();
  });
});

describe('results by station (SPEC B12)', () => {
  const results = async (cookie?: string): Promise<ApiStationResults[]> => (await app.api('/api/results/stations', { cookie })).body.rows;
  const saveRun = (cookie: string, outcome: string, segs: [string, number, number][]) =>
    app.api('/api/runs', { cookie, body: { id: randomUUID(), model: 'pi0.5 LoRA v2', planner: '', outcome, frames: segs.reduce((n, x) => n + x[2], 0), segs, clock: '10:00', date: '2026-11-13' } });

  test('every model and planner at every station is counted from its saved runs, and the example model runs are left out', async () => {
    expect(await results()).toEqual([
      { stationId: expect.any(String), station: 'so101-01', current: true, model: 'pi0.5 LoRA v2', planner: null, plannerVersion: null, autonomous: 31, helped: 0, failed: 9, aborted: 0, intervened: 9, replays: 0 },
      { stationId: second.id, station: 'so101-02', current: false, model: 'second station model', planner: null, plannerVersion: null, autonomous: 1, helped: 0, failed: 0, aborted: 0, intervened: 0, replays: 0 },
    ]);
    expect(await database.query(`select count(*)::int as n from pack where is_example`)).toEqual([{ n: 3 }]);
  });

  test('runs of the same model on the second station are their own row: a success, a failure nobody took over, and a failure with a takeover', async () => {
    for (const [outcome, segs] of [['s', [['b', 0, 300]]], ['f', [['b', 0, 300]]], ['f', [['b', 0, 200], ['e', 200, 100]]]] as [string, [string, number, number][]][]) {
      expect((await saveRun(on2, outcome, segs)).status).toBeLessThan(300);
    }
    const rows = await results(on2);
    expect(rows.map((r) => [r.station, r.current, r.model, r.autonomous, r.helped, r.failed, r.aborted, r.intervened])).toEqual([
      ['so101-01', false, 'pi0.5 LoRA v2', 31, 0, 9, 0, 9],
      ['so101-02', true, 'pi0.5 LoRA v2', 1, 0, 2, 0, 1],
      ['so101-02', true, 'second station model', 1, 0, 0, 0, 0],
    ]);
  });
});
