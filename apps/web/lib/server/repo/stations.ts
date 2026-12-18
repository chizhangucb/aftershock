import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { ARM_STALE_S, HARDWARE, TAKEOVER_REQUEST_S, canTakeOver, newTask, seedPlanner } from '../../domain';
import type { ApiStation, ApiStationResults, ArmCommand, ArmState, EpisodeDriver } from '../../contract';
import { schema, type Db } from '../db';
import { Conflict, NotFound } from '../errors';
import { DRIVER_STALE_S } from '../ingest/contract';
import type { Scope } from './state';

const s = schema;

/** A station nobody has set up yet shows these two lines where a set-up one shows its ports and streams. */
export const NEW_HARDWARE = { model: 'not set up', drive: 'Nothing detected yet. Open Setup and pick Auto detect.', log: 'No logger episode has arrived yet.' } as const;

/** An open episode older than this was abandoned by its logger, not a run in progress. */
const RECORDING_WINDOW = sql`interval '10 minutes'`;
/** An open episode `e` of the station of the outer query. */
const OPEN = sql`e.station_id = "station"."id" and e.status = 'open'`;
/** The logger of `e` said who drives a moment ago. */
const DRIVER_SAID = sql`e.driver_at > now() - make_interval(secs => ${DRIVER_STALE_S})`;
/** The arm's state while its reports are fresh. A Run screen that was closed mid-run stops reporting, and the arm then reads as idle. */
const ARM = sql<ArmState>`case when "station"."arm_state_at" > now() - make_interval(secs => ${ARM_STALE_S}) then "station"."arm_state" else 'idle' end`;
/** Take over was pressed for the station and nobody has acted on it yet. */
const REQUESTED = sql<boolean>`coalesce("station"."takeover_requested_at" > now() - make_interval(secs => ${TAKEOVER_REQUEST_S}), false)`;

/** Every station of the company, oldest first, each with what the server knows of it: whether a logger has an episode open now, who that logger says drives, and its runs. */
export async function listStations(db: Db, scope: Scope): Promise<ApiStation[]> {
  const rows = await db
    .select({
      id: s.station.id,
      name: s.station.name,
      robot: s.station.robot,
      // Written out with the table name: inside a select list drizzle renders a column of the outer table without it.
      arm: ARM,
      takeoverTarget: s.station.takeoverTarget,
      // A logger that keeps saying who drives is recording, however long ago its episode began.
      recording: sql<boolean>`exists (select 1 from "episode" e where ${OPEN} and (e.created_at > now() - ${RECORDING_WINDOW} or ${DRIVER_SAID}))`,
      driver: sql<EpisodeDriver | null>`(select e.driver from "episode" e where ${OPEN} and ${DRIVER_SAID} order by e.driver_at desc limit 1)`,
      runs: sql<number>`(select count(*)::int from "run" r join "pack" p on p.id = r.pack_id where p.station_id = "station"."id")`,
      task: sql<string | null>`(select t.name from "task" t where t.station_id = "station"."id" and t.in_use limit 1)`,
    })
    .from(s.station)
    .where(eq(s.station.companyId, scope.companyId))
    .orderBy(asc(s.station.createdAt), asc(s.station.name));
  return rows.map((r) => ({ id: r.id, name: r.name, robot: r.robot, state: r.recording ? 'recording' : 'idle', driver: r.driver, arm: r.arm, takeoverTarget: r.takeoverTarget && r.arm !== 'idle', runs: r.runs, task: r.task, current: r.id === scope.stationId }));
}

/** Makes one station the company's Take over target. The company row is locked, so two claims apply one after the other and one target is left. */
async function claimTarget(tx: Db, scope: Scope, stationId: string) {
  await tx.select({ id: s.company.id }).from(s.company).where(eq(s.company.id, scope.companyId)).for('update');
  await tx.update(s.station).set({ takeoverTarget: false }).where(and(eq(s.station.companyId, scope.companyId), eq(s.station.takeoverTarget, true), ne(s.station.id, stationId)));
  await tx.update(s.station).set({ takeoverTarget: true }).where(and(eq(s.station.companyId, scope.companyId), eq(s.station.id, stationId)));
}

/**
 * B12. What the Run screen says the arm of its station is doing, with the time it said so. An arm a person starts to drive becomes
 * the Take over target, and an arm that went idle is no target any more. The report is repeated while a run is on, and a repeat
 * claims nothing: only the start of a takeover does, so a station taken over later keeps the target. Either of the two states
 * also ends a take-over request: it was acted on, or there is nothing left to take.
 */
export async function reportArm(db: Db, scope: Scope, state: ArmState): Promise<void> {
  await db.transaction(async (tx) => {
    if (state === 'human_driving') {
      const [before] = await tx.select({ arm: ARM }).from(s.station).where(eq(s.station.id, scope.stationId));
      if (before?.arm !== 'human_driving') await claimTarget(tx, scope, scope.stationId);
    }
    await tx
      .update(s.station)
      .set({ armState: state, armStateAt: sql`now()`, ...(state === 'idle' ? { takeoverTarget: false } : {}), ...(canTakeOver(state) ? {} : { takeoverRequestedAt: null }) })
      .where(eq(s.station.id, scope.stationId));
  });
}

