// The Review pro reads: which runs are labelled, how far a detector agrees with them, which episodes look off.
// Written as SQL with explicit aliases, because each one correlates a subquery to the run `r`.
import { and, eq, sql, type SQL } from 'drizzle-orm';
import {
  AGREEMENT_TOLERANCE_S, DEFAULT_DETECTOR, agreement, detectorById, flagEpisodes, isSuspect,
  type Boundary, type ComparedRun, type EpisodeFlag, type QualityStats, type SubtaskAgreement,
} from '../../domain';
import type { OutcomeCounts, RunOutcome } from '../../contract';
import { schema, type Db } from '../db';
import { NotFound } from '../errors';
import { claimMutation } from './station';
import type { Scope } from './state';

const s = schema;

/**
 * A run `r` is labelled when a person stands behind its outcome and behind every label it has.
 * A failure marker counts only while the run is failed: the marker of a run flipped back to success is not shown.
 */
export const LABELLED = sql.raw(`(r.outcome_confirmed
  and not exists (select 1 from subtask_segment x where x.run_id = r.id and not x.confirmed)
  and (r.outcome <> 'failed' or not exists (select 1 from failure f where f.run_id = r.id and not f.confirmed)))`);

const rows = async <T>(db: Db, query: SQL) => (await db.execute(query)).rows as T[];

async function packOf(db: Db, scope: Scope, packId: string) {
  const [pack] = await db.select({ id: s.pack.id, isExample: s.pack.isExample }).from(s.pack).where(and(eq(s.pack.id, packId), eq(s.pack.stationId, scope.stationId)));
  if (!pack) throw new NotFound('no such model run');
  return pack;
}

/** One named pack, or every pack that is not an example: sample packs stay out of anything counted across packs. */
const inPacks = async (db: Db, scope: Scope, packId?: string) => (packId ? sql`p.id = ${(await packOf(db, scope, packId)).id}` : sql`not p.is_example`);

export async function labelledIds(db: Db, runIds: readonly string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set();
  return new Set((await rows<{ id: string }>(db, sql`select r.id from run r where r.id in ${[...runIds]} and ${LABELLED}`)).map((r) => r.id));
}

/** B15. The filter chip counts of one pack, or of every pack of the station in list order. */
export async function outcomeCounts(db: Db, scope: Scope, packId?: string): Promise<OutcomeCounts[]> {
  const only = packId ? sql`and p.id = ${(await packOf(db, scope, packId)).id}` : sql``;
  const count = (outcome: RunOutcome) => sql`(count(*) filter (where r.outcome = ${outcome}))::int`;
  return rows<OutcomeCounts>(db, sql`
    select p.id as "packId", count(r.id)::int as "all", ${count('autonomous_success')} as autonomous, ${count('completed_with_help')} as helped,
           ${count('failed')} as failed, ${count('aborted')} as aborted
    from pack p left join run r on r.pack_id = p.id
    where p.station_id = ${scope.stationId} ${only}
    group by p.id, p.position order by p.position`);
}

export interface NextUnlabelled {
  /** The most recent run that is not labelled yet; null when every run is. */
  runId: string | null;
  packId: string | null;
  index: number | null;
  /** How many runs are not labelled yet, the one named included. */
  remaining: number;
}

/** B3. Where Review opens: the newest unlabelled run of one pack, or of every pack that is not an example. */
export async function nextUnlabelled(db: Db, scope: Scope, packId?: string): Promise<NextUnlabelled> {
  const packs = await inPacks(db, scope, packId);
  const from = sql`from run r join pack p on p.id = r.pack_id where p.station_id = ${scope.stationId} and ${packs} and not ${LABELLED}`;
  const [next] = await rows<{ id: string; pack_id: string; index: number }>(db, sql`select r.id, r.pack_id, r.index ${from} order by r.started_at desc, r.index desc, r.id limit 1`);
  const [{ n }] = await rows<{ n: number }>(db, sql`select count(*)::int as n ${from}`);
  return { runId: next?.id ?? null, packId: next?.pack_id ?? null, index: next?.index ?? null, remaining: n };
}

/** The labelled runs that have a proposal of this detector, each with the proposal and the labels it has now. */
async function comparedRuns(db: Db, scope: Scope, detector: string, packId?: string): Promise<ComparedRun[]> {
  const packs = await inPacks(db, scope, packId);
  const found = await rows<{ id: string; fps: number; proposed: Boundary[] | null; human: Boundary[] }>(db, sql`
    select r.id, coalesce(e.fps, 30)::float8 as fps, lp.proposal->'boundaries' as proposed,
           (select coalesce(jsonb_agg(jsonb_build_object('label', x.label, 'subtaskId', x.subtask_id, 'start', x.start_frame, 'end', x.end_frame) order by x.position), '[]'::jsonb)
            from subtask_segment x where x.run_id = r.id) as human
    from run r
    join pack p on p.id = r.pack_id
    join label_proposal lp on lp.run_id = r.id and lp.detector = ${detector}
    left join episode e on e.run_id = r.id
    where p.station_id = ${scope.stationId} and ${packs} and ${LABELLED}
    order by p.position, r.index`);
  return found.map((r) => ({ id: r.id, fps: r.fps, proposed: r.proposed ?? [], human: r.human }));
}

