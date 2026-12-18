import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { ApiTrainJob, ApiTrainJobDetail, Bootstrap } from '../../lib/contract';
import { hashKey, newKey } from '../../lib/server/auth';
import { CANCELLED, GAVE_UP, MAX_CLAIMS } from '../../lib/server/train/contract';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';
import { ingestEpisode, keyClient, type Ingested, type KeyClient } from '../server/episodes';

// The training queue against `next start`, a real Postgres and the fs file store: the runner's routes with an API key, the page's with the gate cookie.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const CONVERSATION = fileURLToPath(new URL('../../../../packages/runner-py/tests/fixtures/job_api_conversation.json', import.meta.url));
const CHECKPOINT = { uri: '/models/q/pretrained_model', size_bytes: 1234, sha256: 'ab'.repeat(32) };

let database: TestDatabase;
let app: App;
let blobDir: string;
let key = '';
let v1: KeyClient;
let policyRun: Ingested;
let names = 0;

beforeAll(async () => {
  buildApp();
  blobDir = mkdtempSync(path.join(tmpdir(), 'aftershock-blobs-'));
  // A throwaway signing secret that exists only in this process tree.
  Object.assign(process.env, { AFTERSHOCK_BLOB_STORE: 'fs', AFTERSHOCK_BLOB_DIR: blobDir, AFTERSHOCK_BLOB_SECRET: randomBytes(32).toString('hex') });
  database = await createSeededDatabase();
  app = await startApp(database.url);
  key = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body.key;
  v1 = keyClient(() => app.base, () => key);
  policyRun = await ingestEpisode(v1);
});
afterAll(async () => {
  await app.stop();
  await database.drop();
  rmSync(blobDir, { recursive: true, force: true });
});
// Each test starts with an empty queue, so a claim can only find the jobs the test made.
beforeEach(async () => {
  await database.query(`update train_job set state = 'failed', failure_reason = 'left over by an earlier test', claim_id = null, lease_expires_at = null where state not in ('done', 'failed')`);
});

const startJob = (over: Json = {}) =>
  app.api('/api/train/jobs', {
    body: { id: randomUUID(), base: 'SmolVLA', method: 'full', name: `queue model ${++names}`, steps: 20, batch_size: 4, data: { run_ids: [policyRun.runId] }, ...over },
  });
async function queued(over: Json = {}): Promise<ApiTrainJob> {
  const started = await startJob(over);
  expect([started.status, started.body.reason]).toEqual([201, undefined]);
  return started.body.job;
}
async function registered(backends: string[] = ['lerobot']): Promise<string> {
  const id = randomUUID();
  const answer = await v1('/api/v1/runner/register', { body: { id, name: `runner ${id.slice(0, 4)}`, host: 'box', gpus: [], backends, version: '0.1.0' } });
  expect(answer).toEqual({ status: 200, body: { runner_id: id } });
  return id;
}
const claim = (runner: string, id: string = randomUUID()) => v1('/api/v1/runner/claim', { body: { id, runner_id: runner } });
const event = (job: string, body: Json) => v1(`/api/v1/runner/jobs/${job}/events`, { body: { id: randomUUID(), ...body } });
const detail = async (job: string): Promise<ApiTrainJobDetail> => (await app.api(`/api/train/jobs/${job}`)).body;
const lapse = (job: string) => database.query(`update train_job set lease_expires_at = now() - interval '1 second' where id = $1`, [job]);
const state = async (): Promise<Bootstrap['state']> => (await app.api('/api/bootstrap')).body.state;

/** Takes a job from the queue and reports it through to training. */
async function training(job: string, runner: string): Promise<string> {
  const claimId = randomUUID();
  expect((await claim(runner, claimId)).body.job.id).toBe(job);
  expect((await event(job, { seq: 1, state: 'preparing', claim: claimId })).status).toBe(200);
  expect((await event(job, { seq: 2, state: 'training', step: 0, total_steps: 20, claim: claimId })).status).toBe(200);
  return claimId;
}

