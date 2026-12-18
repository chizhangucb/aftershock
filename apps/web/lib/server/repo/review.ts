import { createHash, randomUUID } from 'node:crypto';
import { and, asc, between, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { outcomeFromLook, type ApiRun, type RunOutcome } from '../../contract';
import type { ApplyRange, BulkEdit, ReviewEdit } from '../contract';
import { schema, type Db } from '../db';
import { Conflict, NotFound, Unprocessable } from '../errors';
import { sortEvents } from '../../domain';
import { EditError, applyEdit, restoredDoc, type RunDoc } from '../run-doc';
import { appendSubtask, claimMutation } from './station';
import { loadRuns, type Scope } from './state';

const s = schema;
type RunRow = typeof s.run.$inferSelect;

/** Who a hand override is logged under, until accounts exist. */
const OVERRIDE_BY = 'gate-user';

const runOf = (tx: Db, scope: Scope, runId: string) =>
  tx
    .select({ run: s.run })
    .from(s.run)
    .innerJoin(s.pack, eq(s.pack.id, s.run.packId))
    .where(and(eq(s.run.id, runId), eq(s.pack.stationId, scope.stationId)));

/** Locks the run for the transaction, so two edits of one run apply one after the other. */
async function lockRun(tx: Db, scope: Scope, runId: string) {
  const [row] = await runOf(tx, scope, runId).for('update', { of: s.run });
  if (!row) throw new NotFound('no such run');
  return row.run;
}

async function readDoc(tx: Db, run: RunRow): Promise<RunDoc> {
  const drive = await tx.select().from(s.driveSegment).where(eq(s.driveSegment.runId, run.id)).orderBy(asc(s.driveSegment.position));
  const subtask = await tx.select().from(s.subtaskSegment).where(eq(s.subtaskSegment.runId, run.id)).orderBy(asc(s.subtaskSegment.position));
  const [failure] = await tx.select().from(s.failure).where(eq(s.failure.runId, run.id));
  return {
    name: run.name,
    outcome: run.outcome,
    outcomeSource: run.outcomeSource,
    outcomeConfirmed: run.outcomeConfirmed,
    quality: run.quality,
    excluded: run.excluded,
    drive: drive.map((d) => ({ id: d.id, kind: d.kind, start: d.startFrame, end: d.endFrame })),
    subtask: subtask.map((x) => ({ id: x.id, label: x.label, subtaskId: x.subtaskId, start: x.startFrame, end: x.endFrame, source: x.source, confirmed: x.confirmed })),
    failure: failure ? { frame: failure.frame, reasonId: failure.reasonId, source: failure.source, confirmed: failure.confirmed } : null,
    events: sortEvents((await tx.select().from(s.failureEvent).where(eq(s.failureEvent.runId, run.id))).map((x) => ({ id: x.id, kind: x.kind, frame: x.frame }))),
  };
}

/**
 * Replaces the run's label rows with the doc's. Rows keep their ids, so writing an earlier doc back restores the earlier rows exactly.
 * This is the one place a person's edit, undo or redo reaches the run, so it is also where a changed outcome is logged (B15).
 */
async function writeDoc(tx: Db, run: { id: string; frames: number }, before: RunDoc, doc: RunDoc): Promise<void> {
  const key = { runId: run.id, runFrames: run.frames };
  await tx
    .update(s.run)
    .set({ name: doc.name, outcome: doc.outcome, outcomeSource: doc.outcomeSource, outcomeConfirmed: doc.outcomeConfirmed, quality: doc.quality, excluded: doc.excluded })
    .where(eq(s.run.id, run.id));
  if (before.outcome !== doc.outcome) await tx.insert(s.outcomeOverride).values({ runId: run.id, fromOutcome: before.outcome, toOutcome: doc.outcome, by: OVERRIDE_BY });
  await tx.delete(s.driveSegment).where(eq(s.driveSegment.runId, run.id));
  await tx.delete(s.subtaskSegment).where(eq(s.subtaskSegment.runId, run.id));
  await tx.delete(s.failure).where(eq(s.failure.runId, run.id));
  if (doc.drive.length) {
    await tx.insert(s.driveSegment).values(doc.drive.map((d, position) => ({ ...key, id: d.id, position, kind: d.kind, startFrame: d.start, endFrame: d.end })));
  }
  if (doc.subtask.length) {
    await tx.insert(s.subtaskSegment).values(
      doc.subtask.map((x, position) => ({ ...key, id: x.id, position, label: x.label, subtaskId: x.subtaskId, startFrame: x.start, endFrame: x.end, source: x.source, confirmed: x.confirmed })),
    );
  }
  if (doc.failure) await tx.insert(s.failure).values({ ...key, frame: doc.failure.frame, reasonId: doc.failure.reasonId, source: doc.failure.source, confirmed: doc.failure.confirmed });
  if (JSON.stringify(before.events) !== JSON.stringify(doc.events)) {
    await tx.delete(s.failureEvent).where(eq(s.failureEvent.runId, run.id));
    if (doc.events.length) await tx.insert(s.failureEvent).values(doc.events.map((x) => ({ ...key, id: x.id, kind: x.kind, frame: x.frame })));
  }
}

async function activeSubtasks(tx: Db, scope: Scope) {
  const [task] = await tx.select().from(s.task).where(and(eq(s.task.stationId, scope.stationId), eq(s.task.inUse, true)));
  if (!task) return { taskId: null, subtasks: [] };
  const subtasks = await tx.select({ id: s.subtask.id, name: s.subtask.name }).from(s.subtask).where(eq(s.subtask.taskId, task.id)).orderBy(asc(s.subtask.position));
  return { taskId: task.id, subtasks };
}

const reasonsOf = (tx: Db, scope: Scope) =>
  tx.select({ id: s.failureReason.id, name: s.failureReason.name }).from(s.failureReason).where(eq(s.failureReason.companyId, scope.companyId)).orderBy(asc(s.failureReason.position));

async function ensureReason(tx: Db, scope: Scope, name: string) {
  await tx
    .insert(s.failureReason)
    .values({ companyId: scope.companyId, name, position: sql`(select coalesce(max(position), -1) + 1 from failure_reason where company_id = ${scope.companyId})` })
    .onConflictDoNothing({ target: [s.failureReason.companyId, s.failureReason.name] });
}

export interface RunState {
  run: ApiRun;
  /** Edits that undo can still revert. */
  undoDepth: number;
  /** Undone edits that redo can still apply again. A new edit empties this. */
  redoDepth: number;
}

export interface RunView extends RunState {
  ftypes: string[];
  /** Subtask names of the task in use; a relabel with a new name adds one. */
  subtasks: string[];
}

/** An undone edit is redoable until a newer edit discards it; one undone before redo existed kept no labels to write back. */
const redoable = and(isNotNull(s.editLog.undoneAt), isNull(s.editLog.discardedAt), isNotNull(s.editLog.forward));

async function runStates(tx: Db, runIds: readonly string[]): Promise<RunState[]> {
  if (!runIds.length) return [];
  const found = await tx.select().from(s.run).where(inArray(s.run.id, [...runIds]));
  const runs = await loadRuns(tx, found);
  const depths = await tx
    .select({
      runId: s.editLog.runId,
      undo: sql<number>`(count(*) filter (where ${s.editLog.undoneAt} is null))::int`,
      redo: sql<number>`(count(*) filter (where ${s.editLog.undoneAt} is not null and ${s.editLog.discardedAt} is null and ${s.editLog.forward} is not null))::int`,
    })
    .from(s.editLog)
    .where(inArray(s.editLog.runId, [...runIds]))
    .groupBy(s.editLog.runId);
  const depth = new Map(depths.map((d) => [d.runId, d]));
  return runIds.map((id) => ({ run: runs.get(id)!, undoDepth: depth.get(id)?.undo ?? 0, redoDepth: depth.get(id)?.redo ?? 0 }));
}

async function view(tx: Db, scope: Scope, runId: string): Promise<RunView> {
  const [state] = await runStates(tx, [runId]);
  return { ...state, ftypes: (await reasonsOf(tx, scope)).map((r) => r.name), subtasks: (await activeSubtasks(tx, scope)).subtasks.map((x) => x.name) };
}

export async function getRun(db: Db, scope: Scope, runId: string): Promise<RunView> {
  const [row] = await runOf(db, scope, runId);
  if (!row) throw new NotFound('no such run');
  return view(db, scope, runId);
}

/**
 * One edit of one locked run: applies it, logs the run's earlier labels as its inverse, and discards what redo still held.
 * False when the edit id was seen before or the edit changes nothing.
 */
async function applyToRun(tx: Db, scope: Scope, run: RunRow, editId: string, edit: ReviewEdit): Promise<boolean> {
  const [seen] = await tx.select({ runId: s.editLog.runId }).from(s.editLog).where(eq(s.editLog.editId, editId));
  if (seen) {
    if (seen.runId !== run.id) throw new Conflict('this edit id was used on another run');
    return false;
  }

  if (edit.type === 'add_failure_event') {
    const [placed] = await tx.select({ runId: s.failureEvent.runId }).from(s.failureEvent).where(eq(s.failureEvent.id, edit.eventId));
    if (placed && placed.runId !== run.id) throw new Conflict('this failure event id was used on another run');
  }
  if (edit.type === 'add_reason' || edit.type === 'set_failure_reason') await ensureReason(tx, scope, edit.type === 'add_reason' ? edit.name : edit.reason);
  let { taskId, subtasks } = await activeSubtasks(tx, scope);
  // A name typed in the editor becomes a subtask of the task in use.
  if (edit.type === 'relabel_subtask_segment' && taskId && !subtasks.some((x) => x.name === edit.label)) {
    await appendSubtask(tx, taskId, edit.label, '');
    ({ taskId, subtasks } = await activeSubtasks(tx, scope));
  }

  const before = await readDoc(tx, run);
  let after: RunDoc | null;
  try {
    after = applyEdit(before, edit, { index: run.index, frames: run.frames, subtasks, reasons: await reasonsOf(tx, scope), newId: randomUUID });
  } catch (error) {
    if (error instanceof EditError) throw new Unprocessable(error.message);
    throw error;
  }
  if (!after) return edit.type === 'add_reason';
  await writeDoc(tx, run, before, after);
  await tx.insert(s.editLog).values({ runId: run.id, editId, edit, inverse: before });
  await tx.update(s.editLog).set({ discardedAt: sql`now()` }).where(and(eq(s.editLog.runId, run.id), isNotNull(s.editLog.undoneAt), isNull(s.editLog.discardedAt)));
  return true;
}

/** Applies one typed edit in one transaction. A replayed edit id changes nothing. */
export async function applyReviewEdit(db: Db, scope: Scope, runId: string, editId: string, edit: ReviewEdit): Promise<{ applied: boolean } & RunView> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, scope, runId);
    const applied = await applyToRun(tx, scope, run, editId, edit);
    return { applied, ...(await view(tx, scope, runId)) };
  });
}

