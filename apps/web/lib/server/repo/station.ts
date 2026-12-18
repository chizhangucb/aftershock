import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { NEW_CRIT, NEW_SUBTASK, newTask, subtaskRename } from '../../domain';
import type { StationSlices } from '../../contract';
import type { StationAction } from '../contract';
import { schema, type Db } from '../db';
import { NotFound } from '../errors';
import { loadStationSlices, type Scope } from './state';

const s = schema;

/**
 * Records a client mutation id. False means this id was applied before and the caller must change nothing.
 * Runs inside the mutation's transaction, so a failed mutation leaves its id free for the retry.
 */
export async function claimMutation(tx: Db, scope: Scope, id: string, kind: string): Promise<boolean> {
  const rows = await tx.insert(s.clientMutation).values({ id, companyId: scope.companyId, kind }).onConflictDoNothing().returning({ id: s.clientMutation.id });
  return rows.length === 1;
}

async function taskAt(tx: Db, scope: Scope, i: number) {
  const [row] = await tx.select().from(s.task).where(eq(s.task.stationId, scope.stationId)).orderBy(asc(s.task.position)).limit(1).offset(i);
  if (!row) throw new NotFound(`the station has no task ${i}`);
  return row;
}

async function subtaskAt(tx: Db, taskId: string, i: number) {
  const [row] = await tx.select().from(s.subtask).where(eq(s.subtask.taskId, taskId)).orderBy(asc(s.subtask.position)).limit(1).offset(i);
  if (!row) throw new NotFound(`the task has no subtask ${i}`);
  return row;
}

const nextPosition = (column: typeof s.task.position | typeof s.subtask.position | typeof s.criterion.position) => sql<number>`coalesce(max(${column}), -1) + 1`;

/** Adds a subtask at the end of a task. Positions only order rows, so they need not stay contiguous after a removal. */
export async function appendSubtask(tx: Db, taskId: string, name: string, description: string) {
  const [{ position }] = await tx.select({ position: nextPosition(s.subtask.position) }).from(s.subtask).where(eq(s.subtask.taskId, taskId));
  const [row] = await tx.insert(s.subtask).values({ taskId, position, name, description }).returning();
  return row;
}