describe('the conversation the runner and the server share', () => {
  const fixture = JSON.parse(readFileSync(CONVERSATION, 'utf8'));
  const values = new Map<string, string>();
  const fill = (value: Json): Json => {
    if (typeof value === 'string') return value.replace(/\$[a-z0-9_]+/g, (name) => values.get(name) ?? values.set(name, randomUUID()).get(name)!);
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };

  test('every step of job_api_conversation.json is answered as the fixture says, as the test double answers it', async () => {
    const { job: wanted } = fixture;
    const job = await queued({
      name: wanted.model, base: wanted.base, method: wanted.method, steps: wanted.steps, batch_size: wanted.batch_size, holdout_fraction: wanted.holdout_fraction,
      data: { run_ids: [policyRun.runId], options: wanted.options },
    });
    values.set('$job', job.id);

    for (const step of fixture.steps) {
      const answer = await v1(fill(step.path), { body: step.method === 'GET' ? undefined : fill(step.body), ...(step.key ? { key: step.key } : {}) });
      expect([step.name, answer.status]).toEqual([step.name, step.status]);
      if (step.response) expect(answer.body, step.name).toMatchObject(fill(step.response));
      if (step.episodes !== undefined) {
        expect(answer.body.episodes).toHaveLength(step.episodes);
        for (const episode of answer.body.episodes) {
          expect(Object.keys(episode)).toEqual(expect.arrayContaining(fixture.episode_keys));
          expect(episode.files.length).toBeGreaterThan(0);
          for (const f of episode.files) expect(Object.keys(f)).toEqual(expect.arrayContaining(fixture.file_keys));
        }
      }
    }

    const { after } = fixture;
    expect(await database.query(`select seq, state from train_job_event where job_id = $1 order by seq`, [job.id])).toEqual([
      { seq: 1, state: 'preparing' }, { seq: 2, state: 'preparing' }, { seq: 3, state: 'preparing' }, { seq: 4, state: 'training' }, { seq: 5, state: 'training' }, { seq: 6, state: 'done' },
    ]);
    expect(after.applied_events).toBe(6);
    const read = await detail(job.id);
    expect(read.log).toEqual(after.log_tail);
    expect(read.loss).toEqual([{ step: 10, loss: 0.781 }, { step: 20, loss: 0.283 }]);
    expect(read.job).toMatchObject({
      state: 'done', leased: false, requeued: 0, failureReason: null, valActionError: after.val_action_error,
      checkpoint: { uri: after.checkpoint.uri, sizeBytes: after.checkpoint.size_bytes, sha256: after.checkpoint.sha256 },
      progress: { step: 20, totalSteps: 20, loss: 0.283, etaS: null, dataset: { episodes: 9, frames: 2081, heldout_episodes: 1, heldout_frames: 204, excluded_runs: 0 } },
      runner: { id: values.get('$runner'), name: 'contract-runner', host: 'box' },
    });
  });

  test('the finished job left its model in Run with a "Not run yet" entry, and its lineage names the base and the pack it trained on', async () => {
    const page = await state();
    expect(page.run.models[0]).toBe('contract r1');
    expect(page.packs.find((p) => p.model === 'contract r1')).toMatchObject({ day: 'Not run yet', pending: true, runs: [], base: 'SmolVLA', method: 'Full fine-tune' });
    const { jobs } = (await app.api('/api/train/jobs')).body;
    expect(jobs.find((j: ApiTrainJob) => j.model === 'contract r1')).toMatchObject({
      base: 'SmolVLA', backend: 'lerobot', batchSize: 4, holdoutFraction: 0.1,
      options: { trim_before_takeover_s: 0.5, rescue_weight: 2, include_recovery: true, drop_intervention: false, exclude_flagged_corrections: true },
      lineage: { round: 1, demoPacks: [], recoveryPacks: [{ id: policyRun.packId, model: 'queue test model', planner: null, day: '2026-11-12', runs: 1 }] },
    });
  });

  test('a job that starts from that model is round 2 and is told to load its checkpoint', async () => {
    const next = await queued({ base: 'contract r1' });
    expect(next.lineage.round).toBe(2);
    // The checkpoint is a path on the machine that trained it, so only that runner may take the fine-tune.
    expect((await claim(await registered())).body.job).toBeNull();
    const taken = await claim(values.get('$runner')!);
    expect(taken.body.job).toMatchObject({ id: next.id, base: { name: 'contract r1', family: 'smolvla', hub_path: fixture.after.checkpoint.uri } });
  });
});

describe('claim', () => {
  test('a claimed job names the base weights, the data options with their defaults and where its dataset is', async () => {
    const job = await queued();
    expect((await claim(await registered())).body).toEqual({
      job: {
        id: job.id, model: job.model, base: { name: 'SmolVLA', family: 'smolvla', hub_path: 'lerobot/smolvla_base' }, method: 'full', steps: 20, batch_size: 4, holdout_fraction: 0.1,
        data: {
          pack_ids: [policyRun.packId], demo_dataset_ids: [],
          options: { trim_before_takeover_s: 0, rescue_weight: 1, include_recovery: true, drop_intervention: false, exclude_flagged_corrections: true },
        },
        export: { url: `/api/v1/train-jobs/${job.id}/dataset` },
      },
    });
  });

  test('two runners claiming at the same moment get different jobs, oldest first, and a third finds nothing', async () => {
    const [first, second] = [await queued(), await queued()];
    const [a, b] = [await registered(), await registered()];
    const answers = await Promise.all([claim(a), claim(b)]);
    expect(answers.map((x) => x.status)).toEqual([200, 200]);
    expect(answers.map((x) => x.body.job.id).sort()).toEqual([first.id, second.id].sort());
    expect((await claim(a)).body).toEqual({ job: null });
  });

  test('ten claims at the same moment for one job: one gets it, nine get null', async () => {
    const job = await queued();
    const runners = await Promise.all(Array.from({ length: 10 }, () => registered()));
    const answers = await Promise.all(runners.map((r) => claim(r)));
    expect(answers.map((x) => x.body.job?.id ?? null).filter(Boolean)).toEqual([job.id]);
    expect(await database.query(`select claims from train_job where id = $1`, [job.id])).toEqual([{ claims: 1 }]);
  });

  test('the same claim id sent twice at the same moment is one claim', async () => {
    const job = await queued();
    const runner = await registered();
    const id = randomUUID();
    const answers = await Promise.all([claim(runner, id), claim(runner, id)]);
    expect(answers.map((x) => x.body.job.id)).toEqual([job.id, job.id]);
    expect(await database.query(`select claims, claim_id from train_job where id = $1`, [job.id])).toEqual([{ claims: 1, claim_id: id }]);
  });

  test('a runner is only handed jobs of a backend it has', async () => {
    const job = await queued();
    expect((await claim(await registered(['openpi']))).body).toEqual({ job: null });
    expect((await claim(await registered([]))).body).toEqual({ job: null });
    expect((await claim(await registered(['openpi', 'lerobot']))).body.job.id).toBe(job.id);
  });

  test('a claim id another runner used is refused', async () => {
    await queued();
    const id = randomUUID();
    expect((await claim(await registered(), id)).status).toBe(200);
    expect((await claim(await registered(), id)).status).toBe(409);
  });
});

