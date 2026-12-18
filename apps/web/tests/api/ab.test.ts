import { randomUUID } from 'node:crypto';
import { abSchedule } from '@aftershock/stats';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { ApiAbSession, Bootstrap } from '../../lib/contract';
import { importSource } from '../../lib/server/repo/state';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';

// SPEC B14 and B6 against `next start` and a real Postgres: the A/B session routes and the "same setup" box.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const A = { model: 'smolvla_100', planner: '' };
const B = { model: 'smolvla_100_dagger', planner: '' };
// The smallest JPEG header there is, as base64: enough for the server to tell it is one.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');

let database: TestDatabase;
let app: App;

beforeAll(async () => {
  buildApp();
  database = await createSeededDatabase();
  app = await startApp(database.url, { password: PASSWORD });
});
afterAll(async () => {
  await app.stop();
  await database.drop();
});
beforeEach(async () => {
  await database.query('delete from ab_session');
});

const start = (over: Json = {}) => app.api('/api/ab/sessions', { body: { id: randomUUID(), a: A, b: B, pairs: 4, seed: 7, evaluator: 'Chi', lightingNote: 'window blind down', date: '2026-11-13', ...over } });
async function session(over: Json = {}): Promise<ApiAbSession> {
  const made = await start(over);
  expect([made.status, made.body.reason]).toEqual([201, undefined]);
  return made.body.session;
}
/** Saves a run of a model the way the Run screen does and gives its id. */
async function run(side: { model: string; planner: string }, outcome: 's' | 'f' = 's'): Promise<string> {
  const saved = await app.api('/api/runs', { body: { id: randomUUID(), model: side.model, planner: side.planner, outcome, frames: 300, segs: [['b', 0, 300]], clock: '10:00', date: '2026-11-13' } });
  expect(saved.status).toBe(201);
  return saved.body.run.id;
}
const attach = (s: ApiAbSession, pair: number, position: number, runId: string) => app.api(`/api/ab/sessions/${s.id}/runs`, { body: { id: randomUUID(), pair, position, runId } });
const sideOf = (s: ApiAbSession, pair: number, position: number) => (s.slots.find((x) => x.pair === pair && x.position === position)!.arm === 'A' ? A : B);