async function apply(tx: Db, scope: Scope, action: StationAction): Promise<void> {
  switch (action.type) {
    case 'task/rename': {
      const task = await taskAt(tx, scope, action.task);
      await tx.update(s.task).set({ name: action.name }).where(eq(s.task.id, task.id));
      return;
    }
    case 'task/use': {
      const task = await taskAt(tx, scope, action.task);
      await tx.update(s.task).set({ inUse: false }).where(eq(s.task.stationId, scope.stationId));
      await tx.update(s.task).set({ inUse: true }).where(eq(s.task.id, task.id));
      return;
    }
    case 'task/add': {
      const fresh = newTask();
      const [{ position }] = await tx.select({ position: nextPosition(s.task.position) }).from(s.task).where(eq(s.task.stationId, scope.stationId));
      const [task] = await tx.insert(s.task).values({ stationId: scope.stationId, position, name: fresh.name, inUse: fresh.inUse, demo: fresh.demo }).returning();
      await tx.insert(s.subtask).values(fresh.subtasks.map((x, i) => ({ taskId: task.id, position: i, name: x.name, description: x.desc })));
      return;
    }
    case 'task/setDemo': {
      const task = await taskAt(tx, scope, action.task);
      await tx.update(s.task).set({ demo: action.demo }).where(eq(s.task.id, task.id));
      return;
    }
    case 'subtask/rename': {
      const task = await taskAt(tx, scope, action.task);
      const sub = await subtaskAt(tx, task.id, action.sub);
      const rename = subtaskRename(task, sub.name, action.name);
      if (!rename) return;
      await tx.update(s.subtask).set({ name: rename.name }).where(eq(s.subtask.id, sub.id));
      if (!rename.relabel) return;
      // The labels are found by name, as the page finds them, and from now on they belong to the renamed subtask.
      const runs = tx.select({ id: s.run.id }).from(s.run).innerJoin(s.pack, eq(s.pack.id, s.run.packId)).where(eq(s.pack.stationId, scope.stationId));
      await tx
        .update(s.subtaskSegment)
        .set({ label: rename.relabel.to, subtaskId: sub.id })
        .where(and(eq(s.subtaskSegment.label, rename.relabel.from), inArray(s.subtaskSegment.runId, runs)));
      return;
    }
    case 'subtask/describe': {
      const task = await taskAt(tx, scope, action.task);
      const sub = await subtaskAt(tx, task.id, action.sub);
      await tx.update(s.subtask).set({ description: action.desc }).where(eq(s.subtask.id, sub.id));
      return;
    }
    case 'subtask/add': {
      const task = await taskAt(tx, scope, action.task);
      await appendSubtask(tx, task.id, NEW_SUBTASK.name, NEW_SUBTASK.desc);
      return;
    }
    case 'subtask/remove': {
      const task = await taskAt(tx, scope, action.task);
      const sub = await subtaskAt(tx, task.id, action.sub);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.subtask).where(eq(s.subtask.taskId, task.id));
      // A task never has fewer than one subtask.
      if (n > 1) await tx.delete(s.subtask).where(eq(s.subtask.id, sub.id));
      return;
    }
    case 'station/setRobot':
      await tx.update(s.station).set({ robot: action.robot }).where(eq(s.station.id, scope.stationId));
      return;
    case 'station/setPolicyHost':
      await tx.update(s.station).set({ policyHost: action.host }).where(eq(s.station.id, scope.stationId));
      return;
    case 'crit/edit': {
      const [row] = await tx
        .select()
        .from(s.criterion)
        .where(and(eq(s.criterion.stationId, scope.stationId), eq(s.criterion.group, action.group)))
        .orderBy(asc(s.criterion.position))
        .limit(1)
        .offset(action.row);
      if (!row) throw new NotFound(`the ${action.group} group has no row ${action.row}`);
      await tx.update(s.criterion).set(action.field === 0 ? { name: action.text } : { sentence: action.text }).where(eq(s.criterion.id, row.id));
      return;
    }
    case 'crit/add': {
      const [{ position }] = await tx
        .select({ position: nextPosition(s.criterion.position) })
        .from(s.criterion)
        .where(and(eq(s.criterion.stationId, scope.stationId), eq(s.criterion.group, action.group)));
      await tx.insert(s.criterion).values({ stationId: scope.stationId, group: action.group, position, name: NEW_CRIT[0], sentence: NEW_CRIT[1] });
      return;
    }
    case 'planner/saveKey': {
      const [row] = await tx.select().from(s.plannerLlm).where(eq(s.plannerLlm.stationId, scope.stationId)).orderBy(asc(s.plannerLlm.position)).limit(1).offset(action.llm);
      if (!row) throw new NotFound(`the planner has no LLM ${action.llm}`);
      // Only the hash is kept: enough to say a key is configured, useless to anyone who reads the table.
      await tx.update(s.plannerLlm).set({ connected: true, keyHash: createHash('sha256').update(action.key).digest('hex') }).where(eq(s.plannerLlm.id, row.id));
      return;
    }
    case 'planner/importRules':
      await tx.update(s.station).set({ rules: 'file' }).where(eq(s.station.id, scope.stationId));
      return;
    case 'planner/regenerated':
      await tx.update(s.station).set({ rules: 'agent' }).where(eq(s.station.id, scope.stationId));
      return;
  }
}

export async function applyStationAction(db: Db, scope: Scope, id: string, action: StationAction): Promise<{ applied: boolean } & StationSlices> {
  return db.transaction(async (tx) => {
    const applied = await claimMutation(tx, scope, id, action.type);
    if (applied) await apply(tx, scope, action);
    return { applied, ...(await loadStationSlices(tx, scope)) };
  });
}
