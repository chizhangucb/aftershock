import { and, asc, eq, sql } from 'drizzle-orm';
import type { RunOutcome } from '../contract';
import { schema, type Db } from './db';
import { firstPass, type LoggedSegment } from './first-pass';
import { findScope } from './repo/state';

const s = schema;

export const PERF_MODEL = 'perf-200';
export const PERF_RUNS = 200;
const PERF_DAY = '2026-11-10';

/** mulberry32: a small seeded generator, so the pack is the same rows on every machine. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PerfRun {
  index: number;
  frames: number;
  outcome: RunOutcome;
  /** HH:MM on the pack's day, one run a minute from 09:00. */
  clock: string;
  segs: LoggedSegment[];
  /** Three in four are labelled; the rest are proposals, so "next unlabelled" and the suspect filter have work. */
  confirmed: boolean;
  quality: number | null;
}

/** The 200 runs of the performance pack: about a quarter rescued, all four outcomes, lengths from 8 to 40 seconds. */
export function perfRuns(count = PERF_RUNS): PerfRun[] {
  const next = random(20261113);
  return Array.from({ length: count }, (_, index): PerfRun => {
    const frames = 240 + Math.floor(next() * 961);
    const rescued = next() < 0.25;
    const takeover = Math.floor(frames * (0.3 + next() * 0.5));
    const roll = next();
    const outcome: RunOutcome = rescued ? (roll < 0.6 ? 'failed' : roll < 0.9 ? 'completed_with_help' : 'aborted') : roll < 0.85 ? 'autonomous_success' : 'failed';
    const minute = 9 * 60 + index;
    return {
      index, frames, outcome,
      clock: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
      segs: rescued ? [{ kind: 'policy', start: 0, end: takeover }, { kind: 'correction', start: takeover, end: frames }] : [{ kind: 'policy', start: 0, end: frames }],
      confirmed: index % 4 !== 3,
      quality: index % 5 === 0 ? 1 + ((index / 5) % 5) : null,
    };
  });
}

/**
 * Adds one pack of 200 deterministic runs to the seeded account, for the virtualized run list and its performance test.
 * It is its own command (pnpm --filter @aftershock/db seed:perf) and never part of the normal seed. A second call changes nothing.
 */
export async function seedPerfPack(db: Db): Promise<{ seeded: boolean; packId: string }> {
  return db.transaction(async (tx) => {
    const scope = await findScope(tx);
    if (!scope) throw new Error('The database has no account yet. Run pnpm db:seed first.');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PERF_MODEL}))`);
    const [existing] = await tx
      .select({ id: s.pack.id })
      .from(s.pack)
      .innerJoin(s.model, eq(s.model.id, s.pack.modelId))
      .where(and(eq(s.pack.stationId, scope.stationId), eq(s.model.name, PERF_MODEL)));
    if (existing) return { seeded: false, packId: existing.id };

    const [model] = await tx.insert(s.model).values({ companyId: scope.companyId, name: PERF_MODEL }).returning();
    const [{ position }] = await tx.select({ position: sql<number>`coalesce(max(${s.pack.position}), -1) + 1` }).from(s.pack).where(eq(s.pack.stationId, scope.stationId));
    const [pack] = await tx.insert(s.pack).values({ stationId: scope.stationId, position, modelId: model.id, day: PERF_DAY, batch: 'perf' }).returning();

    const [task] = await tx.select().from(s.task).where(and(eq(s.task.stationId, scope.stationId), eq(s.task.inUse, true)));
    const subtasks = task ? await tx.select({ id: s.subtask.id, name: s.subtask.name }).from(s.subtask).where(eq(s.subtask.taskId, task.id)).orderBy(asc(s.subtask.position)) : [];
    const reasons = new Map((await tx.select().from(s.failureReason).where(eq(s.failureReason.companyId, scope.companyId))).map((r) => [r.name, r.id]));

    const runs = perfRuns();
    const rows = await tx
      .insert(s.run)
      .values(runs.map((r) => ({
        packId: pack.id, index: r.index, outcome: r.outcome, outcomeConfirmed: r.confirmed, quality: r.quality, frames: r.frames,
        startedAt: `${PERF_DAY} ${r.clock}:00`, taskId: task?.id ?? null,
      })))
      .returning({ id: s.run.id, index: s.run.index });
    const idOf = new Map(rows.map((r) => [r.index, r.id]));
    // Auto-labeled by the rules detector, like every other run.
    const labels = await Promise.all(runs.map((r) => firstPass({ runId: idOf.get(r.index)!, frames: r.frames, segs: r.segs, subtasks, reasons, confirmed: r.confirmed, failed: r.outcome === 'failed' })));
    await tx.insert(s.driveSegment).values(labels.flatMap((l) => l.drive));
    if (subtasks.length) await tx.insert(s.subtaskSegment).values(labels.flatMap((l) => l.subtask));
    const failures = labels.flatMap((l) => l.failure);
    if (failures.length) await tx.insert(s.failure).values(failures);
    await tx.insert(s.labelProposal).values(labels.map((l) => l.proposal));
    return { seeded: true, packId: pack.id };
  });
}
