import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Principal } from '../auth';
import type { BlobStore } from '../blob/store';
import type { SegmentKind } from '../../contract';
import { sortEvents } from '../../domain';
import { schema, type Db } from '../db';
import { Conflict, HttpError, NotFound } from '../errors';
import { judgeEpisode } from '../ingest/check';
import {
  FRAMES_FILE, VIDEO_FILE, cameraKey, fourValue,
  type Camera, type EndAnswer, type EndEpisode, type EpisodeCheck, type EpisodeDriver, type LastEpisode, type StartEpisode, type UploadAnswer, type UploadsRequest,
  type Arrival, type V1File, type V1Pack, type V1Run, type V1Station, type WatchAnswer, type WatchStart,
} from '../ingest/contract';
import { firstPass } from '../first-pass';
import { loadState, type Scope } from './state';

const s = schema;

/** A request the server understood and will not carry out, with one plain sentence per reason. */
export class Refused extends HttpError {
  constructor(
    readonly reasons: string[],
    readonly check?: EpisodeCheck,
  ) {
    super(422, 'refused', reasons.join(' '));
  }
}

export const DEFAULT_MODEL = 'your software';
const URL_LIFETIME_MS = 60 * 60 * 1000;
const NO_EPISODE = 'There is no episode with this id. Start it again with POST /api/v1/episodes.';

type Station = Principal['stations'][number];

const stationOf = (principal: Principal, name: string): Station => {
  const station = principal.stations.find((x) => x.name === name);
  if (!station) throw new NotFound(`There is no station named "${name}".`);
  return station;
};

