// The training queue as a runner sees it: register, claim under a lease, report events, read the dataset listing.
import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { Principal } from '../auth';
import type { BlobStore } from '../blob/store';
import { schema, type Db } from '../db';
import { Conflict, HttpError, NotFound } from '../errors';
import {
  CANCELLED, FINISHED, GAVE_UP, LEASE_S, MAX_CLAIMS, MAX_LOG_LINES, TRANSITIONS, dataOptions,
  type Backend, type DataOptions, type DatasetListing, type EventRequest, type RegisterRequest, type WireEpisode, type WireJob,
} from '../train/contract';
import { BASE_HUB_PATH, WIRE_FAMILY } from '../train/estimates';
import { describeRun, storedFiles } from './episodes';

const s = schema;

/** A listing's file URLs must outlive the download of every run in it, one after another. */
const LISTING_URL_LIFETIME_MS = 6 * 60 * 60 * 1000;
const lease = sql`now() + make_interval(secs => ${LEASE_S})`;
const NO_JOB = 'There is no training job with this id.';

const refused = (code: string, reason: string) => new HttpError(409, code, reason);

/** A failed job never reaches Run: its model leaves Train's and Run's lists and its "Not run yet" entry goes. */
export async function withdrawModel(tx: Db, modelId: string): Promise<void> {
  await tx.update(s.model).set({ trainOrder: null, runOrder: null }).where(eq(s.model.id, modelId));
  await tx.delete(s.pack).where(and(eq(s.pack.modelId, modelId), eq(s.pack.pending, true)));
}

/**
 * Settles every job whose lease lapsed: back to the queue, or failed when it was being cancelled or has been handed out too often.
 * Nothing runs this on a timer. The queue calls it before a claim and before a read, and running it again changes nothing.
 */
export async function settleLapsed(tx: Db, companyId: string): Promise<void> {
  const j = s.trainJob;
  const ends = sql`(${j.cancelRequestedAt} is not null or ${j.claims} >= ${MAX_CLAIMS})`;
  const settled = await tx
    .update(j)
    .set({
      state: sql`case when ${ends} then 'failed' else 'queued' end::train_job_state`,
      failureReason: sql`case when ${j.cancelRequestedAt} is not null then ${CANCELLED}::text when ${j.claims} >= ${MAX_CLAIMS} then ${GAVE_UP}::text end`,
      finishedAt: sql`case when ${ends} then now() end`,
      claimId: null, leaseExpiresAt: null, lastSeq: 0, step: null, loss: null, etaS: null, datasetBuilt: null,
    })
    .where(and(eq(j.companyId, companyId), isNotNull(j.claimId), lte(j.leaseExpiresAt, sql`now()`)))
    .returning({ modelId: j.modelId, state: j.state });
  for (const job of settled) if (job.state === 'failed') await withdrawModel(tx, job.modelId);
}

export async function registerRunner(db: Db, principal: Principal, input: RegisterRequest): Promise<{ runner_id: string }> {
  const facts = { name: input.name, host: input.host, gpus: input.gpus, backends: input.backends, version: input.version };
  const rows = await db
    .insert(s.runner)
    .values({ id: input.id, companyId: principal.company.id, ...facts })
    .onConflictDoUpdate({ target: s.runner.id, set: { ...facts, lastSeenAt: sql`now()` }, setWhere: eq(s.runner.companyId, principal.company.id) })
    .returning({ id: s.runner.id });
  if (!rows.length) throw new Conflict('This runner id is registered to another account. Remove runner/runner.json under the runner\'s home directory and start it again.');
  return { runner_id: rows[0].id };
}

/** The job as a claim hands it out. Built from the stored job alone, so a replayed claim reads the same job. */
async function wireJob(db: Db, jobId: string): Promise<WireJob> {
  const [job] = await db.select().from(s.trainJob).where(eq(s.trainJob.id, jobId));
  const models = await db.select().from(s.model).where(inArray(s.model.id, [job.modelId, job.baseModelId]));
  const model = models.find((m) => m.id === job.modelId)!;
  const base = models.find((m) => m.id === job.baseModelId)!;
  const [trained] = await db.select({ uri: s.trainJob.checkpointUri }).from(s.trainJob).where(eq(s.trainJob.modelId, base.id));
  const family = base.family ? WIRE_FAMILY[base.family] : 'other';
  // A model a runner trained starts from its own checkpoint; an untouched base from the family's published weights.
  const hubPath = trained?.uri ?? (base.isBase ? BASE_HUB_PATH[family] : undefined);
  const sources = await db
    .select({ pack: s.run.packId, dataset: s.datasetEpisode.datasetId })
    .from(s.trainJobSource)
    .leftJoin(s.run, eq(s.run.id, s.trainJobSource.runId))
    .leftJoin(s.datasetEpisode, eq(s.datasetEpisode.id, s.trainJobSource.episodeId))
    .where(eq(s.trainJobSource.jobId, jobId));
  const distinct = (ids: (string | null)[]) => [...new Set(ids.filter((x): x is string => !!x))].sort();
  return {
    id: job.id,
    model: model.name,
    base: { name: base.name, family, ...(hubPath ? { hub_path: hubPath } : {}) },
    method: job.method,
    steps: job.steps,
    batch_size: job.batchSize!,
    holdout_fraction: job.holdoutFraction,
    data: { pack_ids: distinct(sources.map((x) => x.pack)), demo_dataset_ids: distinct(sources.map((x) => x.dataset)), options: dataOptions.parse(job.options) },
    export: { url: `/api/v1/train-jobs/${job.id}/dataset` },
  };
}