describe('events', () => {
  test('a job cannot skip a state: training before preparing and done before training are refused', async () => {
    const job = await queued();
    await claim(await registered());
    expect(await event(job.id, { seq: 1, state: 'training', step: 0 })).toMatchObject({ status: 409, body: { error: 'bad_transition', reason: 'A job that is queued cannot become training.' } });
    expect(await event(job.id, { seq: 1, state: 'done', checkpoint: CHECKPOINT })).toMatchObject({ status: 409, body: { error: 'bad_transition' } });
    expect((await event(job.id, { seq: 1, state: 'preparing' })).status).toBe(200);
    expect(await event(job.id, { seq: 2, state: 'done', checkpoint: CHECKPOINT })).toMatchObject({ status: 409, body: { error: 'bad_transition' } });
    expect(await database.query(`select last_seq, state from train_job where id = $1`, [job.id])).toEqual([{ last_seq: 1, state: 'preparing' }]);
  });

  test('an event for a job nobody claimed is refused', async () => {
    const job = await queued();
    expect(await event(job.id, { seq: 1, state: 'preparing' })).toMatchObject({ status: 409, body: { error: 'not_leased' } });
  });

  test('a memory-guard refusal is one failed event at seq 1, and the failed job takes its model out of Train and Run', async () => {
    const job = await queued();
    await claim(await registered());
    const reason = 'A full fine-tune of pi0.5 needs over 70 GB of free GPU memory. This machine has 23 GB free. Use LoRA, or a larger GPU.';
    expect((await event(job.id, { seq: 1, state: 'failed', reason })).body).toEqual({ ok: true, cancel: false });
    expect((await detail(job.id)).job).toMatchObject({ state: 'failed', failureReason: reason, cancelled: false, leased: false, checkpoint: null });
    const page = await state();
    expect(page.run.models).not.toContain(job.model);
    expect(page.train.models.map((m) => m.name)).not.toContain(job.model);
    expect(page.packs.map((p) => p.model)).not.toContain(job.model);
  });

  test('the server keeps the last 50 log lines across events and cuts a line at 2000 characters', async () => {
    const job = await queued();
    await claim(await registered());
    const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => `line ${from + i}`);
    await event(job.id, { seq: 1, state: 'preparing', log_lines: lines(0, 40) });
    await event(job.id, { seq: 2, state: 'preparing', log_lines: [...lines(40, 29), 'x'.repeat(5000)] });
    const { log } = await detail(job.id);
    expect(log).toHaveLength(50);
    expect(log.slice(0, 2)).toEqual(['line 20', 'line 21']);
    expect(log[49]).toBe('x'.repeat(2000));
  });

  test('a keep-alive that repeats the last step does not bend the loss curve, and the pace is read from when each step was first heard of', async () => {
    const job = await queued();
    await training(job.id, await registered());
    await event(job.id, { seq: 3, state: 'training', step: 5, total_steps: 20, loss: 0.9, eta_s: 15 });
    await event(job.id, { seq: 4, state: 'training', step: 5, total_steps: 20, loss: 0.9, eta_s: 15 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await event(job.id, { seq: 5, state: 'training', step: 20, total_steps: 20, loss: 0.3 });
    await event(job.id, { seq: 6, state: 'training', step: 20, total_steps: 20, loss: 0.3 });
    expect((await detail(job.id)).job.progress).toMatchObject({ step: 20, loss: 0.3, etaS: 15 });
    await event(job.id, { seq: 7, state: 'done', step: 20, total_steps: 20, loss: 0.3, checkpoint: CHECKPOINT });
    const read = await detail(job.id);
    expect(read.loss).toEqual([{ step: 5, loss: 0.9 }, { step: 20, loss: 0.3 }]);
    expect(read.events.map((e) => [e.seq, e.state, e.step])).toEqual([
      [1, 'preparing', null], [2, 'training', 0], [3, 'training', 5], [4, 'training', 5], [5, 'training', 20], [6, 'training', 20], [7, 'done', 20],
    ]);
    // 15 steps in a little over 1.5 s.
    expect(read.job.secondsPerStep).toBeGreaterThan(0.1);
    expect(read.job.secondsPerStep).toBeLessThan(0.2);
  });
});

describe('lease', () => {
  test('a lapsed lease puts the job back in the queue, refuses the old runner, and the next claim starts seq at 1 again', async () => {
    const job = await queued();
    const [old, next] = [await registered(), await registered()];
    const oldClaim = await training(job.id, old);
    await event(job.id, { seq: 3, state: 'training', step: 5, loss: 0.9, claim: oldClaim });
    await lapse(job.id);

    expect(await event(job.id, { seq: 4, state: 'training', step: 6, claim: oldClaim })).toMatchObject({ status: 409, body: { error: 'not_leased' } });
    expect((await detail(job.id)).job).toMatchObject({ state: 'queued', leased: false, requeued: 1, runner: { id: old }, progress: { step: null, loss: null, etaS: null, dataset: null } });

    const newClaim = randomUUID();
    expect((await claim(next, newClaim)).body.job.id).toBe(job.id);
    expect((await detail(job.id)).job).toMatchObject({ state: 'queued', leased: true, requeued: 1, runner: { id: next } });
    expect(await event(job.id, { seq: 1, state: 'preparing', claim: oldClaim })).toMatchObject({ status: 409, body: { error: 'not_leased' } });
    expect((await event(job.id, { seq: 1, state: 'preparing', claim: newClaim })).status).toBe(200);
    expect(await database.query(`select claim_id, seq from train_job_event where job_id = $1 order by received_at, seq`, [job.id])).toEqual([
      { claim_id: oldClaim, seq: 1 }, { claim_id: oldClaim, seq: 2 }, { claim_id: oldClaim, seq: 3 }, { claim_id: newClaim, seq: 1 },
    ]);
  });

  test('the old runner asking again with its claim id still reads its job, and its events stay refused', async () => {
    const job = await queued();
    const [old, next] = [await registered(), await registered()];
    const oldClaim = randomUUID();
    await claim(old, oldClaim);
    await lapse(job.id);
    expect((await claim(next)).body.job.id).toBe(job.id);
    expect((await claim(old, oldClaim)).body.job.id).toBe(job.id);
    expect((await event(job.id, { seq: 1, state: 'preparing', claim: oldClaim })).status).toBe(409);
  });

  test('every event renews the lease for 120 s', async () => {
    const job = await queued();
    await claim(await registered());
    await database.query(`update train_job set lease_expires_at = now() + interval '5 seconds' where id = $1`, [job.id]);
    await event(job.id, { seq: 1, state: 'preparing' });
    const [{ left }] = await database.query<{ left: number }>(`select extract(epoch from lease_expires_at - now())::float8 as left from train_job where id = $1`, [job.id]);
    expect(left).toBeGreaterThan(115);
    expect(left).toBeLessThanOrEqual(120);
  });

  test(`a job whose runners went silent ${MAX_CLAIMS} times is failed with a reason and is not handed out again`, async () => {
    const job = await queued();
    const runner = await registered();
    for (let i = 0; i < MAX_CLAIMS; i++) {
      expect((await claim(runner)).body.job.id).toBe(job.id);
      await lapse(job.id);
    }
    expect((await claim(runner)).body).toEqual({ job: null });
    expect((await detail(job.id)).job).toMatchObject({ state: 'failed', failureReason: GAVE_UP, requeued: MAX_CLAIMS - 1 });
  });
});

describe('cancel and requeue', () => {
  const cancel = (job: string, id: string = randomUUID()) => app.api(`/api/train/jobs/${job}/cancel`, { body: { id } });
  const requeue = (job: string, id: string = randomUUID()) => app.api(`/api/train/jobs/${job}/requeue`, { body: { id } });

  test('cancel reaches the runner as cancel: true on its next event, and its failed event ends the job as cancelled', async () => {
    const job = await queued();
    const claimId = await training(job.id, await registered());
    expect((await cancel(job.id)).body).toMatchObject({ applied: true, job: { state: 'training', cancelRequested: true, cancelled: false } });
    expect((await event(job.id, { seq: 3, state: 'training', step: 1, claim: claimId })).body).toEqual({ ok: true, cancel: true });
    expect((await event(job.id, { seq: 4, state: 'failed', reason: CANCELLED, claim: claimId })).body).toEqual({ ok: true, cancel: true });
    expect((await detail(job.id)).job).toMatchObject({ state: 'failed', cancelled: true, cancelRequested: false, failureReason: 'The job was cancelled from AfterShock.' });
    expect((await state()).run.models).not.toContain(job.model);
  });

  test('a job no runner holds is cancelled at once, and the same request again changes nothing', async () => {
    const job = await queued();
    const id = randomUUID();
    expect((await cancel(job.id, id)).body).toMatchObject({ applied: true, job: { state: 'failed', cancelled: true, failureReason: CANCELLED } });
    expect((await cancel(job.id, id)).body).toMatchObject({ applied: false, job: { state: 'failed' } });
    expect((await claim(await registered())).body).toEqual({ job: null });
  });

  test('a cancelled job whose runner never answers fails when its lease lapses, and is not queued again', async () => {
    const job = await queued();
    const runner = await registered();
    await training(job.id, runner);
    await cancel(job.id);
    await lapse(job.id);
    expect((await claim(runner)).body).toEqual({ job: null });
    expect((await detail(job.id)).job).toMatchObject({ state: 'failed', cancelled: true });
  });

  test('a done job cannot be cancelled or queued again', async () => {
    const job = await queued();
    await training(job.id, await registered());
    await event(job.id, { seq: 3, state: 'done', checkpoint: CHECKPOINT });
    expect((await cancel(job.id)).status).toBe(409);
    expect(await requeue(job.id)).toMatchObject({ status: 409, body: { reason: 'Only a failed job can be queued again. This one is done.' } });
  });

  test('a failed job queued again is handed out with its model back in Train and Run, and finishes', async () => {
    const job = await queued();
    const runner = await registered();
    await claim(runner);
    await event(job.id, { seq: 1, state: 'failed', reason: 'lerobot-train stopped with exit code 1. RuntimeError: out of memory' });
    expect((await requeue(job.id)).body).toMatchObject({ applied: true, job: { state: 'queued', failureReason: null, requeued: 0, blockedReason: null } });
    const page = await state();
    expect(page.run.models[0]).toBe(job.model);
    expect(page.packs.find((p) => p.model === job.model)).toMatchObject({ pending: true });
    await training(job.id, runner);
    expect((await event(job.id, { seq: 3, state: 'done', checkpoint: CHECKPOINT })).status).toBe(200);
    expect((await detail(job.id)).job).toMatchObject({ state: 'done', checkpoint: { uri: CHECKPOINT.uri } });
  });

  test('the name of a failed job stays taken, and the next job without a name gets the next free one', async () => {
    const first = await queued({ name: undefined });
    const version = Number(/^SmolVLA v(\d+)$/.exec(first.model)![1]);
    await cancel(first.id);
    expect((await queued({ name: undefined })).model).toBe(`SmolVLA v${version + 1}`);
    expect(await startJob({ name: first.model })).toMatchObject({ status: 409, body: { reason: `a model named "${first.model}" already exists` } });
  });
});

describe('the dataset listing', () => {
  const listing = async (job: string) => (await v1(`/api/v1/train-jobs/${job}/dataset`)).body;
  let demo: Ingested;
  let rescued: Ingested;

  beforeAll(async () => {
    demo = await ingestEpisode(v1, { model: 'listing model', frames: 120, drivers: [['human', 0, 120]] });
    rescued = await ingestEpisode(v1, {
      model: 'listing model', frames: 200, drivers: [['policy', 0, 50], ['human', 50, 40], ['policy', 90, 60], ['human', 150, 50]],
      manifest: { corrections: [{ start_frame: 150, end_frame: 200, jump_deg: 23.5, flagged: true }, { start_frame: 50, end_frame: 90, jump_deg: 1.25, flagged: false }] },
    });
  });

  test('a run is listed with its four-value outcome, who drove, its subtasks, its measured corrections and signed files that need no key', async () => {
    const job = await queued({ data: { run_ids: [demo.runId, rescued.runId] } });
    const { episodes, options, without_files } = await listing(job.id);
    expect(without_files).toBe(0);
    expect(options).toEqual({ trim_before_takeover_s: 0, rescue_weight: 1, include_recovery: true, drop_intervention: false, exclude_flagged_corrections: true });
    expect(episodes.map((e: Json) => e.run_id)).toEqual([demo.runId, rescued.runId]);
    expect(episodes[0]).toMatchObject({
      task: 'Pick up the tube by the cap and lift it', outcome: 'completed_with_help', episode_outcome: 'success', robot_type: null, fps: 30, frames: 120,
      drive: [{ kind: 'recovery', start: 0, end: 26 }, { kind: 'correction', start: 26, end: 120 }], excluded: false, demo: true, flags: [], corrections: [], drop: [],
    });
    expect(episodes[1]).toMatchObject({
      outcome: 'completed_with_help', frames: 200, demo: false, flags: ['jump'],
      drive: [{ kind: 'policy', start: 0, end: 50 }, { kind: 'recovery', start: 50, end: 84 }, { kind: 'correction', start: 84, end: 90 }, { kind: 'policy', start: 90, end: 150 }, { kind: 'correction', start: 150, end: 200 }],
      corrections: [{ start_frame: 50, end_frame: 90, jump_deg: 1.25, flagged: false }, { start_frame: 150, end_frame: 200, jump_deg: 23.5, flagged: true }],
      drop: [{ start: 150, end: 200 }],
    });
    expect(episodes[1].subtask.map((x: Json) => x.label)).toEqual(['reach', 'grasp', 'lift', 'hold']);
    expect(episodes[1].files.map((f: Json) => f.name)).toEqual(['frames.parquet', 'videos/top.mp4', 'videos/wrist.mp4']);
    for (const [i, f] of episodes[1].files.entries()) {
      const got = await fetch(f.url);
      expect(got.status).toBe(200);
      const bytes = Buffer.from(await got.arrayBuffer());
      expect([f.size, f.sha256]).toEqual([rescued.files[i].size, rescued.files[i].sha256]);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256);
    }
  });

  test('a job that keeps flagged corrections lists them and drops nothing', async () => {
    const job = await queued({ data: { run_ids: [rescued.runId], options: { exclude_flagged_corrections: false, trim_before_takeover_s: 1.5, rescue_weight: 3, include_recovery: false } } });
    const { episodes, options } = await listing(job.id);
    expect(options).toEqual({ trim_before_takeover_s: 1.5, rescue_weight: 3, include_recovery: false, drop_intervention: false, exclude_flagged_corrections: false });
    expect(episodes[0]).toMatchObject({ flags: ['jump'], drop: [] });
    expect((await claim(await registered())).body.job.data.options).toEqual(options);
  });

  test('the measured corrections of a run are part of the run as export reads it', async () => {
    expect((await v1(`/api/v1/runs/${rescued.runId}`)).body.run.corrections).toEqual([
      { start_frame: 50, end_frame: 90, jump_deg: 1.25, flagged: false }, { start_frame: 150, end_frame: 200, jump_deg: 23.5, flagged: true },
    ]);
    expect((await v1(`/api/v1/runs/${policyRun.runId}`)).body.run.corrections).toEqual([]);
  });

  test('a correction that runs past the end of the episode refuses the episode', async () => {
    await expect(ingestEpisode(v1, { frames: 100, manifest: { corrections: [{ start_frame: 90, end_frame: 101, jump_deg: 2, flagged: false }] } })).rejects.toThrow(
      'A correction covers frames 90 to 101, but the episode has 100 frames.',
    );
  });

  test('a run marked excluded in Review is listed as excluded', async () => {
    const job = await queued({ data: { run_ids: [demo.runId, rescued.runId] } });
    expect((await listing(job.id)).episodes.map((e: Json) => e.excluded)).toEqual([false, false]);
    await database.query(`update run set excluded = true where id = $1`, [rescued.runId]);
    try {
      expect((await listing(job.id)).episodes.map((e: Json) => [e.run_id, e.excluded])).toEqual([[demo.runId, false], [rescued.runId, true]]);
    } finally {
      await database.query(`update run set excluded = false where id = $1`, [rescued.runId]);
    }
  });

  test('the first run of a trained model lands in its Not run yet entry, which is then a model run of that day', async () => {
    const job = await queued({ data: { run_ids: [demo.runId] } });
    const pending = (await state()).packs.find((p) => p.model === job.model)!;
    expect(pending).toMatchObject({ pending: true, day: 'Not run yet', runs: [] });
    const first = await ingestEpisode(v1, { model: job.model, frames: 90 });
    const second = await ingestEpisode(v1, { model: job.model, frames: 90 });
    expect([first.packId, second.packId]).toEqual([pending.id, pending.id]);
    const packs = (await state()).packs.filter((p) => p.model === job.model);
    expect(packs).toHaveLength(1);
    expect(packs[0].pending).toBeUndefined();
    expect(packs[0].runs.map((r) => r.e)).toEqual([0, 1]);
  });

  test('the estimate counts the frames the options leave, the way the runner builds the dataset', async () => {
    const estimate = async (options: Json) => (await app.api('/api/train/estimate', { body: { base: 'SmolVLA', method: 'full', data: { run_ids: [demo.runId, rescued.runId], options } } })).body.estimates;
    expect(await estimate({})).toMatchObject({ episodes: 2, frames: 320, after_options: { episodes: 2, frames: 270, excluded_runs: 0 } });
    // The flagged correction (frames 150 to 200) stays when the job keeps flagged corrections.
    expect((await estimate({ exclude_flagged_corrections: false })).after_options).toEqual({ episodes: 2, frames: 320, excluded_runs: 0 });
    // One second is 30 frames before each of the two takeovers; recovery is frames 50 to 84. The demo keeps all 120 frames.
    expect((await estimate({ trim_before_takeover_s: 1 })).after_options.frames).toBe(120 + 200 - 50 - 60);
    expect((await estimate({ trim_before_takeover_s: 1, include_recovery: false })).after_options.frames).toBe(120 + 200 - 50 - 60 - 34);
    await database.query(`update run set excluded = true where id = $1`, [rescued.runId]);
    try {
      expect((await estimate({})).after_options).toEqual({ episodes: 1, frames: 120, excluded_runs: 1 });
    } finally {
      await database.query(`update run set excluded = false where id = $1`, [rescued.runId]);
    }
  });

  test('picking a whole model run takes every run of it, and a seeded run without files is counted, not listed', async () => {
    const page = await state();
    const seeded = page.packs[0].runs[0].id;
    const job = await queued({ data: { pack_ids: [demo.packId], run_ids: [seeded] } });
    const read = await listing(job.id);
    expect(read.episodes.map((e: Json) => e.run_id)).toEqual([demo.runId, rescued.runId]);
    expect(read.without_files).toBe(1);
    expect(job).toMatchObject({
      recipe: 'Teleop + DAgger', data: '1 teleop + 1 rescues + 1 autonomous', estimates: { episodes: 2, frames: 320, without_files: 1 },
      lineage: {
        demoPacks: [{ id: demo.packId, name: 'listing model', episodes: 1 }],
        recoveryPacks: [{ id: page.packs[0].id, model: page.packs[0].model, runs: 1 }, { id: demo.packId, model: 'listing model', runs: 1 }],
      },
    });
  });
});