const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.entries(value).filter(([, v]) => v != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
      : JSON.stringify(value);
const hashOf = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');

/** Camera names the station's hardware cards carry. */
async function stationCameras(db: Db, stationId: string): Promise<string[]> {
  const rows = await db.select({ camera: s.hardware.camera }).from(s.hardware).where(and(eq(s.hardware.stationId, stationId), isNotNull(s.hardware.camera))).orderBy(asc(s.hardware.position));
  return rows.map((r) => r.camera!);
}

const taskInUse = async (db: Db, stationId: string) => (await db.select().from(s.task).where(and(eq(s.task.stationId, stationId), eq(s.task.inUse, true))))[0];

export async function loadStation(db: Db, principal: Principal, name: string): Promise<V1Station> {
  const station = stationOf(principal, name);
  return { name: station.name, task: (await taskInUse(db, station.id))?.name ?? null, cameras: await stationCameras(db, station.id) };
}

/**
 * Opens an episode. The same id with the same request again answers what the first one did.
 * An import is known by its station and source_ref (dataset, revision and episode number), whatever id and start time
 * the request carries: importing it again answers the episode it already is, so it never becomes a second run.
 */
export async function startEpisode(db: Db, principal: Principal, input: StartEpisode): Promise<{ created: boolean; body: { episode_id: string; status: 'open' | 'complete' } }> {
  const station = stationOf(principal, input.station);
  const requestHash = hashOf(input);
  const importRef = input.source === 'import' ? input.source_ref?.trim() || null : null;
  const replay = async () => {
    if (importRef) {
      const [imported] = await db.select().from(s.episode).where(and(eq(s.episode.stationId, station.id), eq(s.episode.source, 'import'), eq(s.episode.sourceRef, importRef)));
      if (imported) return { created: false, body: { episode_id: imported.id, status: imported.status } };
    }
    const [existing] = await db.select().from(s.episode).where(eq(s.episode.id, input.id));
    if (!existing) return null;
    if (existing.stationId !== station.id || existing.requestHash !== requestHash) throw new Conflict('This episode id was already used to start a different episode. Make a new id.');
    return { created: false, body: { episode_id: existing.id, status: existing.status } };
  };
  const seen = await replay();
  if (seen) return seen;

  const reasons: string[] = [];
  const task = input.task?.trim() || (await taskInUse(db, station.id))?.name;
  if (!task) reasons.push(`The episode has no task and the station "${station.name}" has no task in use. Say what the robot should do in plain words.`);
  if (input.source === 'logger') {
    const known = await stationCameras(db, station.id);
    for (const camera of input.cameras) {
      if (!known.includes(cameraKey(camera.name))) reasons.push(`The station has no camera named "${camera.name}". It has: ${known.join(', ')}.`);
    }
  }
  const names = input.cameras.map((c) => c.name);
  if (new Set(names).size !== names.length) reasons.push('Two cameras of the episode have the same name.');
  for (const n of names) if (!VIDEO_FILE.test(`videos/${n}.mp4`)) reasons.push(`The camera name "${n}" cannot be used in a file name. Use letters, digits, dot, dash and underscore.`);
  if (reasons.length || !task) throw new Refused(reasons);

  const inserted = await db
    .insert(s.episode)
    .values({
      id: input.id, stationId: station.id, task, fps: input.fps, robotType: input.robot_type ?? null, cameras: input.cameras, features: input.features,
      source: input.source, sourceRef: importRef ?? input.source_ref ?? null, model: input.model ?? null, planner: input.planner ?? null,
      startedAt: new Date(input.started_at), startedWall: input.started_at.slice(0, 19).replace('T', ' '), requestHash,
    })
    .onConflictDoNothing()
    .returning({ id: s.episode.id });
  // Two starts of one id or one import at the same moment: the second one is a replay of the first.
  if (!inserted.length) return (await replay())!;
  return { created: true, body: { episode_id: input.id, status: 'open' } };
}

async function episodeOf(db: Db, principal: Principal, id: string) {
  const [episode] = await db.select().from(s.episode).where(eq(s.episode.id, id));
  if (!episode || !principal.stations.some((x) => x.id === episode.stationId)) throw new NotFound(NO_EPISODE);
  return episode;
}

const storageKey = (episodeId: string, sha256: string, name: string) => `episodes/${episodeId}/${sha256}/${name}`;

/** Signs one upload URL per file. A file the store already holds with the same size and hash needs no upload, which is how a client resumes. */
export async function requestUploads(db: Db, principal: Principal, store: BlobStore, episodeId: string, input: UploadsRequest, now = new Date()): Promise<{ files: UploadAnswer[] }> {
  const episode = await episodeOf(db, principal, episodeId);
  const cameras = (episode.cameras as Camera[]).map((c) => c.name);
  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const f of input.files) {
    const camera = VIDEO_FILE.exec(f.name)?.[1];
    if (f.name !== FRAMES_FILE && (camera === undefined || !cameras.includes(camera))) {
      reasons.push(`"${f.name}" is not a file of this episode. It takes ${[FRAMES_FILE, ...cameras.map((c) => `videos/${c}.mp4`)].join(', ')}.`);
    }
    if (seen.has(f.name)) reasons.push(`"${f.name}" is listed twice.`);
    seen.add(f.name);
  }
  if (reasons.length) throw new Refused(reasons);

  const rows = new Map((await db.select().from(s.episodeFile).where(eq(s.episodeFile.episodeId, episodeId))).map((r) => [r.name, r]));
  const expires = new Date(now.getTime() + URL_LIFETIME_MS);
  const files: UploadAnswer[] = [];
  for (const f of input.files) {
    const row = rows.get(f.name);
    const same = row && row.sha256 === f.sha256 && row.size === f.size;
    if (same && (await store.head(row.storageKey))?.size === f.size) {
      if (!row.storedAt) await db.update(s.episodeFile).set({ storedAt: now }).where(eq(s.episodeFile.id, row.id));
      files.push({ name: f.name, stored: true });
      continue;
    }
    if (episode.status === 'complete') throw new Conflict(`The episode has ended, and "${f.name}" is not the file it ended with.`);
    const key = storageKey(episodeId, f.sha256, f.name);
    if (row && !same) await store.delete(row.storageKey);
    await db
      .insert(s.episodeFile)
      .values({ episodeId, name: f.name, size: f.size, sha256: f.sha256, contentType: f.content_type, storageKey: key })
      .onConflictDoUpdate({ target: [s.episodeFile.episodeId, s.episodeFile.name], set: { size: f.size, sha256: f.sha256, contentType: f.content_type, storageKey: key, storedAt: null } });
    const grant = await store.signPut(key, { size: f.size, sha256: f.sha256, contentType: f.content_type, expires });
    files.push({ name: f.name, url: grant.url, method: grant.method, headers: grant.headers, expires_at: grant.expiresAt.toISOString() });
  }
  return { files };
}