describe('starting a session', () => {
  test('the order is the one abSchedule draws from the seed, stored as one slot per run with what B14 keeps', async () => {
    const made = await session();
    expect(made.order).toEqual(['BA', 'AB', 'BA', 'AB']);
    const drawn = abSchedule({ seed: 7, pairs: 4 });
    expect(drawn.ok && drawn.value.order).toEqual(made.order);
    expect(made.slots.map((x) => `${x.pair}.${x.position}${x.arm}`)).toEqual(['0.0B', '0.1A', '1.0A', '1.1B', '2.0B', '2.1A', '3.0A', '3.1B']);
    expect(made.slots.every((x) => x.runId === null && x.outcome === null && !x.hasPhoto)).toBe(true);
    expect(made).toMatchObject({ a: A, b: B, pairs: 4, seed: 7, evaluator: 'Chi', lightingNote: 'window blind down', day: '2026-11-13', ended: false });
    expect(made.criteriaVersion).toMatch(/^[0-9a-f]{8}$/);
    expect(made.criteria.cok.map((row) => row[0])).toEqual(['Grip', 'Lift', 'Hold']);
    const rows = await database.query('select pair, position, arm from ab_run where session_id = $1 order by pair, position', [made.id]);
    expect(rows.map((r) => `${r.pair}.${r.position}${r.arm}`)).toEqual(made.slots.map((x) => `${x.pair}.${x.position}${x.arm}`));
  });

  test('the same seed and pair count give the same order again, and another seed another order', async () => {
    const first = await session({ pairs: 12, seed: 2026 });
    await app.api(`/api/ab/sessions/${first.id}/end`, { body: { id: randomUUID() } });
    const again = await session({ pairs: 12, seed: 2026 });
    await app.api(`/api/ab/sessions/${again.id}/end`, { body: { id: randomUUID() } });
    const other = await session({ pairs: 12, seed: 2027 });
    expect(again.order).toEqual(first.order);
    expect(other.order).not.toEqual(first.order);
    expect(first.order.filter((o) => o === 'AB')).toHaveLength(6);
  });

  test('a repeat of the request finds the session it made', async () => {
    const id = randomUUID();
    const first = await start({ id });
    const repeat = await start({ id });
    expect([first.status, repeat.status]).toEqual([201, 200]);
    expect(repeat.body.session).toEqual(first.body.session);
    expect(await database.query('select id from ab_session')).toHaveLength(1);
  });

  test('a seed left out is drawn by the server and kept', async () => {
    const made = await session({ seed: undefined });
    const drawn = abSchedule({ seed: made.seed, pairs: 4 });
    expect(drawn.ok && drawn.value.order).toEqual(made.order);
  });

  test('refuses a second open session, two equal sides, an unknown model and a missing evaluator, each with its reason', async () => {
    await session();
    expect(await start()).toMatchObject({ status: 409, body: { reason: 'an A/B session is already open on this station; end it before starting another' } });
    await database.query('delete from ab_session');
    expect(await start({ b: A })).toMatchObject({ status: 422, body: { reason: 'A and B are the same model and planner, so there is nothing to compare' } });
    expect(await start({ b: { model: 'no such model', planner: '' } })).toMatchObject({ status: 404, body: { reason: 'no model named "no such model"' } });
    expect((await start({ evaluator: '  ' })).status).toBe(400);
    expect((await start({ pairs: 0 })).status).toBe(400);
    expect(await database.query('select id from ab_session')).toHaveLength(0);
  });

  test('the same model with two planners is a session', async () => {
    const made = await session({ a: { model: 'pi0.5 LoRA v2', planner: '' }, b: { model: 'pi0.5 LoRA v2', planner: 'Rules' } });
    expect([made.a.planner, made.b.planner]).toEqual(['', 'Rules']);
  });
});