describe('starting a job from the page', () => {
  test('a run or a model run that does not exist is 404, and an empty pick is refused', async () => {
    expect((await startJob({ data: { run_ids: [randomUUID()] } })).status).toBe(404);
    expect((await startJob({ data: { pack_ids: [randomUUID()] } })).status).toBe(404);
    expect(await startJob({ data: { run_ids: [] } })).toMatchObject({ status: 422, body: { reason: 'Pick at least one run.' } });
    expect((await startJob({ steps: 0 })).status).toBe(400);
    expect((await startJob({ data: { run_ids: [policyRun.runId], options: { rescue_weight: 0 } } })).status).toBe(400);
  });

  test('a job on the seed ticks has no files to train on: it waits with the reason and no runner is handed it', async () => {
    const started = await app.api('/api/train/jobs', { body: { id: randomUUID(), base: 'pi0.5', method: 'lora' } });
    expect(started.status).toBe(201);
    expect(started.body.job).toMatchObject({
      state: 'queued', backend: 'openpi', batchSize: 8, steps: 10000,
      blockedReason: 'None of the picked runs has stored files, so there is nothing to train on. Only runs that came from the logger or an import have files.',
      estimates: { episodes: 0, frames: 0, without_files: 29 },
    });
    expect((await claim(await registered(['openpi', 'lerobot']))).body).toEqual({ job: null });
  });

  test('a job that starts from a seeded model nobody trained here waits with the reason', async () => {
    const job = await queued({ base: 'pi0.5 LoRA v2', method: 'lora' });
    expect(job.blockedReason).toBe('The model "pi0.5 LoRA v2" has no checkpoint to start from, so no runner can take this job. Start from a base model, or from a model a runner trained.');
    expect((await claim(await registered(['openpi', 'lerobot']))).body).toEqual({ job: null });
  });
});