/** A logged doc may name a subtask or reason removed since; it cannot be linked again, but its label and marker still come back. */
async function relinked(tx: Db, doc: RunDoc): Promise<RunDoc> {
  const subtaskIds = doc.subtask.flatMap((x) => (x.subtaskId ? [x.subtaskId] : []));
  const alive = new Set(subtaskIds.length ? (await tx.select({ id: s.subtask.id }).from(s.subtask).where(inArray(s.subtask.id, subtaskIds))).map((x) => x.id) : []);
  doc.subtask.forEach((x) => {
    if (x.subtaskId && !alive.has(x.subtaskId)) x.subtaskId = null;
  });
  if (doc.failure?.reasonId) {
    const [reason] = await tx.select({ id: s.failureReason.id }).from(s.failureReason).where(eq(s.failureReason.id, doc.failure.reasonId));
    if (!reason) doc.failure.reasonId = null;
  }
  return doc;
}

/** Reverts the newest edit of the run that is not yet undone, and keeps the labels it replaces for redo. A replayed undo id changes nothing. */
export async function undoReviewEdit(db: Db, scope: Scope, runId: string, undoId: string): Promise<{ applied: boolean } & RunView> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, scope, runId);
    // The claim outlives a later redo, which clears the row's undo id.
    if (!(await claimMutation(tx, scope, undoId, 'review/undo'))) return { applied: false, ...(await view(tx, scope, runId)) };

    const [last] = await tx.select().from(s.editLog).where(and(eq(s.editLog.runId, runId), isNull(s.editLog.undoneAt))).orderBy(desc(s.editLog.seq)).limit(1);
    if (!last) throw new Conflict('nothing to undo on this run');
    const current = await readDoc(tx, run);
    await writeDoc(tx, run, current, await relinked(tx, restoredDoc(last.inverse as RunDoc, current)));
    await tx.update(s.editLog).set({ undoneAt: sql`now()`, undoId, forward: current }).where(eq(s.editLog.id, last.id));
    return { applied: true, ...(await view(tx, scope, runId)) };
  });
}