/**
 * B12. Picks the one station a person takes over next and leaves the request for the Run screen that drives its arm, which tells
 * its runner. Only an arm a policy holds can be picked. A press while a request is waiting keeps that request, so two presses
 * are one takeover.
 */
export async function takeOverStation(db: Db, scope: Scope, stationId: string): Promise<{ id: string; name: string }> {
  return db.transaction(async (tx) => {
    const found = (await listStations(tx, scope)).find((x) => x.id === stationId);
    if (!found) throw new NotFound('The company has no such station.');
    if (!canTakeOver(found.arm)) {
      throw new Conflict(found.arm === 'idle' ? `${found.name} is idle, so there is nothing to take over.` : `A person is already driving ${found.name}.`);
    }
    await claimTarget(tx, scope, stationId);
    await tx.update(s.station).set({ takeoverRequestedAt: sql`case when ${REQUESTED} then "station"."takeover_requested_at" else now() end` }).where(eq(s.station.id, stationId));
    return { id: found.id, name: found.name };
  });
}

/** B12. What the station list asks of the Run screen of the station this browser works on: a Take over that still waits, while a policy holds the arm. */
export async function armCommand(db: Db, scope: Scope): Promise<ArmCommand | null> {
  const [waiting] = await db
    .select({ at: s.station.takeoverRequestedAt })
    .from(s.station)
    .where(and(eq(s.station.id, scope.stationId), REQUESTED, sql`${ARM} in ('policy_running', 'needs_help')`));
  return waiting?.at ? { kind: 'takeover', id: waiting.at.toISOString() } : null;
}

/**
 * Adds a station to the company with the five hardware slots, no criteria, no connected planner and one task to rename.
 * The id comes from the client, so a retried request finds its own station and adds nothing.
 */
export async function createStation(db: Db, scope: Scope, id: string, name: string): Promise<{ applied: boolean; station: { id: string; name: string } }> {
  return db.transaction(async (tx) => {
    const [mine] = await tx.select({ id: s.station.id, name: s.station.name, companyId: s.station.companyId }).from(s.station).where(eq(s.station.id, id));
    if (mine) {
      if (mine.companyId !== scope.companyId || mine.name !== name) throw new Conflict('This station id is already in use.');
      return { applied: false, station: { id: mine.id, name: mine.name } };
    }
    const [taken] = await tx.select({ id: s.station.id }).from(s.station).where(and(eq(s.station.companyId, scope.companyId), eq(s.station.name, name)));
    if (taken) throw new Conflict(`A station named ${name} already exists. Pick another name.`);
    await tx.insert(s.station).values({ id, companyId: scope.companyId, name, rules: 'none' });
    await tx.insert(s.hardware).values(
      HARDWARE.map((c, position) => ({
        stationId: id, position, title: c.title, model: c.arm ? c.model : NEW_HARDWARE.model, img: c.arm ? c.img : '', isArm: c.arm,
        driveDetail: NEW_HARDWARE.drive, logDetail: NEW_HARDWARE.log, camera: /images\.(\w+)/.exec(c.log)?.[1] ?? null,
      })),
    );
    await tx.insert(s.plannerLlm).values(seedPlanner().llm.map((m, position) => ({ stationId: id, position, name: m.name, cost: m.cost, connected: false })));
    const first = newTask();
    const [task] = await tx.insert(s.task).values({ stationId: id, position: 0, name: first.name, inUse: true, demo: first.demo }).returning();
    await tx.insert(s.subtask).values(first.subtasks.map((x, position) => ({ taskId: task.id, position, name: x.name, description: x.desc })));
    return { applied: true, station: { id, name } };
  });
}

/**
 * B12. What every model and planner did at every station of the company, as outcome counts, oldest station first.
 * Example model runs hold generated runs and are left out, as they are from every comparison.
 */
export async function stationResults(db: Db, scope: Scope): Promise<ApiStationResults[]> {
  const count = (where: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${where}))::int`;
  const taken = sql`exists (select 1 from "drive_segment" d where d.run_id = r.id and d.kind <> 'policy')`;
  const found = await db.execute(sql`
    select st.id as "stationId", st.name as station, m.name as model, p.planner, p.planner_version as "plannerVersion",
           ${count(sql`r.outcome = 'autonomous_success'`)} as autonomous, ${count(sql`r.outcome = 'completed_with_help'`)} as helped,
           ${count(sql`r.outcome = 'failed'`)} as failed, ${count(sql`r.outcome = 'aborted'`)} as aborted,
           ${count(sql`r.outcome = 'completed_with_help' or (r.outcome = 'failed' and ${taken})`)} as intervened,
           ${count(sql`exists (select 1 from "episode" e where e.run_id = r.id and e.source_ref like 'REPLAY%')`)} as replays
    from "station" st
    join "pack" p on p.station_id = st.id and not p.is_example and not p.pending
    join "model" m on m.id = p.model_id
    join "run" r on r.pack_id = p.id
    where st.company_id = ${scope.companyId}
    group by st.id, st.name, st.created_at, m.name, p.planner, p.planner_version
    order by st.created_at, st.name, m.name, p.planner nulls first, p.planner_version nulls first`);
  return (found.rows as unknown as Omit<ApiStationResults, 'current'>[]).map((row) => ({ ...row, current: row.stationId === scope.stationId }));
}