describe('estimates', () => {
  const estimate = async (body: Json) => (await app.api('/api/train/estimate', { body })).body;

  test('GPU memory comes from the published tables, with the source in the sentence', async () => {
    const data = { run_ids: [policyRun.runId] };
    expect((await estimate({ base: 'SmolVLA', method: 'full', data })).estimates.gpu_memory_gb).toEqual({ min: 10, max: 16, reason: 'SmolVLA needs about 10 to 16 GB of GPU memory. Source: the LeRobot hardware guide.' });
    expect((await estimate({ base: 'pi0.5', method: 'lora', data })).estimates.gpu_memory_gb).toEqual({ min: 24, max: 40, reason: 'pi0.5 with LoRA needs about 24 to 40 GB of GPU memory. Source: the openpi README memory table.' });
    expect((await estimate({ base: 'pi0.5', method: 'full', data })).estimates.gpu_memory_gb).toEqual({ min: 70, max: null, reason: 'A full fine-tune of pi0.5 needs over 70 GB of GPU memory. Source: the openpi README memory table.' });
    expect((await estimate({ base: 'Dream-1', method: 'full', data })).estimates.gpu_memory_gb).toEqual({ min: null, max: null, reason: 'Nobody has published a GPU memory figure for this model family.' });
  });

  test('a backend that cannot train the pick says why, in the words the runner would fail the job with', async () => {
    const data = { run_ids: [policyRun.runId] };
    expect(await estimate({ base: 'SmolVLA', method: 'full', data })).toMatchObject({ backend: 'lerobot', steps: 10000, batchSize: 8, blockedReason: null, estimates: { unsupported: null, episodes: 1, frames: 300 } });
    expect((await estimate({ base: 'SmolVLA', method: 'lora', data })).estimates.unsupported).toBe('This runner trains SmolVLA in full only. LoRA through lerobot-train is not wired up.');
    expect((await estimate({ base: 'pi0.5', method: 'lora', data, backend: 'lerobot' })).estimates.unsupported).toBe('pi0.5 trains with openpi, not with lerobot-train.');
    expect((await estimate({ base: 'SmolVLA', method: 'full', data, backend: 'openpi' })).estimates.unsupported).toBe('openpi trains pi0.5 only.');
    expect(await estimate({ base: 'pi0.5', method: 'lora', data })).toMatchObject({ backend: 'openpi', estimates: { unsupported: null } });
    // A family no runner has a trainer for is named as that, on either method, not as SmolVLA.
    const NO_TRAINER = 'No runner trains this model family. A runner trains SmolVLA with lerobot-train and pi0.5 with openpi.';
    expect((await estimate({ base: 'Dream-1', method: 'lora', data })).estimates.unsupported).toBe(NO_TRAINER);
    expect((await estimate({ base: 'Dream-1', method: 'full', data })).estimates.unsupported).toBe(NO_TRAINER);
  });

  test('wall clock is null with a reason until a job like it has finished, then it is that job\'s measured pace times the steps', async () => {
    const like = { base: 'SmolVLA', method: 'full', batch_size: 3, steps: 250, data: { run_ids: [policyRun.runId] } };
    const before = (await estimate(like)).estimates;
    const reason = 'No finished job with this backend, base family, method and batch size 3 has reported its pace yet, so there is no measured time to go by.';
    expect(before.wall_clock_s).toEqual({ value: null, reason });
    expect(before.seconds_per_step).toEqual({ value: null, reason });

    const job = await queued({ batch_size: 3, name: 'paced model' });
    const runner = await registered();
    await training(job.id, runner);
    await event(job.id, { seq: 3, state: 'done', checkpoint: CHECKPOINT });
    expect((await estimate(like)).estimates.wall_clock_s.value).toBeNull();
    await database.query(`update train_job set seconds_per_step = 6.1 where id = $1`, [job.id]);
    const [{ name }] = await database.query<{ name: string }>(`select name from runner where id = $1`, [runner]);

    const after = (await estimate(like)).estimates;
    expect(after.seconds_per_step).toEqual({ value: 6.1, reason: `Measured on "${name}" (no GPU), in the job that made "paced model".` });
    expect(after.wall_clock_s).toEqual({
      value: 1525,
      reason: `250 steps at 6.1 s per step, the pace measured on "${name}" (no GPU), in the job that made "paced model". Building the data and the validation at the end come on top.`,
    });
    expect((await estimate({ ...like, batch_size: 5 })).estimates.wall_clock_s.value).toBeNull();
    expect((await estimate({ ...like, method: 'lora' })).estimates.wall_clock_s.value).toBeNull();
    expect((await queued({ batch_size: 3, steps: 100 })).estimates?.wall_clock_s.value).toBe(610);
  });
});