/** Applies again the oldest undone edit that no newer edit has discarded, by writing back the labels undo replaced. A replayed redo id changes nothing. */
export async function redoReviewEdit(db: Db, scope: Scope, runId: string, redoId: string): Promise<{ applied: boolean } & RunView> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, scope, runId);
    if (!(await claimMutation(tx, scope, redoId, 'review/redo'))) return { applied: false, ...(await view(tx, scope, runId)) };

    const [next] = await tx.select().from(s.editLog).where(and(eq(s.editLog.runId, runId), redoable)).orderBy(asc(s.editLog.seq)).limit(1);
    if (!next) throw new Conflict('nothing to redo on this run');
    const current = await readDoc(tx, run);
    await writeDoc(tx, run, current, await relinked(tx, restoredDoc(next.forward as RunDoc, current)));
    await tx.update(s.editLog).set({ undoneAt: null, undoId: null, forward: null }).where(eq(s.editLog.id, next.id));
    return { applied: true, ...(await view(tx, scope, runId)) };
  });
}

/** The edit id one run gets inside a request that edits many: stable, so a replay of the request finds every run's edit already logged. */
function childId(requestId: string, runId: string): string {
  const hex = createHash('sha256').update(`${requestId}:${runId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface ManyRuns {
  /** How many runs the request changed. 0 on a replay. */
  applied: number;
  /** Ids of the runs the request changed, which are the ones an undo of it reverts. Empty on a replay. */
  changed: string[];
  /** Every run the request named, changed or not, in the order asked. */
  runs: RunState[];
}

/** Locks the runs in one order whatever order they were asked in, so two requests over the same runs cannot deadlock. */
async function lockRuns(tx: Db, scope: Scope, runIds: readonly string[]): Promise<Map<string, RunRow>> {
  const found = await tx
    .select({ run: s.run })
    .from(s.run)
    .innerJoin(s.pack, eq(s.pack.id, s.run.packId))
    .where(and(inArray(s.run.id, [...runIds]), eq(s.pack.stationId, scope.stationId)))
    .orderBy(asc(s.run.id))
    .for('update', { of: s.run });
  const byId = new Map(found.map((r) => [r.run.id, r.run]));
  const missing = runIds.find((id) => !byId.has(id));
  if (missing) throw new NotFound(`no such run: ${missing}`);
  return byId;
}

const rescued = async (tx: Db, runId: string) =>
  (await tx.select({ id: s.driveSegment.id }).from(s.driveSegment).where(and(eq(s.driveSegment.runId, runId), sql`${s.driveSegment.kind} <> 'policy'`)).limit(1)).length > 0;

/**
 * B7. One edit for a list of runs, in one transaction: all of them change or none does. Each run gets its own entry in the
 * edit log, so each can be undone on its own, and a replay of the request changes nothing.
 */
export async function bulkReviewEdit(db: Db, scope: Scope, id: string, runIds: readonly string[], edit: BulkEdit): Promise<ManyRuns> {
  return db.transaction(async (tx) => {
    const runs = await lockRuns(tx, scope, runIds);
    const changed: string[] = [];
    for (const runId of [...runIds].sort()) {
      const one: ReviewEdit =
        edit.type === 'set_outcome'
          ? { type: 'set_outcome', outcome: edit.outcome === 's' || edit.outcome === 'f' ? outcomeFromLook(edit.outcome, await rescued(tx, runId)) : (edit.outcome as RunOutcome) }
          : edit;
      if (await applyToRun(tx, scope, runs.get(runId)!, childId(id, runId), one)) changed.push(runId);
    }
    return { applied: changed.length, changed, runs: await runStates(tx, runIds) };
  });
}

/**
 * B7 "apply to all runs in range": the source run's subtask boundaries, scaled to each target's length, or one relabel,
 * for the runs of the source's pack numbered `from` to `to`. One transaction, one undoable edit per run changed.
 */
export async function applyToRange(db: Db, scope: Scope, input: ApplyRange): Promise<ManyRuns> {
  return db.transaction(async (tx) => {
    const [source] = await runOf(tx, scope, input.sourceRunId);
    if (!source) throw new NotFound('no such run');
    const inRange = await tx.select({ id: s.run.id }).from(s.run).where(and(eq(s.run.packId, source.run.packId), between(s.run.index, input.from, input.to))).orderBy(asc(s.run.index));
    const targetIds = inRange.map((r) => r.id).filter((id) => input.apply.type === 'relabel' || id !== source.run.id);
    const runs = await lockRuns(tx, scope, [...targetIds, source.run.id]);
    const from = await readDoc(tx, runs.get(source.run.id)!);
    if (input.apply.type === 'boundaries' && (!source.run.frames || !from.subtask.length)) throw new Unprocessable('the source run has no subtask segments to apply');

    const changed: string[] = [];
    for (const runId of [...targetIds].sort()) {
      const run = runs.get(runId)!;
      let edit: ReviewEdit;
      if (input.apply.type === 'boundaries') {
        const scale = (frame: number) => Math.round((frame * run.frames) / source.run.frames);
        edit = { type: 'set_subtask_segments', segments: from.subtask.map((x) => ({ label: x.label, start: scale(x.start), end: scale(x.end) })) };
      } else {
        // A target with fewer segments than the source has nothing at this place to relabel.
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.subtaskSegment).where(eq(s.subtaskSegment.runId, runId));
        if (input.apply.index >= n) continue;
        edit = { type: 'relabel_subtask_segment', index: input.apply.index, label: input.apply.label };
      }
      if (await applyToRun(tx, scope, run, childId(input.id, runId), edit)) changed.push(runId);
    }
    return { applied: changed.length, changed, runs: await runStates(tx, targetIds) };
  });
}