/** Records who drives an open episode now. A report for an episode that has ended changes nothing: its run already says who drove each frame. */
export async function reportDriver(db: Db, principal: Principal, episodeId: string, driver: EpisodeDriver): Promise<{ status: 'open' | 'complete' }> {
  const episode = await episodeOf(db, principal, episodeId);
  if (episode.status === 'open') await db.update(s.episode).set({ driver, driverAt: sql`now()` }).where(and(eq(s.episode.id, episodeId), eq(s.episode.status, 'open')));
  return { status: episode.status };
}

const KIND: Record<EpisodeDriver, SegmentKind> = { policy: 'policy', human: 'correction' };

/** The drive segments of a driver run-length list: neighbours with one driver are one segment, and empty runs are gone. */
function driveSegments(drivers: EndEpisode['manifest']['drivers']): { kind: SegmentKind; start: number; end: number }[] {
  const out: { kind: SegmentKind; start: number; end: number }[] = [];
  for (const [driver, start, length] of drivers) {
    if (!length) continue;
    const last = out.at(-1);
    if (last && last.kind === KIND[driver]) last.end = start + length;
    else out.push({ kind: KIND[driver], start, end: start + length });
  }
  return out;
}

/** The pack label of an episode: an import is one pack named after its dataset ("owner/name" of "owner/name@revision#episode"), a logger episode goes under its model. */
const modelLabel = (episode: { source: 'logger' | 'import'; sourceRef: string | null; model: string | null }) =>
  (episode.source === 'import' && episode.sourceRef?.split('#')[0].split('@')[0].trim()) || episode.model || DEFAULT_MODEL;

async function completed(db: Db, episode: { runId: string | null; check: unknown }): Promise<EndAnswer> {
  const [run] = episode.runId ? await db.select({ id: s.run.id, packId: s.run.packId, index: s.run.index }).from(s.run).where(eq(s.run.id, episode.runId)) : [];
  if (!run) throw new Conflict('The episode has ended and its run was deleted since.');
  return { status: 'complete', run: { id: run.id, pack_id: run.packId, index: run.index }, check: episode.check as EpisodeCheck };
}

/**
 * Ends an episode: checks the manifest against what is stored, then files the episode as a run with its auto-labeled first pass.
 * A refusal leaves the episode open with the failed check on it, so the Station "Check" line can say what is missing.
 */