export interface ReviewAgreement {
  detector: string;
  toleranceS: number;
  /** How many labelled runs were compared. */
  runs: number;
  /** One entry per subtask of the task in use, in order. */
  agreement: SubtaskAgreement[];
  /** Ids of the labelled runs where the detector and the labels disagree by more than the tolerance. */
  suspects: string[];
}

/** B7. The real agreement number, and the suspect-label filter, over the labelled runs of one pack or of every pack that is not an example. */
export async function reviewAgreement(db: Db, scope: Scope, packId?: string, detector: string = DEFAULT_DETECTOR): Promise<ReviewAgreement> {
  detectorById(detector);
  const runs = await comparedRuns(db, scope, detector, packId);
  const subtasks = await rows<{ id: string; name: string }>(db, sql`
    select st.id, st.name from subtask st join task t on t.id = st.task_id where t.station_id = ${scope.stationId} and t.in_use order by st.position`);
  return {
    detector, toleranceS: AGREEMENT_TOLERANCE_S, runs: runs.length,
    agreement: agreement(runs, subtasks),
    suspects: runs.filter((r) => isSuspect(r)).map((r) => r.id),
  };
}

export interface FlaggedRun {
  packId: string;
  runId: string;
  index: number;
  flags: EpisodeFlag[];
  excluded: boolean;
}

/** B3. The flagged episodes of one pack, or of every pack, each pack judged against its own runs. */
export async function flaggedRuns(db: Db, scope: Scope, packId?: string): Promise<FlaggedRun[]> {
  const only = packId ? sql`and p.id = ${(await packOf(db, scope, packId)).id}` : sql``;
  const found = await rows<{ pack_id: string; id: string; index: number; frames: number; excluded: boolean; stats: QualityStats | null }>(db, sql`
    select r.pack_id, r.id, r.index, r.frames, r.excluded, e.manifest->'quality_stats' as stats
    from run r join pack p on p.id = r.pack_id left join episode e on e.run_id = r.id
    where p.station_id = ${scope.stationId} ${only}
    order by p.position, r.index`);
  const byPack = Map.groupBy(found, (r) => r.pack_id);
  return [...byPack.values()].flatMap((runs) => {
    const flags = flagEpisodes(runs);
    return runs.flatMap((r) => (flags.has(r.id) ? [{ packId: r.pack_id, runId: r.id, index: r.index, flags: flags.get(r.id)!, excluded: r.excluded }] : []));
  });
}

export interface OutcomeOverride {
  from: RunOutcome;
  to: RunOutcome;
  at: string;
  by: string;
}

/** B15. Every change of the run's outcome made by hand, oldest first. */
export async function outcomeOverrides(db: Db, scope: Scope, runId: string): Promise<OutcomeOverride[]> {
  const [run] = await rows<{ id: string }>(db, sql`select r.id from run r join pack p on p.id = r.pack_id where r.id = ${runId} and p.station_id = ${scope.stationId}`);
  if (!run) throw new NotFound('no such run');
  const found = await db.select().from(s.outcomeOverride).where(eq(s.outcomeOverride.runId, runId)).orderBy(s.outcomeOverride.at, s.outcomeOverride.id);
  return found.map((o) => ({ from: o.fromOutcome, to: o.toOutcome, at: o.at.toISOString(), by: o.by }));
}

export interface TrainOptions {
  /** B16. Whether a pack takes the recovery part of each rescue. */
  includeRecovery: boolean;
  /** The picked rescued runs that are not excluded, and their human-driven frames by kind. */
  rescues: number;
  recoveryFrames: number;
  correctionFrames: number;
  /** The rescue frames a pack built now would hold: the correction frames, plus the recovery frames when included. */
  frames: number;
}

export async function trainOptions(db: Db, scope: Scope): Promise<TrainOptions> {
  const [{ include }] = await rows<{ include: boolean }>(db, sql`select train_include_recovery as include from station where id = ${scope.stationId}`);
  const [n] = await rows<{ rescues: number; recovery: number; correction: number }>(db, sql`
    select count(distinct r.id)::int as rescues,
           coalesce(sum(d.end_frame - d.start_frame) filter (where d.kind = 'recovery'), 0)::int as recovery,
           coalesce(sum(d.end_frame - d.start_frame) filter (where d.kind = 'correction'), 0)::int as correction
    from run r join pack p on p.id = r.pack_id join drive_segment d on d.run_id = r.id and d.kind <> 'policy'
    where p.station_id = ${scope.stationId} and not p.pending and r.train_selected and not r.excluded`);
  return { includeRecovery: include, rescues: n.rescues, recoveryFrames: n.recovery, correctionFrames: n.correction, frames: n.correction + (include ? n.recovery : 0) };
}

export async function setTrainOptions(db: Db, scope: Scope, id: string, input: { includeRecovery: boolean }): Promise<{ applied: boolean } & TrainOptions> {
  return db.transaction(async (tx) => {
    const applied = await claimMutation(tx, scope, id, 'train/options');
    if (applied) await tx.update(s.station).set({ trainIncludeRecovery: input.includeRecovery }).where(eq(s.station.id, scope.stationId));
    return { applied, ...(await trainOptions(tx, scope)) };
  });
}
