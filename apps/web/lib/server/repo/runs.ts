import { and, asc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { runPack, type Pack } from '../../domain';
import { RUN_OUTCOMES, kindOfDriver, outcomeFromLook, type ApiRun, type PersistedState, type RunOutcome, type SegmentKind } from '../../contract';
import type { saveRunRequest } from '../contract';
import { schema, type Db } from '../db';
import { NotFound, Unprocessable } from '../errors';
import { firstPass } from '../first-pass';
import { claimMutation } from './station';
import { loadState, localToday, type Scope } from './state';

const s = schema;

type SaveRun = z.infer<typeof saveRunRequest>;

export interface SavedRun {
  applied: boolean;
  /** Index of the pack the run landed in, in `state.packs`. */
  pack: number;
  run: ApiRun;
  state: PersistedState;
}

const isOutcome = (x: string): x is RunOutcome => (RUN_OUTCOMES as readonly string[]).includes(x);
const toKind = (x: SaveRun['segs'][number][0]): SegmentKind => (x === 'b' || x === 'e' ? kindOfDriver(x) : x);

/**
 * Files a finished run into the pack of the model + planner pair that ran it, picked by the T1 store's runPack rule,
 * and writes its auto-labeled first pass.
 */
export async function saveRun(db: Db, scope: Scope, input: SaveRun): Promise<SavedRun> {
  const today = input.date ?? localToday();
  return db.transaction(async (tx) => {
    const done = async (applied: boolean, runId: string): Promise<SavedRun> => {
      const state = await loadState(tx, scope, today);
      const pack = state.packs.findIndex((p) => p.runs.some((r) => r.id === runId));
      return { applied, pack, run: state.packs[pack].runs.find((r) => r.id === runId)!, state };
    };
    const mutation = and(eq(s.clientMutation.companyId, scope.companyId), eq(s.clientMutation.id, input.id));
    if (!(await claimMutation(tx, scope, input.id, 'run/save'))) {
      const [seen] = await tx.select({ result: s.clientMutation.result }).from(s.clientMutation).where(mutation);
      return done(false, (seen.result as { runId: string }).runId);
    }

    const segs = input.segs.filter((x) => x[2] > 0).map(([kind, start, length]) => ({ kind: toKind(kind), start, end: start + length }));
    // A run ended the moment it began has no frames and so no segments.
    const contiguous = segs.every((x, i) => x.start === (i ? segs[i - 1].end : 0)) && (segs.at(-1)?.end ?? 0) === input.frames;
    if (!contiguous) throw new Unprocessable('the drive segments must cover the run from frame 0 to its last frame with no gap');
    const helped = segs.some((x) => x.kind !== 'policy');
    const outcome = isOutcome(input.outcome) ? input.outcome : outcomeFromLook(input.outcome, helped);

    const [model] = await tx.select().from(s.model).where(and(eq(s.model.companyId, scope.companyId), eq(s.model.name, input.model)));
    if (!model) throw new NotFound(`no model named "${input.model}"`);

    const before = await loadState(tx, scope, today);
    // runPack only reads the pack headers, and adds or un-pends a pack in place.
    const packs: Pack[] = before.packs.map((p) => ({ ...p, runs: [] }));
    const current = Math.max(0, before.packs.findIndex((p) => p.id === input.currentPackId));
    const target = runPack(packs, current, input.model, input.planner);

    let packId = before.packs[target]?.id;
    if (!packId) {
      const [{ position }] = await tx.select({ position: sql<number>`coalesce(max(${s.pack.position}), -1) + 1` }).from(s.pack).where(eq(s.pack.stationId, scope.stationId));
      const [row] = await tx.insert(s.pack).values({ stationId: scope.stationId, position, modelId: model.id, planner: input.planner || null, day: today }).returning();
      packId = row.id;
    } else if (before.packs[target].pending) {
      await tx.update(s.pack).set({ pending: false, day: today }).where(eq(s.pack.id, packId));
    }

    // Two saves into one pack at once would pick the same index; take a lock per pack first.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${packId}))`);
    const [{ index }] = await tx.select({ index: sql<number>`coalesce(max(${s.run.index}), -1) + 1` }).from(s.run).where(eq(s.run.packId, packId));
    const [task] = await tx.select().from(s.task).where(and(eq(s.task.stationId, scope.stationId), eq(s.task.inUse, true)));
    const subtasks = task ? await tx.select({ id: s.subtask.id, name: s.subtask.name }).from(s.subtask).where(eq(s.subtask.taskId, task.id)).orderBy(asc(s.subtask.position)) : [];
    const reasons = new Map((await tx.select().from(s.failureReason).where(eq(s.failureReason.companyId, scope.companyId))).map((r) => [r.name, r.id]));

    const [row] = await tx
      .insert(s.run)
      // A person pressed Success or Fail on the Run screen, so the outcome is theirs; the labels are still the detector's proposal.
      .values({ packId, index, outcome, outcomeSource: 'human', outcomeConfirmed: true, frames: input.frames, startedAt: `${today} ${input.clock}:00`, taskId: task?.id ?? null })
      .returning();
    const labels = await firstPass({ runId: row.id, frames: input.frames, segs, subtasks, reasons, failed: outcome === 'failed' });
    if (labels.drive.length) await tx.insert(s.driveSegment).values(labels.drive);
    if (labels.subtask.length) await tx.insert(s.subtaskSegment).values(labels.subtask);
    if (labels.failure.length) await tx.insert(s.failure).values(labels.failure);
    await tx.insert(s.labelProposal).values(labels.proposal);

    await tx.update(s.clientMutation).set({ result: { runId: row.id } }).where(mutation);
    return done(true, row.id);
  });
}