export async function endEpisode(db: Db, principal: Principal, store: BlobStore, episodeId: string, input: EndEpisode): Promise<EndAnswer> {
  const episode = await episodeOf(db, principal, episodeId);
  if (episode.status === 'complete') return completed(db, episode);

  const rows = new Map((await db.select().from(s.episodeFile).where(eq(s.episodeFile.episodeId, episodeId))).map((r) => [r.name, r]));
  const stored = new Set<string>();
  for (const f of input.manifest.files) {
    const row = rows.get(f.name);
    if (row && row.sha256 === f.sha256 && row.size === f.size && (await store.head(row.storageKey))?.size === f.size) stored.add(f.name);
  }
  const judged = judgeEpisode({
    source: episode.source, fps: episode.fps, stationCameras: await stationCameras(db, episode.stationId),
    outcome: input.outcome, manifest: input.manifest, isStored: (f) => stored.has(f.name),
  });
  if (judged.refusals.length || !judged.outcome) {
    await db.update(s.episode).set({ check: judged.check, checkedAt: sql`now()` }).where(and(eq(s.episode.id, episodeId), eq(s.episode.status, 'open')));
    throw new Refused(judged.refusals, judged.check);
  }
  const outcome = judged.outcome;
  const { manifest } = input;
  const segs = driveSegments(manifest.drivers);
  const helped = segs.some((x) => x.kind !== 'policy');

  return db.transaction(async (tx) => {
    // One episode of a station ends at a time: run numbers and arrival numbers are then handed out in the order they commit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${episode.stationId}))`);
    const [current] = await tx.select().from(s.episode).where(eq(s.episode.id, episodeId)).for('update');
    if (current.status === 'complete') return completed(tx, current);

    const [{ companyId }] = await tx.select({ companyId: s.station.companyId }).from(s.station).where(eq(s.station.id, episode.stationId));
    const name = modelLabel(episode);
    await tx.insert(s.model).values({ companyId, name }).onConflictDoNothing();
    const [model] = await tx.select().from(s.model).where(and(eq(s.model.companyId, companyId), eq(s.model.name, name)));

    const day = episode.startedWall.slice(0, 10);
    const planner = episode.planner;
    let [pack] = await tx
      .select()
      .from(s.pack)
      .where(and(
        eq(s.pack.stationId, episode.stationId), eq(s.pack.modelId, model.id), planner ? eq(s.pack.planner, planner) : isNull(s.pack.planner),
        isNull(s.pack.plannerVersion), eq(s.pack.day, day), eq(s.pack.isExample, false),
      ));
    if (!pack) {
      // B4. A model a job trained has a "Not run yet" entry. Its first run makes that entry the model run of the day, as a run saved from the page does.
      [pack] = await tx
        .update(s.pack)
        .set({ pending: false, day, planner })
        .where(and(eq(s.pack.stationId, episode.stationId), eq(s.pack.modelId, model.id), eq(s.pack.pending, true), eq(s.pack.isExample, false)))
        .returning();
    }
    if (!pack) {
      const [{ position }] = await tx.select({ position: sql<number>`coalesce(max(${s.pack.position}), -1) + 1` }).from(s.pack).where(eq(s.pack.stationId, episode.stationId));
      [pack] = await tx.insert(s.pack).values({ stationId: episode.stationId, position, modelId: model.id, planner, day }).returning();
    }

    const tasks = await tx.select().from(s.task).where(eq(s.task.stationId, episode.stationId));
    // The run keeps the episode's own task. Only a task the station lists says how to cut it into subtasks.
    const task = tasks.find((t) => t.name === episode.task);
    const subtasks = task ? await tx.select({ id: s.subtask.id, name: s.subtask.name }).from(s.subtask).where(eq(s.subtask.taskId, task.id)).orderBy(asc(s.subtask.position)) : null;
    const reasons = new Map((await tx.select().from(s.failureReason).where(eq(s.failureReason.companyId, companyId))).map((r) => [r.name, r.id]));

    const [{ index }] = await tx.select({ index: sql<number>`coalesce(max(${s.run.index}), -1) + 1` }).from(s.run).where(eq(s.run.packId, pack.id));
    const four = fourValue(outcome, helped);
    const [run] = await tx
      .insert(s.run)
      .values({ packId: pack.id, index, outcome: four, frames: manifest.frames, startedAt: episode.startedWall, taskId: task?.id ?? null })
      .returning();
    // The outcome and the labels of an ingested run are proposals until someone confirms them in Review.
    const logged = manifest.subtasks && { runs: manifest.subtasks, names: manifest.subtask_names };
    const labels = await firstPass({ runId: run.id, frames: manifest.frames, segs, subtasks, reasons, failed: four === 'failed', logged });
    await tx.insert(s.driveSegment).values(labels.drive);
    if (labels.subtask.length) await tx.insert(s.subtaskSegment).values(labels.subtask);
    if (labels.failure.length) await tx.insert(s.failure).values(labels.failure);
    await tx.insert(s.labelProposal).values(labels.proposal);
    const corrections = [...(manifest.corrections ?? [])].sort((a, b) => a.start_frame - b.start_frame);
    if (corrections.length) {
      await tx.insert(s.runCorrection).values(
        corrections.map((c, position) => ({ runId: run.id, runFrames: manifest.frames, position, startFrame: c.start_frame, endFrame: c.end_frame, jumpDeg: c.jump_deg, flagged: c.flagged })),
      );
    }
    // The same kind marked twice on one frame is one event, as it is when a person places it twice.
    const marked = new Map((manifest.failure_events ?? []).map((x) => [`${x.kind}@${x.frame}`, x]));
    const events = sortEvents([...marked.values()].map((x) => ({ id: randomUUID(), kind: x.kind, frame: x.frame })));
    if (events.length) await tx.insert(s.failureEvent).values(events.map((x) => ({ ...x, runId: run.id, runFrames: manifest.frames })));

    await tx
      .update(s.episode)
      .set({ status: 'complete', outcome, manifest, check: judged.check, checkedAt: sql`now()`, endedAt: sql`now()`, runId: run.id, arrival: sql`nextval('episode_arrival_seq')` })
      .where(eq(s.episode.id, episodeId));
    await tx.update(s.episodeFile).set({ storedAt: sql`now()` }).where(and(eq(s.episodeFile.episodeId, episodeId), isNull(s.episodeFile.storedAt)));
    return { status: 'complete', run: { id: run.id, pack_id: pack.id, index }, check: judged.check };
  });
}