describe('who may', () => {
  let otherKey = '';
  let otherRunner = '';

  beforeAll(async () => {
    otherKey = newKey();
    const [{ id: company }] = await database.query<{ id: string }>(`insert into company (slug, name) values ('other-lab', 'Other Lab') returning id`);
    await database.query(`insert into station (company_id, name) values ($1, 'other-01')`, [company]);
    await database.query(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, $3)`, [company, hashKey(otherKey), otherKey.slice(-4)]);
    otherRunner = randomUUID();
    const answer = await v1('/api/v1/runner/register', { key: otherKey, body: { id: otherRunner, name: 'theirs', host: 'elsewhere', gpus: [], backends: ['lerobot'], version: '0.1.0' } });
    expect(answer.status).toBe(200);
  });

  test('every runner route answers 401 without a key, with a malformed key and with an unknown key', async () => {
    const id = randomUUID();
    const routes: [string, unknown?][] = [['/api/v1/runner/register', {}], ['/api/v1/runner/claim', {}], [`/api/v1/runner/jobs/${id}/events`, {}], [`/api/v1/train-jobs/${id}/dataset`]];
    for (const [route, body] of routes) {
      for (const bad of [null, 'nope', `aftr_${'x'.repeat(32)}`]) {
        const answer = await v1(route, { body, key: bad });
        expect([route, answer.status, answer.body.error]).toEqual([route, 401, 'unauthorized']);
      }
    }
  });

  test('another workspace cannot claim, read, or report on this workspace\'s job: it is 404 or simply not there', async () => {
    const job = await queued();
    expect((await v1('/api/v1/runner/claim', { key: otherKey, body: { id: randomUUID(), runner_id: otherRunner } })).body).toEqual({ job: null });
    expect((await v1(`/api/v1/train-jobs/${job.id}/dataset`, { key: otherKey })).status).toBe(404);
    expect((await v1(`/api/v1/runner/jobs/${job.id}/events`, { key: otherKey, body: { id: randomUUID(), seq: 1, state: 'preparing' } })).status).toBe(404);

    const mine = await registered();
    expect((await v1('/api/v1/runner/claim', { key: otherKey, body: { id: randomUUID(), runner_id: mine } })).status).toBe(404);
    expect((await v1('/api/v1/runner/register', { key: otherKey, body: { id: mine, name: 'taken over', host: 'elsewhere', gpus: [], backends: ['lerobot'], version: '9' } })).status).toBe(409);
    expect(await database.query(`select name from runner where id = $1`, [mine])).toEqual([{ name: `runner ${mine.slice(0, 4)}` }]);

    await claim(mine);
    expect((await v1(`/api/v1/runner/jobs/${job.id}/events`, { key: otherKey, body: { id: randomUUID(), seq: 1, state: 'failed', reason: 'not yours' } })).status).toBe(404);
    expect((await detail(job.id)).job.state).toBe('queued');
  });

  test('the page routes are behind the gate', async () => {
    for (const route of ['/api/train/jobs', '/api/train/runners', `/api/train/jobs/${randomUUID()}`]) expect((await app.anonymous(route)).status).toBe(401);
  });

  test('the page lists the runners that registered, newest contact first', async () => {
    const runner = await registered(['lerobot', 'openpi']);
    const { runners } = (await app.api('/api/train/runners')).body;
    expect(runners[0]).toMatchObject({ id: runner, host: 'box', gpus: [], backends: ['lerobot', 'openpi'], version: '0.1.0' });
    expect(runners.map((r: Json) => r.id)).not.toContain(otherRunner);
  });
  test('the page state is read whole while jobs are started and fail beside it', async () => {
    const runner = await registered();
    let writing = true;
    const answers: number[] = [];
    const reader = (async () => {
      while (writing) answers.push((await app.api('/api/bootstrap')).status);
    })();
    for (let i = 0; i < 25; i++) {
      const job = await queued();
      const claimId = randomUUID();
      await claim(runner, claimId);
      await event(job.id, { seq: 1, state: 'failed', reason: 'stopped', claim: claimId });
    }
    writing = false;
    await reader;
    expect(answers.length).toBeGreaterThan(25);
    expect(answers.filter((status) => status !== 200)).toEqual([]);
  });

});