describe('filing runs into pairs', () => {
  test('a run goes into the next slot only, and only when it is of the model that slot was drawn for', async () => {
    const made = await session({ pairs: 2 });
    const first = await run(sideOf(made, 0, 0), 's');
    const wrong = await run(sideOf(made, 0, 1), 'f');

    expect(await attach(made, 0, 1, wrong)).toMatchObject({ status: 409, body: { reason: 'the next run of the session is run 1 of pair 1' } });
    expect(await attach(made, 0, 0, wrong)).toMatchObject({ status: 422, body: { reason: 'that run is of smolvla_100, and this slot was drawn for smolvla_100_dagger' } });

    const filed = await attach(made, 0, 0, first);
    expect(filed.status).toBe(201);
    expect(filed.body.session.slots[0]).toMatchObject({ runId: first, outcome: 'autonomous_success', replay: false });
    expect((await attach(made, 0, 0, first)).status).toBe(200);
    expect(await attach(made, 0, 1, first)).toMatchObject({ status: 422 });

    const second = await attach(made, 0, 1, wrong);
    expect(second.body.session.slots[1]).toMatchObject({ runId: wrong, outcome: 'failed' });
    expect(second.body.session.ended).toBe(false);
  });

  test('the last run ends the session, and the list gives every session with its outcomes', async () => {
    const made = await session({ pairs: 1 });
    await attach(made, 0, 0, await run(sideOf(made, 0, 0), 'f'));
    const done = await attach(made, 0, 1, await run(sideOf(made, 0, 1), 's'));
    expect(done.body.session.ended).toBe(true);
    expect(await attach(made, 0, 0, await run(A))).toMatchObject({ status: 409 });

    const listed = (await app.api('/api/ab/sessions')).body.sessions as ApiAbSession[];
    expect(listed).toHaveLength(1);
    expect(listed[0].slots.map((x) => x.outcome)).toEqual(['failed', 'autonomous_success']);
    // With the first session over, the next one may start.
    expect((await start()).status).toBe(201);
  });

  test('a session ended early keeps the runs it has and takes no more', async () => {
    const made = await session({ pairs: 2 });
    await attach(made, 0, 0, await run(sideOf(made, 0, 0)));
    const ended = await app.api(`/api/ab/sessions/${made.id}/end`, { body: { id: randomUUID() } });
    expect(ended.body.session.ended).toBe(true);
    expect(ended.body.session.slots.filter((x: Json) => x.runId)).toHaveLength(1);
    expect(await attach(made, 0, 1, await run(sideOf(made, 0, 1)))).toMatchObject({ status: 409, body: { reason: 'the session has ended' } });
  });

  test('a run deleted from the database leaves its slot empty, not the session broken', async () => {
    const made = await session({ pairs: 1 });
    const id = await run(sideOf(made, 0, 0));
    await attach(made, 0, 0, id);
    await database.query('delete from run where id = $1', [id]);
    const [listed] = (await app.api('/api/ab/sessions')).body.sessions as ApiAbSession[];
    expect(listed.slots[0]).toMatchObject({ runId: null, outcome: null });
  });

  test('the photo of a run is kept once and read back byte for byte; what is not a JPEG is refused', async () => {
    const made = await session({ pairs: 1 });
    const post = (jpeg: string, pair = 0) => app.api(`/api/ab/sessions/${made.id}/photo`, { body: { id: randomUUID(), pair, position: 0, jpeg } });
    expect(await post(Buffer.from('this is not a picture').toString('base64'))).toMatchObject({ status: 422, body: { reason: 'the photo is not a JPEG' } });
    expect((await post(JPEG, 5)).status).toBe(404);
    expect((await post(JPEG)).status).toBe(201);
    expect((await post(JPEG)).status).toBe(200);
    const got = await fetch(`${app.base}/api/ab/sessions/${made.id}/photo?pair=0&position=0`, { headers: { cookie: (await cookieOf()) } });
    expect([got.status, got.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect(Buffer.from(await got.arrayBuffer()).toString('base64')).toBe(JPEG);
    const [listed] = (await app.api('/api/ab/sessions')).body.sessions as ApiAbSession[];
    expect(listed.slots.map((x) => x.hasPhoto)).toEqual([true, false]);
    expect((await app.anonymous(`/api/ab/sessions/${made.id}/photo?pair=0&position=1`)).status).toBe(401);
    expect((await app.api(`/api/ab/sessions/${made.id}/photo?pair=0&position=1`)).status).toBe(404);
  });
});

/** The gate cookie of the signed-in client, for a request that reads bytes instead of JSON. */
async function cookieOf(): Promise<string> {
  const login = await fetch(`${app.base}/__login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  return login.headers.getSetCookie()[0].split(';')[0];
}
const PASSWORD = 'ab-test-throwaway-gate-password';

describe('the same-setup box', () => {
  test('is missing until someone says, then holds what they said', async () => {
    const packs = async () => ((await app.api('/api/bootstrap')).body as Bootstrap).state.packs;
    const [first] = await packs();
    expect('sameSetup' in first).toBe(false);
    expect((await app.api(`/api/packs/${first.id}/setup`, { body: { id: randomUUID(), sameSetup: true } })).body).toEqual({ packId: first.id, sameSetup: true });
    expect((await packs())[0].sameSetup).toBe(true);
    await app.api(`/api/packs/${first.id}/setup`, { body: { id: randomUUID(), sameSetup: false } });
    expect((await packs())[0].sameSetup).toBe(false);
    expect((await app.api(`/api/packs/${randomUUID()}/setup`, { body: { id: randomUUID(), sameSetup: true } })).status).toBe(404);
  });
});

describe('the source of an imported run', () => {
  test.each([
    ['lerobot/svla_so101_pickplace#3', { dataset: 'lerobot/svla_so101_pickplace', episode: 3 }],
    ['lerobot/svla_so101_pickplace@main#12', { dataset: 'lerobot/svla_so101_pickplace', episode: 12 }],
    ['REPLAY lerobot__svla_so101_pickplace#9 (recorded episode played back, not a hardware rollout)', null],
    ['lerobot/svla_so101_pickplace', null],
    [null, null],
  ])('%s', (ref, expected) => {
    expect(importSource(ref)).toEqual(expected);
  });
});
