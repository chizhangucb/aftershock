import { and, asc, desc, eq, exists, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { FPS, mixText, picked, pickedSel, promptLine, promptText, recipeCounts, recipeName, trainName, type DataKind } from '../../domain';
import type { ApiRunner, ApiTrainJob, ApiTrainJobDetail, PersistedState, TrainJobState } from '../../contract';
import { schema, type Db } from '../db';
import { Conflict, NotFound, Unprocessable } from '../errors';
import { CANCELLED, FINISHED, dataOptions, type Backend, type BuiltDataset, type DataOptions, type Estimates, type TrainJobInput } from '../train/contract';
import { keptFrames } from '../train/kept-frames';
import { DEFAULT_BACKEND, DEFAULT_BATCH_SIZE, DEFAULT_STEPS, WIRE_FAMILY, estimate, type MeasuredPace } from '../train/estimates';
import { isDemo, settleLapsed, withdrawModel } from './queue';
import { claimMutation } from './station';
import { atOneMoment, loadState, type Scope } from './state';

const s = schema;

export interface SourceFlags {
  applied: boolean;
  kind: DataKind;
  source: string;
  /** Every episode or rescued run of the source with its picked flag. */
  runs: { e: number; tr: boolean }[];
}

/** A run counts as recovery data only when a human drove part of it. */
const rescued = (tx: Db) =>
  exists(tx.select({ one: sql`1` }).from(s.driveSegment).where(and(eq(s.driveSegment.runId, s.run.id), ne(s.driveSegment.kind, 'policy'))));

/** Ticks or clears one source pack, or one episode or run of it, as training data. */
export async function setTrainSelection(
  db: Db, scope: Scope, id: string, input: { kind: DataKind; source: string; run?: number; on: boolean },
): Promise<SourceFlags> {
  const { kind, source, run, on } = input;
  return db.transaction(async (tx) => {
    const applied = await claimMutation(tx, scope, id, `train/select/${kind}`);
    if (kind === 'teleop') {
      const [owner] = await tx.select({ id: s.dataset.id }).from(s.dataset).where(and(eq(s.dataset.id, source), eq(s.dataset.stationId, scope.stationId)));
      if (!owner) throw new NotFound('no such demo pack');
      const scopeOf = and(eq(s.datasetEpisode.datasetId, source), run === undefined ? undefined : eq(s.datasetEpisode.index, run));
      if (applied) await tx.update(s.datasetEpisode).set({ trainSelected: on }).where(scopeOf);
      const rows = await tx.select().from(s.datasetEpisode).where(eq(s.datasetEpisode.datasetId, source)).orderBy(asc(s.datasetEpisode.index));
      return { applied, kind, source, runs: rows.map((r) => ({ e: r.index, tr: r.trainSelected })) };
    }
    const [owner] = await tx.select({ id: s.pack.id }).from(s.pack).where(and(eq(s.pack.id, source), eq(s.pack.stationId, scope.stationId)));
    if (!owner) throw new NotFound('no such model run');
    // A run excluded in Review cannot be ticked: ticking a whole pack passes it over, ticking it alone is refused.
    const scopeOf = and(eq(s.run.packId, source), rescued(tx), on ? eq(s.run.excluded, false) : undefined, run === undefined ? undefined : eq(s.run.index, run));
    if (applied) {
      const changed = await tx.update(s.run).set({ trainSelected: on }).where(scopeOf).returning({ id: s.run.id });
      if (on && run !== undefined && !changed.length) {
        const [target] = await tx.select({ excluded: s.run.excluded }).from(s.run).where(and(eq(s.run.packId, source), eq(s.run.index, run)));
        if (target?.excluded) throw new Unprocessable('this run is excluded from packs in Review; include it there first');
      }
    }
    const rows = await tx.select().from(s.run).where(and(eq(s.run.packId, source), rescued(tx))).orderBy(asc(s.run.index));
    return { applied, kind, source, runs: rows.map((r) => ({ e: r.index, tr: r.trainSelected && !r.excluded })) };
  });
}

const iso = (at: Date | null) => at?.toISOString() ?? null;

async function jobs(db: Db, scope: Scope, only?: string): Promise<ApiTrainJob[]> {
  const rows = await db
    .select({ job: s.trainJob, leased: sql<boolean>`coalesce(${s.trainJob.leaseExpiresAt} > now(), false)` })
    .from(s.trainJob)
    .where(and(eq(s.trainJob.companyId, scope.companyId), only ? eq(s.trainJob.id, only) : undefined))
    .orderBy(asc(s.trainJob.createdAt));
  if (!rows.length) return [];
  const models = new Map((await db.select({ id: s.model.id, name: s.model.name }).from(s.model).where(eq(s.model.companyId, scope.companyId))).map((m) => [m.id, m.name]));
  const runners = new Map((await db.select().from(s.runner).where(eq(s.runner.companyId, scope.companyId))).map((r) => [r.id, { id: r.id, name: r.name, host: r.host }]));
  // The round of a model counts the trained models it descends from, so it needs every job of the company, not only the one asked for.
  const lineage = await db.select({ modelId: s.trainJob.modelId, baseModelId: s.trainJob.baseModelId }).from(s.trainJob).where(eq(s.trainJob.companyId, scope.companyId));
  const baseOf = new Map(lineage.map((x) => [x.modelId, x.baseModelId]));
  const round = (modelId: string): number => {
    let n = 0;
    for (let at: string | undefined = modelId; at && baseOf.has(at) && n <= lineage.length; at = baseOf.get(at)) n++;
    return n;
  };
  const sources = await db
    .select({
      jobId: s.trainJobSource.jobId, kind: s.trainJobSource.kind, dataset: s.datasetEpisode.datasetId, episode: s.datasetEpisode.index, pack: s.run.packId, run: s.run.index,
      datasetName: s.dataset.name, packModel: s.model.name, planner: s.pack.planner, day: s.pack.day,
      // A run a human drove from the first frame to the last is a teleop demo, whichever table it is kept in.
      demoRun: sql<boolean>`${s.run.id} is not null and not exists (select 1 from drive_segment d where d.run_id = ${s.run.id} and d.kind = 'policy')`,
    })
    .from(s.trainJobSource)
    .leftJoin(s.datasetEpisode, eq(s.datasetEpisode.id, s.trainJobSource.episodeId))
    .leftJoin(s.dataset, eq(s.dataset.id, s.datasetEpisode.datasetId))
    .leftJoin(s.run, eq(s.run.id, s.trainJobSource.runId))
    .leftJoin(s.pack, eq(s.pack.id, s.run.packId))
    .leftJoin(s.model, eq(s.model.id, s.pack.modelId))
    .where(inArray(s.trainJobSource.jobId, rows.map((r) => r.job.id)))
    // Teleop packs first, then recovery packs, each in list order: the order the receipt shows them in.
    .orderBy(asc(s.trainJobSource.kind), asc(s.dataset.position), asc(s.pack.position), asc(s.datasetEpisode.index), asc(s.run.index));
  return rows.map(({ job: j, leased }) => {
    const bySource = new Map<string, ApiTrainJob['sources'][number]>();
    const demoPacks = new Map<string, ApiTrainJob['lineage']['demoPacks'][number]>();
    const recoveryPacks = new Map<string, ApiTrainJob['lineage']['recoveryPacks'][number]>();
    for (const src of sources.filter((x) => x.jobId === j.id)) {
      const source = (src.dataset ?? src.pack)!;
      const entry = bySource.get(source) ?? { kind: src.kind, source, runs: [] };
      entry.runs.push((src.episode ?? src.run)!);
      bySource.set(source, entry);
      if (src.dataset || src.demoRun) {
        const pack = demoPacks.get(source) ?? { id: source, name: (src.datasetName ?? src.packModel)!, episodes: 0 };
        pack.episodes++;
        demoPacks.set(source, pack);
      } else {
        const pack = recoveryPacks.get(source) ?? { id: source, model: src.packModel!, planner: src.planner, day: src.day, runs: 0 };
        pack.runs++;
        recoveryPacks.set(source, pack);
      }
    }
    return {
      id: j.id, model: models.get(j.modelId)!, base: models.get(j.baseModelId)!, method: j.method, state: j.state, steps: j.steps,
      recipe: j.recipe, data: j.data, prompts: j.prompts, createdAt: j.createdAt.toISOString(),
      sources: [...bySource.values()],
      backend: j.backend, batchSize: j.batchSize, holdoutFraction: j.holdoutFraction, options: j.options as Partial<DataOptions>, estimates: j.estimates as Estimates | null,
      leased, leaseExpiresAt: iso(j.leaseExpiresAt), requeued: Math.max(0, j.claims - (leased || FINISHED.includes(j.state) ? 1 : 0)),
      runner: (j.runnerId && runners.get(j.runnerId)) || null,
      cancelRequested: j.cancelRequestedAt !== null && !FINISHED.includes(j.state),
      cancelled: j.state === 'failed' && j.failureReason === CANCELLED,
      blockedReason: j.state === 'queued' ? j.blockedReason : null,
      progress: { step: j.step, totalSteps: j.steps, loss: j.loss, etaS: j.etaS, dataset: j.datasetBuilt as BuiltDataset | null },
      checkpoint: j.checkpointUri ? { uri: j.checkpointUri, sizeBytes: j.checkpointSizeBytes!, sha256: j.checkpointSha256 } : null,
      valActionError: j.valActionError, failureReason: j.failureReason, secondsPerStep: j.secondsPerStep,
      startedAt: iso(j.startedAt), finishedAt: iso(j.finishedAt),
      lineage: { round: round(j.modelId), demoPacks: [...demoPacks.values()], recoveryPacks: [...recoveryPacks.values()] },
    };
  });
}

/** Reading the queue is one of the two moments a lapsed lease is noticed; the other is a claim. */
export const listTrainJobs = (db: Db, scope: Scope) =>
  db.transaction(async (tx) => {
    await settleLapsed(tx, scope.companyId);
    return jobs(tx, scope);
  });

async function jobOf(db: Db, scope: Scope, id: string): Promise<ApiTrainJob> {
  const [job] = await jobs(db, scope, id);
  if (!job) throw new NotFound('no such training job');
  return job;
}

const EVENT_TAIL = 20;

/** One job with its log tail, its loss curve and its newest events. */
export async function getTrainJob(db: Db, scope: Scope, id: string): Promise<ApiTrainJobDetail> {
  return db.transaction(async (tx) => {
    await settleLapsed(tx, scope.companyId);
    const job = await jobOf(tx, scope, id);
    const [{ log }] = await tx.select({ log: s.trainJob.logTail }).from(s.trainJob).where(eq(s.trainJob.id, id));
    const [claim] = await tx.select({ id: s.trainJobClaim.id }).from(s.trainJobClaim).where(eq(s.trainJobClaim.jobId, id)).orderBy(desc(s.trainJobClaim.createdAt)).limit(1);
    // A keep-alive repeats the last step, so each step is read from the first event that carried it.
    const { rows: loss } = claim
      ? await tx.execute<{ step: number; loss: number }>(sql`
          select distinct on (step) (body ->> 'step')::int as step, (body ->> 'loss')::float8 as loss
          from train_job_event where job_id = ${id} and claim_id = ${claim.id} and body ? 'loss' and body ? 'step'
          order by step, seq`)
      : { rows: [] };
    const events = await tx
      .select({ seq: s.trainJobEvent.seq, state: s.trainJobEvent.state, body: s.trainJobEvent.body, receivedAt: s.trainJobEvent.receivedAt })
      .from(s.trainJobEvent)
      .where(eq(s.trainJobEvent.jobId, id))
      .orderBy(desc(s.trainJobEvent.receivedAt), desc(s.trainJobEvent.seq))
      .limit(EVENT_TAIL);
    return {
      job,
      log: log as string[],
      loss,
      events: events.reverse().map((e) => {
        const body = e.body as { step?: number; loss?: number };
        return { seq: e.seq, state: e.state as TrainJobState, step: body.step ?? null, loss: body.loss ?? null, receivedAt: e.receivedAt.toISOString() };
      }),
    };
  });
}

export async function listRunners(db: Db, scope: Scope): Promise<ApiRunner[]> {
  const rows = await db.select().from(s.runner).where(eq(s.runner.companyId, scope.companyId)).orderBy(desc(s.runner.lastSeenAt));
  return rows.map((r) => ({
    id: r.id, name: r.name, host: r.host, gpus: r.gpus as ApiRunner['gpus'], backends: r.backends as string[], version: r.version, lastSeenAt: r.lastSeenAt.toISOString(),
  }));
}

interface Plan {
  name: string | undefined;
  baseModel: typeof s.model.$inferSelect;
  method: 'full' | 'lora';
  backend: Backend;
  steps: number;
  batchSize: number;
  holdoutFraction: number;
  options: DataOptions;
  /** Demo-pack episodes of the Train screen's ticks. They have no files. */
  episodeIds: string[];
  runIds: string[];
  recipe: string;
  data: string;
  prompts: string;
  estimates: Estimates;
  blockedReason: string | null;
}

const NO_FILES = 'None of the picked runs has stored files, so there is nothing to train on. Only runs that came from the logger or an import have files.';
const noCheckpoint = (name: string) => `The model "${name}" has no checkpoint to start from, so no runner can take this job. Start from a base model, or from a model a runner trained.`;

/** The pace of the newest finished job that trained the same way. */
async function findPace(db: Db, scope: Scope, like: { backend: Backend; family: (typeof s.model.$inferSelect)['family']; method: 'full' | 'lora'; batchSize: number }): Promise<MeasuredPace | null> {
  if (!like.family) return null;
  const [row] = await db
    .select({ secondsPerStep: s.trainJob.secondsPerStep, modelId: s.trainJob.modelId, runner: s.runner.name, gpus: s.runner.gpus })
    .from(s.trainJob)
    .innerJoin(s.model, eq(s.model.id, s.trainJob.baseModelId))
    .leftJoin(s.runner, eq(s.runner.id, s.trainJob.runnerId))
    .where(and(
      eq(s.trainJob.companyId, scope.companyId), eq(s.trainJob.state, 'done'), isNotNull(s.trainJob.secondsPerStep),
      eq(s.trainJob.backend, like.backend), eq(s.trainJob.method, like.method), eq(s.trainJob.batchSize, like.batchSize), eq(s.model.family, like.family),
    ))
    .orderBy(desc(s.trainJob.finishedAt))
    .limit(1);
  if (!row) return null;
  const [model] = await db.select({ name: s.model.name }).from(s.model).where(eq(s.model.id, row.modelId));
  const gpus = (row.gpus ?? []) as { name: string }[];
  return { secondsPerStep: row.secondsPerStep!, model: model.name, runner: row.runner, gpu: gpus.length ? gpus.map((g) => g.name).join(', ') : null };
}

/** What the data options leave of the runs that can train, counted the way the runner builds the dataset. */
async function countAfterOptions(tx: Db, runs: readonly { id: string; frames: number }[], options: DataOptions): Promise<NonNullable<Estimates['after_options']>> {
  if (!runs.length) return { episodes: 0, frames: 0, excluded_runs: 0 };
  const ids = runs.map((r) => r.id);
  const excluded = new Set((await tx.select({ id: s.run.id }).from(s.run).where(and(inArray(s.run.id, ids), eq(s.run.excluded, true)))).map((r) => r.id));
  const drive = await tx.select({ runId: s.driveSegment.runId, kind: s.driveSegment.kind, start: s.driveSegment.startFrame, end: s.driveSegment.endFrame }).from(s.driveSegment).where(inArray(s.driveSegment.runId, ids));
  const flagged = options.exclude_flagged_corrections
    ? await tx.select({ runId: s.runCorrection.runId, start: s.runCorrection.startFrame, end: s.runCorrection.endFrame }).from(s.runCorrection).where(and(inArray(s.runCorrection.runId, ids), eq(s.runCorrection.flagged, true)))
    : [];
  const fps = new Map((await tx.select({ runId: s.episode.runId, fps: s.episode.fps }).from(s.episode).where(inArray(s.episode.runId, ids))).map((e) => [e.runId, e.fps]));
  const kept = runs.filter((r) => !excluded.has(r.id));
  return {
    episodes: kept.length,
    frames: kept.reduce((n, r) => n + keptFrames(drive.filter((d) => d.runId === r.id), r.frames, fps.get(r.id) ?? FPS, options, flagged.filter((c) => c.runId === r.id)), 0),
    excluded_runs: excluded.size,
  };
}

/**
 * Everything a job is made of, worked out from the request and the database and from nothing else.
 * Train's estimate and the job that is then started read the same plan, so the receipt says what the estimate said.
 */
async function plan(tx: Db, scope: Scope, input: TrainJobInput, state: PersistedState): Promise<Plan> {
  const [baseModel] = await tx.select().from(s.model).where(and(eq(s.model.companyId, scope.companyId), eq(s.model.name, input.base)));
  if (!baseModel || !state.train.models.some((m) => m.name === input.base)) throw new NotFound(`no model named "${input.base}" to start from`);
  const family = baseModel.family ? WIRE_FAMILY[baseModel.family] : 'other';
  const backend = input.backend ?? DEFAULT_BACKEND[family];
  const steps = input.steps ?? DEFAULT_STEPS;
  const batchSize = input.batch_size ?? DEFAULT_BATCH_SIZE;
  const options = dataOptions.parse(input.data?.options ?? {});

  const episodeIds: string[] = [];
  let runIds: string[];
  let lines: Pick<Plan, 'recipe' | 'data' | 'prompts'>;
  const subtaskCount = (state.tasks.find((t) => t.inUse) ?? state.tasks[0])?.subtasks.length ?? 0;
  const explicit = input.data?.run_ids || input.data?.pack_ids;
  if (explicit) {
    const inStation = and(eq(s.pack.stationId, scope.stationId), eq(s.pack.pending, false));
    const byRun = input.data?.run_ids?.length
      ? await tx.select({ id: s.run.id }).from(s.run).innerJoin(s.pack, eq(s.pack.id, s.run.packId)).where(and(inStation, inArray(s.run.id, input.data.run_ids)))
      : [];
    if (byRun.length !== new Set(input.data?.run_ids ?? []).size) throw new NotFound('one of the picked runs does not exist');
    const packs = input.data?.pack_ids?.length ? await tx.select({ id: s.pack.id }).from(s.pack).where(and(inStation, inArray(s.pack.id, input.data.pack_ids))) : [];
    if (packs.length !== new Set(input.data?.pack_ids ?? []).size) throw new NotFound('one of the picked model runs does not exist');
    const byPack = packs.length ? await tx.select({ id: s.run.id }).from(s.run).where(inArray(s.run.packId, packs.map((p) => p.id))) : [];
    runIds = [...new Set([...byRun, ...byPack].map((r) => r.id))];
    if (!runIds.length) throw new Unprocessable('Pick at least one run.');
    const drive = await tx.select({ runId: s.driveSegment.runId, kind: s.driveSegment.kind }).from(s.driveSegment).where(inArray(s.driveSegment.runId, runIds));
    const kinds = runIds.map((id) => drive.filter((d) => d.runId === id));
    const demos = kinds.filter(isDemo).length;
    // A run the policy drove alone is neither a demo nor a rescue; the receipt names it for what it is.
    const autonomous = kinds.filter((k) => k.every((d) => d.kind === 'policy')).length;
    const rescues = runIds.length - demos - autonomous;
    const labeled = await tx.selectDistinct({ runId: s.subtaskSegment.runId }).from(s.subtaskSegment).where(and(inArray(s.subtaskSegment.runId, runIds), ne(s.subtaskSegment.label, '')));
    lines = {
      recipe: recipeName(demos, runIds.length - demos),
      data: [mixText(demos, rescues), autonomous ? `${autonomous} autonomous` : ''].filter(Boolean).join(' + '),
      prompts: promptLine(labeled.length, runIds.length, subtaskCount),
    };
  } else {
    const { demos } = state.train;
    const teleop = picked('teleop', state.packs, demos);
    const rec = picked('rec', state.packs, demos);
    if (!(teleop.eps + rec.eps)) throw new Unprocessable('Pick at least one run.');
    const sel = pickedSel(state.packs, demos);
    const mix = recipeCounts(state.packs, demos);
    lines = { recipe: recipeName(mix.teleop, mix.rec), data: mixText(mix.teleop, mix.rec), prompts: promptText(sel, demos, subtaskCount) };
    for (const x of sel.filter((y) => y.k === 'teleop')) {
      const rows = await tx.select({ id: s.datasetEpisode.id }).from(s.datasetEpisode).where(and(eq(s.datasetEpisode.datasetId, demos[x.pack].id), inArray(s.datasetEpisode.index, x.runs)));
      episodeIds.push(...rows.map((r) => r.id));
    }
    runIds = [];
    for (const x of sel.filter((y) => y.k === 'rec')) {
      const rows = await tx.select({ id: s.run.id }).from(s.run).where(and(eq(s.run.packId, state.packs[x.pack].id), inArray(s.run.index, x.runs)));
      runIds.push(...rows.map((r) => r.id));
    }
  }

  // A run can train only when its frames file is stored; the seed's runs and demo packs carry no files.
  const withFiles = runIds.length
    ? await tx
        .selectDistinct({ id: s.run.id, frames: s.run.frames })
        .from(s.run)
        .innerJoin(s.episode, eq(s.episode.runId, s.run.id))
        .innerJoin(s.episodeFile, and(eq(s.episodeFile.episodeId, s.episode.id), isNotNull(s.episodeFile.storedAt)))
        .where(inArray(s.run.id, runIds))
    : [];
  const afterOptions = await countAfterOptions(tx, withFiles, options);
  const [trained] = await tx.select({ uri: s.trainJob.checkpointUri }).from(s.trainJob).where(eq(s.trainJob.modelId, baseModel.id));
  const estimates = estimate({
    backend, family, method: input.method, steps, batchSize,
    episodes: withFiles.length, frames: withFiles.reduce((n, r) => n + r.frames, 0), withoutFiles: runIds.length + episodeIds.length - withFiles.length,
    afterOptions,
    pace: await findPace(tx, scope, { backend, family: baseModel.family, method: input.method, batchSize }),
  });
  return {
    name: input.name, baseModel, method: input.method, backend, steps, batchSize, holdoutFraction: input.holdout_fraction ?? 0.1, options,
    episodeIds, runIds, ...lines, estimates,
    blockedReason: !baseModel.isBase && !trained?.uri ? noCheckpoint(baseModel.name) : !withFiles.length ? NO_FILES : null,
  };
}

export interface TrainEstimate {
  backend: Backend;
  steps: number;
  batchSize: number;
  options: DataOptions;
  estimates: Estimates;
  /** Why no runner could take a job started like this, or null. */
  blockedReason: string | null;
}

/** What Train shows before the button is pressed. It writes nothing. */
export async function estimateTrainJob(db: Db, scope: Scope, input: TrainJobInput, today: string): Promise<TrainEstimate> {
  const p = await plan(db, scope, input, await atOneMoment(db, (tx) => loadState(tx, scope, today)));
  return { backend: p.backend, steps: p.steps, batchSize: p.batchSize, options: p.options, estimates: p.estimates, blockedReason: p.blockedReason };
}

export interface StartedJob {
  applied: boolean;
  job: ApiTrainJob;
  state: PersistedState;
}

/** Puts a model at the top of Train's and Run's lists and gives it the model run that reads "Not run yet". Doing it twice changes nothing. */
async function offerModel(tx: Db, scope: Scope, modelId: string): Promise<void> {
  const all = await tx.select().from(s.model).where(eq(s.model.companyId, scope.companyId));
  const model = all.find((m) => m.id === modelId)!;
  const top = (key: 'trainOrder' | 'runOrder') => Math.min(0, ...all.flatMap((m) => (m[key] === null ? [] : [m[key]]))) - 1;
  await tx.update(s.model).set({ trainOrder: model.trainOrder ?? top('trainOrder'), runOrder: model.runOrder ?? top('runOrder') }).where(eq(s.model.id, modelId));
  const [has] = await tx.select({ id: s.pack.id }).from(s.pack).where(and(eq(s.pack.stationId, scope.stationId), eq(s.pack.modelId, modelId))).limit(1);
  if (has) return;
  const [{ position }] = await tx.select({ position: sql<number>`coalesce(max(${s.pack.position}), -1) + 1` }).from(s.pack).where(eq(s.pack.stationId, scope.stationId));
  await tx.insert(s.pack).values({ stationId: scope.stationId, position, modelId, pending: true });
}

/**
 * Queues a training job, with the T1 store's rules: the new model goes to the top of Train's and Run's lists
 * and gets a model run that reads "Not run yet". A runner takes the job from the queue; a job that fails takes its model back out.
 */
export async function startTrainJob(db: Db, scope: Scope, id: string, input: TrainJobInput, today: string): Promise<StartedJob> {
  return db.transaction(async (tx) => {
    const done = async (applied: boolean, jobId: string) => ({ applied, job: await jobOf(tx, scope, jobId), state: await loadState(tx, scope, today) });
    if (!(await claimMutation(tx, scope, id, 'train/start'))) {
      const [seen] = await tx.select({ result: s.clientMutation.result }).from(s.clientMutation).where(and(eq(s.clientMutation.companyId, scope.companyId), eq(s.clientMutation.id, id)));
      return done(false, (seen.result as { jobId: string }).jobId);
    }

    const state = await loadState(tx, scope, today);
    const p = await plan(tx, scope, input, state);
    const taken = new Set((await tx.select({ name: s.model.name }).from(s.model).where(eq(s.model.companyId, scope.companyId))).map((m) => m.name));
    const { models } = state.train;
    const base = models.findIndex((m) => m.name === input.base);
    let auto = trainName(models, base, input.method);
    // A failed job keeps its model's name while it is off the lists, so the next free version can be further on.
    while (taken.has(auto)) auto = /\d+$/.test(auto) ? auto.replace(/\d+$/, (v) => String(Number(v) + 1)) : `${auto} 2`;
    const name = (input.name ?? auto).trim() || auto;
    if (taken.has(name)) throw new Conflict(`a model named "${name}" already exists`);

    const [model] = await tx.insert(s.model).values({ companyId: scope.companyId, name, family: p.baseModel.family }).returning();
    const [job] = await tx
      .insert(s.trainJob)
      .values({
        companyId: scope.companyId, modelId: model.id, baseModelId: p.baseModel.id, method: p.method, steps: p.steps,
        recipe: p.recipe, data: p.data, prompts: p.prompts,
        backend: p.backend, batchSize: p.batchSize, holdoutFraction: p.holdoutFraction, options: p.options, estimates: p.estimates, blockedReason: p.blockedReason,
      })
      .returning();
    if (p.episodeIds.length) await tx.insert(s.trainJobSource).values(p.episodeIds.map((episodeId) => ({ jobId: job.id, kind: 'teleop' as const, episodeId })));
    if (p.runIds.length) await tx.insert(s.trainJobSource).values(p.runIds.map((runId) => ({ jobId: job.id, kind: 'rec' as const, runId })));
    await offerModel(tx, scope, model.id);
    await tx.update(s.clientMutation).set({ result: { jobId: job.id } }).where(and(eq(s.clientMutation.companyId, scope.companyId), eq(s.clientMutation.id, id)));
    return done(true, job.id);
  });
}

export interface JobAction {
  applied: boolean;
  job: ApiTrainJob;
}

/** A job action from the page, applied once per client id under the job's row lock. */
async function act(db: Db, scope: Scope, id: string, jobId: string, kind: string, apply: (tx: Db, job: typeof s.trainJob.$inferSelect) => Promise<void>): Promise<JobAction> {
  return db.transaction(async (tx) => {
    await settleLapsed(tx, scope.companyId);
    const [job] = await tx.select().from(s.trainJob).where(and(eq(s.trainJob.id, jobId), eq(s.trainJob.companyId, scope.companyId))).for('update');
    if (!job) throw new NotFound('no such training job');
    const applied = await claimMutation(tx, scope, id, kind);
    if (applied) await apply(tx, job);
    return { applied, job: await jobOf(tx, scope, jobId) };
  });
}

/**
 * Cancels a job. One no runner holds fails at once with the cancel sentence. One a runner holds is told `cancel: true`
 * with its next event, at most a keep-alive away, and fails when the runner confirms it or its lease lapses.
 */
export const cancelTrainJob = (db: Db, scope: Scope, id: string, jobId: string) =>
  act(db, scope, id, jobId, 'train/cancel', async (tx, job) => {
    if (job.state === 'done') throw new Conflict('The job is done. There is nothing left to cancel.');
    if (job.state === 'failed') return;
    if (job.claimId) {
      await tx.update(s.trainJob).set({ cancelRequestedAt: sql`coalesce(${s.trainJob.cancelRequestedAt}, now())` }).where(eq(s.trainJob.id, job.id));
      return;
    }
    await tx.update(s.trainJob).set({ state: 'failed', failureReason: CANCELLED, cancelRequestedAt: sql`now()`, finishedAt: sql`now()` }).where(eq(s.trainJob.id, job.id));
    await withdrawModel(tx, job.modelId);
  });

/** Puts a failed job back in the queue as it was started: same data, same options, a fresh count of hand-outs. */
export const requeueTrainJob = (db: Db, scope: Scope, id: string, jobId: string) =>
  act(db, scope, id, jobId, 'train/requeue', async (tx, job) => {
    if (job.state !== 'failed') throw new Conflict(`Only a failed job can be queued again. This one is ${job.state}.`);
    await tx
      .update(s.trainJob)
      .set({
        state: 'queued', failureReason: null, cancelRequestedAt: null, finishedAt: null, startedAt: null, claims: 0, lastSeq: 0,
        step: null, loss: null, etaS: null, datasetBuilt: null, logTail: [],
      })
      .where(eq(s.trainJob.id, job.id));
    await offerModel(tx, scope, job.modelId);
  });