/** The last episode of a station that an end request checked, accepted or refused. */
export async function lastEpisode(db: Db, stationId: string): Promise<LastEpisode | null> {
  const [row] = await db
    .select({ id: s.episode.id, status: s.episode.status, endedAt: s.episode.endedAt, checkedAt: s.episode.checkedAt, check: s.episode.check })
    .from(s.episode)
    .where(and(eq(s.episode.stationId, stationId), isNotNull(s.episode.checkedAt)))
    .orderBy(desc(s.episode.checkedAt))
    .limit(1);
  return row ? { id: row.id, status: row.status, ended_at: row.endedAt?.toISOString() ?? null, checked_at: row.checkedAt!.toISOString(), check: row.check as EpisodeCheck } : null;
}

export const stationCheck = async (db: Db, principal: Principal, name: string) => ({ last_episode: await lastEpisode(db, stationOf(principal, name).id) });

export async function exportPacks(db: Db, principal: Principal, name: string): Promise<{ packs: V1Pack[] }> {
  const station = stationOf(principal, name);
  const packs = await db
    .select({ id: s.pack.id, model: s.model.name, planner: s.pack.planner, day: s.pack.day, batch: s.pack.batch, example: s.pack.isExample })
    .from(s.pack)
    .innerJoin(s.model, eq(s.model.id, s.pack.modelId))
    .where(eq(s.pack.stationId, station.id))
    .orderBy(asc(s.pack.position));
  const runs = packs.length
    ? await db.select({ id: s.run.id, packId: s.run.packId, index: s.run.index, outcome: s.run.outcome }).from(s.run).where(inArray(s.run.packId, packs.map((p) => p.id))).orderBy(asc(s.run.index))
    : [];
  return { packs: packs.map((p) => ({ ...p, runs: runs.filter((r) => r.packId === p.id).map(({ id, index, outcome }) => ({ id, index, outcome })) })) };
}

/** A run of one of these stations, or 404. */
async function runOf(db: Db, stationIds: readonly string[], runId: string) {
  const [row] = await db
    .select({ run: s.run, stationId: s.pack.stationId })
    .from(s.run)
    .innerJoin(s.pack, eq(s.pack.id, s.run.packId))
    .where(eq(s.run.id, runId));
  if (!row || !stationIds.includes(row.stationId)) throw new NotFound('There is no run with this id.');
  return row.run;
}

export const exportRun = async (db: Db, principal: Principal, runId: string): Promise<{ run: V1Run }> =>
  ({ run: await describeRun(db, await runOf(db, principal.stations.map((x) => x.id), runId)) });

/** A run as export and the training dataset listing describe it: its labels as Review left them. */
export async function describeRun(db: Db, run: typeof s.run.$inferSelect): Promise<V1Run> {
  const runId = run.id;
  const [episode] = await db.select().from(s.episode).where(eq(s.episode.runId, runId));
  const [task] = run.taskId ? await db.select().from(s.task).where(eq(s.task.id, run.taskId)) : [];
  const drive = await db.select().from(s.driveSegment).where(eq(s.driveSegment.runId, runId)).orderBy(asc(s.driveSegment.position));
  const subtask = await db
    .select({ label: s.subtaskSegment.label, start: s.subtaskSegment.startFrame, end: s.subtaskSegment.endFrame, source: s.subtaskSegment.source, subtask_index: s.subtask.position })
    .from(s.subtaskSegment)
    .leftJoin(s.subtask, eq(s.subtask.id, s.subtaskSegment.subtaskId))
    .where(eq(s.subtaskSegment.runId, runId))
    .orderBy(asc(s.subtaskSegment.position));
  // A failure a reviewer left on a run they then marked a success stays stored for Review's undo and is not part of the run.
  const [fail] =
    run.outcome === 'failed'
      ? await db
          .select({ frame: s.failure.frame, reason: s.failureReason.name, source: s.failure.source })
          .from(s.failure)
          .leftJoin(s.failureReason, eq(s.failureReason.id, s.failure.reasonId))
          .where(eq(s.failure.runId, runId))
      : [];
  const corrections = await db
    .select({ start_frame: s.runCorrection.startFrame, end_frame: s.runCorrection.endFrame, jump_deg: s.runCorrection.jumpDeg, flagged: s.runCorrection.flagged })
    .from(s.runCorrection)
    .where(eq(s.runCorrection.runId, runId))
    .orderBy(asc(s.runCorrection.position));
  const events = sortEvents(await db.select({ id: s.failureEvent.id, kind: s.failureEvent.kind, frame: s.failureEvent.frame }).from(s.failureEvent).where(eq(s.failureEvent.runId, runId)));
  return {
    id: run.id, pack_id: run.packId, index: run.index, name: run.name, episode_id: episode?.id ?? null,
    task: episode?.task ?? task?.name ?? null, robot_type: episode?.robotType ?? null, fps: episode?.fps ?? 30, frames: run.frames,
    started_at: run.startedAt.replace(' ', 'T'), outcome: run.outcome, episode_outcome: episode?.outcome ?? null,
    drive: drive.map((d) => ({ kind: d.kind, start: d.startFrame, end: d.endFrame })),
    subtask,
    ...(fail ? { fail } : {}),
    corrections,
    events: events.map(({ kind, frame }) => ({ kind, frame })),
  };
}