/**
 * Hands the oldest waiting job this runner can run to it, under a lease. Two runners claiming at once never get the same job:
 * the pick locks its row and skips rows another claim has locked. The same claim id again reads what the first request was answered.
 */
export async function claimJob(db: Db, principal: Principal, input: { id: string; runner_id: string }): Promise<{ job: WireJob | null }> {
  return db.transaction(async (tx) => {
    const [runner] = await tx
      .update(s.runner)
      .set({ lastSeenAt: sql`now()` })
      .where(and(eq(s.runner.id, input.runner_id), eq(s.runner.companyId, principal.company.id)))
      .returning();
    if (!runner) throw new NotFound('There is no runner with this id. Register first.');

    const fresh = await tx.insert(s.trainJobClaim).values({ id: input.id, runnerId: runner.id }).onConflictDoNothing().returning({ id: s.trainJobClaim.id });
    if (!fresh.length) {
      const [seen] = await tx.select().from(s.trainJobClaim).where(eq(s.trainJobClaim.id, input.id));
      if (seen.runnerId !== runner.id) throw new Conflict('This claim id was already used by another runner. Make a new id.');
      return { job: seen.jobId ? await wireJob(tx, seen.jobId) : null };
    }

    await settleLapsed(tx, principal.company.id);
    const backends = runner.backends as Backend[];
    if (!backends.length) return { job: null };
    const j = s.trainJob;
    const [next] = await tx
      .select({ id: j.id })
      .from(j)
      .where(and(
        eq(j.companyId, principal.company.id), eq(j.state, 'queued'), isNull(j.claimId), isNull(j.cancelRequestedAt), isNull(j.blockedReason),
        inArray(j.backend, backends), isNotNull(j.batchSize),
        // A checkpoint that is a path on one machine can only be fine-tuned from that machine.
        sql`not exists (select 1 from train_job p where p.model_id = ${j.baseModelId} and p.checkpoint_uri ~ '^(/|[A-Za-z]:)' and p.runner_id is distinct from ${runner.id})`,
      ))
      .orderBy(asc(j.createdAt), asc(j.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return { job: null };

    await tx
      .update(j)
      .set({ runnerId: runner.id, claimId: input.id, leaseExpiresAt: lease, lastSeq: 0, claims: sql`${j.claims} + 1`, startedAt: sql`coalesce(${j.startedAt}, now())` })
      .where(eq(j.id, next.id));
    await tx.update(s.trainJobClaim).set({ jobId: next.id }).where(eq(s.trainJobClaim.id, input.id));
    return { job: await wireJob(tx, next.id) };
  });
}

/** Seconds per training step of one claim, from when the server first heard of its first and of its last step. */
async function measuredPace(tx: Db, jobId: string, claimId: string): Promise<number | null> {
  const { rows } = await tx.execute<{ seconds: number | null; steps: number | null }>(sql`
    with firsts as (
      select (body ->> 'step')::int as step, min(received_at) as at
      from train_job_event
      where job_id = ${jobId} and claim_id = ${claimId} and state = 'training' and body ? 'step'
      group by 1
    )
    select extract(epoch from max(at) - min(at))::float8 as seconds, max(step) - min(step) as steps from firsts where step > 0`);
  const { seconds, steps } = rows[0] ?? {};
  return seconds && steps ? seconds / steps : null;
}

/**
 * Applies one event of the runner that holds the job. Every accepted event renews the lease.
 * A replayed event id is answered as it was the first time and changes nothing.
 */
export async function applyEvent(db: Db, principal: Principal, jobId: string, event: EventRequest): Promise<{ ok: true; cancel: boolean }> {
  return db.transaction(async (tx) => {
    const j = s.trainJob;
    // The row lock orders this event against a claim, a cancel and the settling of a lapsed lease.
    const [job] = await tx.select().from(j).where(and(eq(j.id, jobId), eq(j.companyId, principal.company.id))).for('update');
    if (!job) throw new NotFound(NO_JOB);

    const [seen] = await tx.select().from(s.trainJobEvent).where(eq(s.trainJobEvent.id, event.id));
    if (seen) {
      if (seen.jobId !== jobId) throw new Conflict('This event id was already used for another job. Make a new id.');
      return { ok: true, cancel: seen.cancel };
    }

    if (FINISHED.includes(job.state)) throw refused('not_leased', `The job is ${job.state}. It takes no more events.`);
    const [{ live }] = await tx.select({ live: sql<boolean>`${j.leaseExpiresAt} > now()` }).from(j).where(eq(j.id, jobId));
    if (!job.claimId || !live) throw refused('not_leased', 'The lease on this job lapsed, so it went back to the queue. Stop working on it.');
    if (event.claim && event.claim !== job.claimId) throw refused('not_leased', 'Another claim holds this job now. Stop working on it.');
    if (event.seq !== job.lastSeq + 1) throw refused('out_of_order', `seq ${event.seq} does not follow ${job.lastSeq}.`);
    if (!TRANSITIONS[job.state].includes(event.state)) throw refused('bad_transition', `A job that is ${job.state} cannot become ${event.state}.`);

    const cancel = job.cancelRequestedAt !== null;
    await tx.insert(s.trainJobEvent).values({ id: event.id, jobId, claimId: job.claimId, seq: event.seq, state: event.state, body: event, cancel });

    const finished = FINISHED.includes(event.state);
    await tx
      .update(j)
      .set({
        state: event.state,
        lastSeq: event.seq,
        logTail: [...(job.logTail as string[]), ...(event.log_lines ?? [])].slice(-MAX_LOG_LINES),
        ...(finished ? { claimId: null, leaseExpiresAt: null, finishedAt: sql`now()`, etaS: null } : { leaseExpiresAt: lease }),
        ...(event.dataset ? { datasetBuilt: event.dataset } : {}),
        ...(event.step !== undefined ? { step: event.step } : {}),
        ...(event.loss !== undefined ? { loss: event.loss } : {}),
        ...(event.eta_s !== undefined && !finished ? { etaS: Math.round(event.eta_s) } : {}),
        ...(event.state === 'failed' ? { failureReason: event.reason } : {}),
        ...(event.state === 'done'
          ? {
              checkpointUri: event.checkpoint!.uri, checkpointSizeBytes: event.checkpoint!.size_bytes, checkpointSha256: event.checkpoint!.sha256 ?? null,
              valActionError: event.val_action_error ?? null, secondsPerStep: await measuredPace(tx, jobId, job.claimId),
            }
          : {}),
      })
      .where(eq(j.id, jobId));
    if (event.state === 'failed') await withdrawModel(tx, job.modelId);
    if (job.runnerId) await tx.update(s.runner).set({ lastSeenAt: sql`now()` }).where(eq(s.runner.id, job.runnerId));
    return { ok: true, cancel };
  });
}

async function excludedRuns(db: Db, runIds: string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set();
  const rows = await db.select({ id: s.run.id }).from(s.run).where(and(inArray(s.run.id, runIds), eq(s.run.excluded, true)));
  return new Set(rows.map((r) => r.id));
}

/** The job's runs in the order they train in: by pack, then by run number. */
export async function sourceRuns(db: Db, jobId: string) {
  const rows = await db
    .select({ run: s.run })
    .from(s.trainJobSource)
    .innerJoin(s.run, eq(s.run.id, s.trainJobSource.runId))
    .innerJoin(s.pack, eq(s.pack.id, s.run.packId))
    .where(eq(s.trainJobSource.jobId, jobId))
    .orderBy(asc(s.pack.position), asc(s.run.index));
  return rows.map((r) => r.run);
}

/** A human drove every frame: a teleop demonstration, not a rollout a human stepped into. */
export const isDemo = (drive: readonly { kind: string }[]) => drive.length > 0 && drive.every((d) => d.kind !== 'policy');

/**
 * The training data of a job as the runner builds it: every picked run that has stored files, with its labels as Review left them,
 * a signed GET URL per file, and the frame ranges the job's options leave out.
 */
export async function jobDataset(db: Db, principal: Principal, store: () => BlobStore, jobId: string, now = new Date()): Promise<DatasetListing> {
  const [job] = await db.select().from(s.trainJob).where(and(eq(s.trainJob.id, jobId), eq(s.trainJob.companyId, principal.company.id)));
  if (!job) throw new NotFound(NO_JOB);
  const options: DataOptions = dataOptions.parse(job.options);
  const runs = await sourceRuns(db, jobId);
  const excluded = await excludedRuns(db, runs.map((r) => r.id));
  const expires = new Date(now.getTime() + LISTING_URL_LIFETIME_MS);

  const episodes: WireEpisode[] = [];
  for (const row of runs) {
    const { files } = await storedFiles(db, store, row.id, expires);
    if (!files.length) continue;
    const run = await describeRun(db, row);
    const flagged = run.corrections.filter((c) => c.flagged);
    episodes.push({
      run_id: run.id,
      task: run.task ?? '',
      outcome: run.outcome,
      episode_outcome: run.episode_outcome,
      robot_type: run.robot_type,
      fps: run.fps,
      frames: run.frames,
      drive: run.drive,
      subtask: run.subtask,
      ...(run.fail ? { fail: run.fail } : {}),
      excluded: excluded.has(run.id),
      demo: isDemo(run.drive),
      flags: flagged.length ? ['jump'] : [],
      corrections: run.corrections,
      drop: options.exclude_flagged_corrections ? flagged.map((c) => ({ start: c.start_frame, end: c.end_frame })) : [],
      files,
    });
  }
  const [{ picked }] = await db.select({ picked: sql<number>`count(*)::int` }).from(s.trainJobSource).where(eq(s.trainJobSource.jobId, jobId));
  return { episodes, options, without_files: picked - episodes.length };
}
