import { and, asc, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { ACCOUNT, localToday, sortEvents, type CritGroup, type CritRow, type DataSel, type Model, type RulesSource, type Seg, type Span, type Driver } from '../../domain';
import { outcomeLook, type ApiPack, type ApiRun, type Bootstrap, type LabelMark, type LabelSource, type PersistedState, type StationSlices } from '../../contract';
import { schema, type Db } from '../db';
import { lanesOf } from '../run-doc';
import { labelledIds } from './labels';
import { runCameras } from './media';

const s = schema;

/** The company and station a browser request works on. One company until accounts land; the station is the one the browser picked. */
export interface Scope {
  companyId: string;
  companyName: string;
  stationId: string;
  stationName: string;
}

/**
 * The first company and, in it, the station asked for. An id that is not a station of that company is ignored,
 * and the company's first station answers instead, so a stale or forged choice never reaches another company's rows.
 */
export async function findScope(db: Db, stationId?: string | null): Promise<Scope | null> {
  const [company] = await db.select({ id: s.company.id, name: s.company.name }).from(s.company).orderBy(asc(s.company.createdAt)).limit(1);
  if (!company) return null;
  const stations = await db
    .select({ id: s.station.id, name: s.station.name })
    .from(s.station)
    .where(eq(s.station.companyId, company.id))
    .orderBy(asc(s.station.createdAt), asc(s.station.name));
  const station = stations.find((x) => x.id === stationId) ?? stations[0];
  return station ? { companyId: company.id, companyName: company.name, stationId: station.id, stationName: station.name } : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-10-26" as the store shows it: "Oct 26". */
export const dayLabel = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
export const PENDING_DAY = 'Not run yet';
export const TODAY = 'Today';
export const METHOD_LABEL = { lora: 'LoRA', full: 'Full fine-tune' } as const;
export const keyDisplay = (suffix: string) => `aftr_••••••••${suffix}`;

export { localToday };
/** For a page that labels "Today" in the browser, from the viewer's own clock: no stored day equals it. */
export const NO_TODAY = '';

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

export async function loadStationSlices(db: Db, scope: Scope): Promise<StationSlices> {
  const [station] = await db.select().from(s.station).where(eq(s.station.id, scope.stationId));
  const tasks = await db.select().from(s.task).where(eq(s.task.stationId, scope.stationId)).orderBy(asc(s.task.position));
  const subtasks = tasks.length
    ? await db.select().from(s.subtask).where(inArray(s.subtask.taskId, tasks.map((t) => t.id))).orderBy(asc(s.subtask.position))
    : [];
  const subsByTask = groupBy(subtasks, (x) => x.taskId);
  const criteria = await db.select().from(s.criterion).where(eq(s.criterion.stationId, scope.stationId)).orderBy(asc(s.criterion.position));
  const cards = await db.select().from(s.hardware).where(eq(s.hardware.stationId, scope.stationId)).orderBy(asc(s.hardware.position));
  const llm = await db.select().from(s.plannerLlm).where(eq(s.plannerLlm.stationId, scope.stationId)).orderBy(asc(s.plannerLlm.position));
  const [{ used }] = await db
    .select({ used: sql<boolean>`exists (select 1 from "pack" where station_id = ${scope.stationId}) or exists (select 1 from "episode" where station_id = ${scope.stationId})` })
    .from(sql`(select 1) as one`);
  const fresh = !used;
  const crit = (group: CritGroup) => criteria.filter((c) => c.group === group).map((c): CritRow => [c.name, c.sentence]);
  return {
    tasks: tasks.map((t) => ({
      id: t.id,
      name: t.name,
      inUse: t.inUse,
      demo: t.demo,
      subtasks: (subsByTask.get(t.id) ?? []).map((x) => ({ name: x.name, desc: x.description })),
    })),
    station: {
      name: station.name,
      ...(fresh ? { fresh: true } : {}),
      robot: station.robot,
      policyHost: station.policyHost,
      hardware: cards.map((c) => ({ title: c.title, model: c.model, img: c.img, arm: c.isArm, drive: c.driveDetail, log: c.logDetail })),
    },
    crit: { cstep: crit('cstep'), cok: crit('cok') },
    planner: { llm: llm.map((m) => ({ name: m.name, connected: m.connected, cost: m.cost })), rules: (station.rules === 'none' ? '' : station.rules) as RulesSource },
  };
}

/** "lerobot/svla_so101_pickplace@main#3" is episode 3 of that Hub dataset; null for a reference that names no episode. */
export function importSource(ref: string | null): { dataset: string; episode: number } | null {
  const found = /^([^@#\s]+)(?:@[^#]*)?#(\d+)$/.exec(ref?.trim() ?? '');
  return found ? { dataset: found[1], episode: Number(found[2]) } : null;
}

interface RunRow {
  id: string;
  packId: string;
  index: number;
  name: string | null;
  outcome: ApiRun['outcome'];
  frames: number;
  startedAt: string;
  trainSelected: boolean;
  outcomeSource: LabelSource;
  outcomeConfirmed: boolean;
  quality: number | null;
  excluded: boolean;
}

const mark = (source: LabelSource, confirmed: boolean): LabelMark => ({ source, state: confirmed ? 'confirmed' : 'proposed' });

/**
 * Runs in the store's shape. Every stored run has labels: the seed and the save path both write the auto-labeled first pass.
 * The T1 lanes show a rescue as one stretch; its recovery and correction parts are in `review.rescues`.
 */
export async function loadRuns(db: Db, runs: readonly RunRow[]): Promise<Map<string, ApiRun>> {
  const ids = runs.map((r) => r.id);
  if (!ids.length) return new Map();
  const drive = groupBy(await db.select().from(s.driveSegment).where(inArray(s.driveSegment.runId, ids)).orderBy(asc(s.driveSegment.position)), (x) => x.runId);
  const task = groupBy(await db.select().from(s.subtaskSegment).where(inArray(s.subtaskSegment.runId, ids)).orderBy(asc(s.subtaskSegment.position)), (x) => x.runId);
  const failures = await db
    .select({ runId: s.failure.runId, frame: s.failure.frame, reason: s.failureReason.name, source: s.failure.source, confirmed: s.failure.confirmed })
    .from(s.failure)
    .leftJoin(s.failureReason, eq(s.failureReason.id, s.failure.reasonId))
    .where(inArray(s.failure.runId, ids));
  const failByRun = new Map(failures.map((f) => [f.runId, f]));
  const cams = await runCameras(db, ids);
  const labelled = await labelledIds(db, ids);
  const replays = new Map(
    (await db.select({ runId: s.episode.runId, ref: s.episode.sourceRef }).from(s.episode).where(and(inArray(s.episode.runId, ids), like(s.episode.sourceRef, 'REPLAY%')))).map((e) => [e.runId, e.ref!]),
  );
  const imports = new Map(
    (await db.select({ runId: s.episode.runId, ref: s.episode.sourceRef }).from(s.episode).where(and(inArray(s.episode.runId, ids), eq(s.episode.source, 'import'))))
      .map((e) => [e.runId, importSource(e.ref)] as const)
      .filter((e): e is readonly [string, { dataset: string; episode: number }] => e[1] !== null),
  );
  const corrections = groupBy(await db.select().from(s.runCorrection).where(inArray(s.runCorrection.runId, ids)).orderBy(asc(s.runCorrection.position)), (x) => x.runId);
  const events = groupBy(await db.select().from(s.failureEvent).where(inArray(s.failureEvent.runId, ids)), (x) => x.runId);
  const detectors = new Map((await db.select({ runId: s.labelProposal.runId, detector: s.labelProposal.detector }).from(s.labelProposal).where(inArray(s.labelProposal.runId, ids))).map((p) => [p.runId, p.detector]));
  return new Map(
    runs.map((r) => {
      const segs = lanesOf((drive.get(r.id) ?? []).map((d) => ({ id: d.id, kind: d.kind, start: d.startFrame, end: d.endFrame })));
      const driver = (lane: { human: boolean }): Driver => (lane.human ? 'e' : 'b');
      const spans = task.get(r.id) ?? [];
      const fail = failByRun.get(r.id);
      const run: ApiRun = {
        id: r.id,
        outcome: r.outcome,
        e: r.index,
        o: outcomeLook(r.outcome),
        n: r.frames,
        t: r.startedAt.slice(11, 16),
        s: segs.map((d): Seg => [driver(d), d.start, d.end - d.start]),
        // An excluded run is in no pack, whatever was ticked on Train before.
        tr: r.trainSelected && !r.excluded,
        ...(r.name ? { name: r.name } : {}),
        ...(cams.has(r.id) ? { cams: cams.get(r.id) } : {}),
        ...(spans.length
          ? {
              labels: {
                drive: segs.map((d): Span<Driver> => [driver(d), d.start, d.end]),
                task: spans.map((x): Span => [x.label, x.startFrame, x.endFrame]),
                ...(fail?.frame != null ? { fail: fail.frame } : {}),
                ...(fail?.reason ? { ftype: fail.reason } : {}),
              },
            }
          : {}),
        review: {
          labelled: labelled.has(r.id),
          outcome: mark(r.outcomeSource, r.outcomeConfirmed),
          task: spans.map((x) => mark(x.source, x.confirmed)),
          ...(fail ? { fail: mark(fail.source, fail.confirmed) } : {}),
          detector: detectors.get(r.id) ?? null,
          quality: r.quality,
          excluded: r.excluded,
          rescues: segs.filter((d) => d.human).map((d) => ({ start: d.start, split: d.split, end: d.end })),
          ...(replays.has(r.id) ? { replay: replays.get(r.id) } : {}),
          ...(imports.has(r.id) ? { source: imports.get(r.id) } : {}),
          ...(events.has(r.id) ? { events: sortEvents(events.get(r.id)!.map((x) => ({ id: x.id, kind: x.kind, frame: x.frame }))) } : {}),
          ...(corrections.has(r.id) ? { corrections: corrections.get(r.id)!.map((c) => ({ start: c.startFrame, end: c.endFrame, jumpDeg: c.jumpDeg, flagged: c.flagged })) } : {}),
        },
      };
      return [r.id, run];
    }),
  );
}

/**
 * The persisted part of the store's state, read back in the store's own shape.
 * `today` is the viewer's local date; a pack that ran on it reads "Today".
 */
export async function loadState(db: Db, scope: Scope, today: string): Promise<PersistedState> {
  const slices = await loadStationSlices(db, scope);

  const datasets = await db.select().from(s.dataset).where(eq(s.dataset.stationId, scope.stationId)).orderBy(asc(s.dataset.position));
  const episodes = datasets.length
    ? await db.select().from(s.datasetEpisode).where(inArray(s.datasetEpisode.datasetId, datasets.map((d) => d.id))).orderBy(asc(s.datasetEpisode.index))
    : [];
  const episodesByDataset = groupBy(episodes, (e) => e.datasetId);
  const episodeById = new Map(episodes.map((e) => [e.id, e]));
  const datasetIndex = new Map(datasets.map((d, i) => [d.id, i]));

  const packs = await db.select().from(s.pack).where(eq(s.pack.stationId, scope.stationId)).orderBy(asc(s.pack.position));
  const packIndex = new Map(packs.map((p, i) => [p.id, i]));
  const runRows = packs.length ? await db.select().from(s.run).where(inArray(s.run.packId, packs.map((p) => p.id))).orderBy(asc(s.run.index)) : [];
  const runById = new Map(runRows.map((r) => [r.id, r]));
  const runs = await loadRuns(db, runRows);
  const runsByPack = groupBy(runRows, (r) => r.packId);

  const jobs = await db.select().from(s.trainJob).where(eq(s.trainJob.companyId, scope.companyId));
  const jobByModel = new Map(jobs.map((j) => [j.modelId, j]));
  const sources = jobs.length ? await db.select().from(s.trainJobSource).where(inArray(s.trainJobSource.jobId, jobs.map((j) => j.id))) : [];
  const sourcesByJob = groupBy(sources, (x) => x.jobId);

  // Read after the packs and the jobs, which point at models. Each read sees what was committed before it, and a model is
  // never deleted, so every model a pack or a job above names is in this list. Read first, a model made in between was not.
  const models = await db.select().from(s.model).where(eq(s.model.companyId, scope.companyId));
  const modelById = new Map(models.map((m) => [m.id, m]));
  const ordered = (key: 'trainOrder' | 'runOrder') => models.filter((m) => m[key] !== null).sort((a, b) => a[key]! - b[key]!);

  /** A job's sources as the store's DataSel list: teleop packs first, then recovery packs, each in list order. */
  const selOf = (jobId: string): DataSel[] => {
    const bySource = new Map<string, DataSel>();
    for (const src of sourcesByJob.get(jobId) ?? []) {
      const episode = src.episodeId ? episodeById.get(src.episodeId) : undefined;
      const run = src.runId ? runById.get(src.runId) : undefined;
      const pack = episode ? datasetIndex.get(episode.datasetId) : run ? packIndex.get(run.packId) : undefined;
      const e = episode?.index ?? run?.index;
      if (pack === undefined || e === undefined) continue;
      const key = `${src.kind}:${pack}`;
      const sel = bySource.get(key) ?? { k: src.kind, pack, runs: [] };
      sel.runs.push(e);
      bySource.set(key, sel);
    }
    return [...bySource.values()]
      .map((sel) => ({ ...sel, runs: sel.runs.sort((a, b) => a - b) }))
      .sort((a, b) => Number(a.k === 'rec') - Number(b.k === 'rec') || a.pack - b.pack);
  };

  const [key] = await db.select({ suffix: s.apiKey.suffix }).from(s.apiKey).where(and(eq(s.apiKey.companyId, scope.companyId), isNull(s.apiKey.revokedAt)));
  const stationNames = await db.select({ name: s.station.name }).from(s.station).where(eq(s.station.companyId, scope.companyId)).orderBy(asc(s.station.createdAt), asc(s.station.name));
  const reasons = await db.select().from(s.failureReason).where(eq(s.failureReason.companyId, scope.companyId)).orderBy(asc(s.failureReason.position));

  return {
    ...slices,
    run: { models: ordered('runOrder').map((m) => m.name) },
    packs: packs.map((p): ApiPack => {
      const model = modelById.get(p.modelId)!;
      const job = jobByModel.get(p.modelId);
      // A model that never trained here has no receipt; these are the placeholders the T1 store shows for it.
      const receipt = job
        ? { base: modelById.get(job.baseModelId)!.name, recipe: job.recipe, method: METHOD_LABEL[job.method], data: job.data, prompts: job.prompts, sel: selOf(job.id) }
        : { base: model.name, recipe: '?', method: '?', data: '', prompts: '?', sel: [] };
      return {
        id: p.id,
        model: model.name,
        ...(p.planner ? { planner: p.planner } : {}),
        day: p.pending || !p.day ? PENDING_DAY : p.day === today ? TODAY : dayLabel(p.day),
        ...(p.day && !p.pending ? { date: p.day } : {}),
        ...(p.batch ? { batch: p.batch } : {}),
        runs: (runsByPack.get(p.id) ?? []).map((r) => runs.get(r.id)!),
        ...(p.isExample ? { ex: true } : {}),
        ...(p.pending ? { pending: true } : {}),
        ...(p.sameSetup === null ? {} : { sameSetup: p.sameSetup }),
        ...(p.plannerVersion ? { plannerVersion: p.plannerVersion } : {}),
        ...receipt,
      };
    }),
    review: { ftypes: reasons.map((r) => r.name) },
    train: {
      models: ordered('trainOrder').map((m): Model => ({ name: m.name, fam: m.family!, ...(m.isCurrent ? { cur: true } : {}), ...(m.isBase ? { base: true } : {}) })),
      demos: datasets.map((d) => ({
        id: d.id,
        model: d.name,
        day: dayLabel(d.day),
        ...(d.labeled ? { lab: true } : {}),
        ...(d.isExample ? { ex: true } : {}),
        runs: (episodesByDataset.get(d.id) ?? []).map((e) => ({ e: e.index, n: e.frames, tr: e.trainSelected })),
      })),
    },
    // Until the user makes a key, the account shows the prototype's key look.
    account: { company: scope.companyName, key: key ? keyDisplay(key.suffix) : ACCOUNT.key, note: ACCOUNT.keyNote, stations: stationNames.map((x) => x.name) },
  };
}

/**
 * Runs a read that joins several lists by id at one moment: every statement in it sees the same committed rows, so a pack,
 * its model and its job made beside it are in every list or in none. For a read that is not inside a transaction already;
 * it writes nothing, so it can never fail to serialize.
 */
export const atOneMoment = <T>(db: Db, read: (tx: Db) => Promise<T>): Promise<T> =>
  db.transaction((tx) => read(tx), { isolationLevel: 'repeatable read', accessMode: 'read only' });

export async function loadBootstrap(db: Db, scope: Scope, today: string): Promise<Bootstrap> {
  const [key] = await db.select({ id: s.apiKey.id }).from(s.apiKey).where(and(eq(s.apiKey.companyId, scope.companyId), isNull(s.apiKey.revokedAt)));
  const state = await atOneMoment(db, (tx) => loadState(tx, scope, today));
  return {
    company: { id: scope.companyId, name: scope.companyName },
    station: { id: scope.stationId, name: scope.stationName },
    hardware: state.station.hardware,
    hasApiKey: !!key,
    state,
  };
}