/** The stored files of a run with a signed GET URL each: the frames first, then the cameras in the order the episode declared them. */
export async function runFiles(db: Db, stationIds: readonly string[], store: () => BlobStore, runId: string, now = new Date()): Promise<{ files: V1File[]; joints?: string[] }> {
  await runOf(db, stationIds, runId);
  return storedFiles(db, store, runId, new Date(now.getTime() + URL_LIFETIME_MS));
}

/** The stored files of a run the caller is already known to own, with URLs that work until `expires`. */
export async function storedFiles(db: Db, store: () => BlobStore, runId: string, expires: Date): Promise<{ files: V1File[]; joints?: string[] }> {
  const [episode] = await db.select({ id: s.episode.id, cameras: s.episode.cameras, features: s.episode.features }).from(s.episode).where(eq(s.episode.runId, runId));
  if (!episode) return { files: [] };
  // The names the dataset gives the elements of its state vector, when it lists them.
  const names = (episode.features as Record<string, { names?: string[] | null }> | null)?.['observation.state']?.names;
  const rows = await db.select().from(s.episodeFile).where(and(eq(s.episodeFile.episodeId, episode.id), isNotNull(s.episodeFile.storedAt)));
  if (!rows.length) return { files: [] };
  const order = [FRAMES_FILE, ...(episode.cameras as Camera[]).map((c) => `videos/${c.name}.mp4`)];
  const blobs = store();
  const sorted = rows.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const files = await Promise.all(sorted.map(async (r) => ({ name: r.name, size: r.size, sha256: r.sha256, url: await blobs.signGet(r.storageKey, { expires }) })));
  return { files, ...(names?.length ? { joints: names } : {}) };
}

export const watchCursor = async (db: Db, scope: Scope): Promise<number> =>
  (await db.select({ cursor: sql<number>`coalesce(max(${s.episode.arrival}), 0)::int` }).from(s.episode).where(eq(s.episode.stationId, scope.stationId)))[0].cursor;

/** Read before the page state, so a run that arrives in between is asked for again and not missed. */
export const watchStart = async (db: Db, scope: Scope): Promise<WatchStart> => ({ cursor: await watchCursor(db, scope), last: await lastEpisode(db, scope.stationId) });

/** What a page in Watch mode asks every two seconds: the runs that arrived after `after`, and the station's last check. With nothing new this is two small queries. */
export async function watch(db: Db, scope: Scope, after: number, today: string): Promise<WatchAnswer> {
  const fresh = await db
    .select({ runId: s.episode.runId, arrival: s.episode.arrival })
    .from(s.episode)
    .where(and(eq(s.episode.stationId, scope.stationId), gt(s.episode.arrival, after), isNotNull(s.episode.runId)))
    .orderBy(asc(s.episode.arrival))
    .limit(100);
  const last = await lastEpisode(db, scope.stationId);
  if (!fresh.length) return { cursor: after, last, arrivals: [] };
  const state = await loadState(db, scope, today);
  const arrivals: Arrival[] = [];
  for (const { runId } of fresh) {
    const found = state.packs.find((p) => p.runs.some((r) => r.id === runId));
    if (!found) continue;
    const { runs, ...pack } = found;
    arrivals.push({ pack, run: runs.find((r) => r.id === runId)! });
  }
  return { cursor: fresh.at(-1)!.arrival!, last, arrivals };
}
