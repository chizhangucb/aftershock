import { createHash } from 'node:crypto';
import { abSchedule } from '@aftershock/stats';
import { and, asc, desc, eq, inArray, isNull, like } from 'drizzle-orm';
import type { z } from 'zod';
import type { AbSide, ApiAbSession, ApiAbSlot } from '../../contract';
import type { abAttachRequest, abPhotoRequest, abSessionRequest } from '../contract';
import { schema, type Db } from '../db';
import { Conflict, NotFound, Unprocessable } from '../errors';
import { loadStationSlices, localToday, type Scope } from './state';

const s = schema;

type NewSession = z.infer<typeof abSessionRequest>;

/** The first 8 hex digits of the sha256 of the criteria as JSON: two sessions judged by the same words have the same version. */
export const criteriaVersion = (criteria: unknown) => createHash('sha256').update(JSON.stringify(criteria)).digest('hex').slice(0, 8);

const sideText = (side: AbSide) => side.model + (side.planner ? ` + ${side.planner}` : '');

/** Every A/B session of the station, newest first, with its slots in run order. */
export async function loadAbSessions(db: Db, scope: Scope, only?: string): Promise<ApiAbSession[]> {
  const sessions = await db
    .select()
    .from(s.abSession)
    .where(and(eq(s.abSession.stationId, scope.stationId), ...(only ? [eq(s.abSession.id, only)] : [])))
    .orderBy(desc(s.abSession.createdAt));
  if (!sessions.length) return [];
  const ids = sessions.map((x) => x.id);
  const models = new Map((await db.select({ id: s.model.id, name: s.model.name }).from(s.model).where(eq(s.model.companyId, scope.companyId))).map((m) => [m.id, m.name]));
  const slots = await db
    .select({
      sessionId: s.abRun.sessionId, pair: s.abRun.pair, position: s.abRun.position, arm: s.abRun.arm, runId: s.abRun.runId,
      hasPhoto: s.abRun.photoJpeg, outcome: s.run.outcome, runIndex: s.run.index,
    })
    .from(s.abRun)
    .leftJoin(s.run, eq(s.run.id, s.abRun.runId))
    .where(inArray(s.abRun.sessionId, ids))
    .orderBy(asc(s.abRun.pair), asc(s.abRun.position));
  const runIds = slots.flatMap((x) => x.runId ?? []);
  const replays = new Set(
    runIds.length
      ? (await db.select({ runId: s.episode.runId }).from(s.episode).where(and(inArray(s.episode.runId, runIds), like(s.episode.sourceRef, 'REPLAY%')))).map((e) => e.runId)
      : [],
  );
  return sessions.map((x): ApiAbSession => {
    const own = slots.filter((slot) => slot.sessionId === x.id);
    return {
      id: x.id,
      a: { model: models.get(x.modelAId)!, planner: x.plannerA ?? '' },
      b: { model: models.get(x.modelBId)!, planner: x.plannerB ?? '' },
      pairs: x.pairs,
      seed: x.seed,
      order: own.filter((slot) => slot.position === 0).map((slot) => (slot.arm === 'A' ? 'AB' : 'BA')),
      evaluator: x.evaluator,
      lightingNote: x.lightingNote,
      criteriaVersion: x.criteriaVersion,
      criteria: x.criteria as ApiAbSession['criteria'],
      day: x.day,
      ended: x.endedAt !== null,
      slots: own.map((slot): ApiAbSlot => ({
        pair: slot.pair,
        position: slot.position as 0 | 1,
        arm: slot.arm,
        runId: slot.runId,
        runIndex: slot.runIndex,
        outcome: slot.outcome,
        replay: slot.runId !== null && replays.has(slot.runId),
        hasPhoto: slot.hasPhoto !== null,
      })),
    };
  });
}

/**
 * Starts a session: draws the order of every pair from the seed with abSchedule and writes one row per run slot, so the stored
 * rows are the run order. A station runs one session at a time.
 */
export async function createAbSession(db: Db, scope: Scope, input: NewSession): Promise<{ applied: boolean; session: ApiAbSession }> {
  return db.transaction(async (tx) => {
    const [seen] = await loadAbSessions(tx, scope, input.id);
    if (seen) return { applied: false, session: seen };
    if (input.a.model === input.b.model && input.a.planner === input.b.planner) throw new Unprocessable('A and B are the same model and planner, so there is nothing to compare');
    const [open] = await tx.select({ id: s.abSession.id }).from(s.abSession).where(and(eq(s.abSession.stationId, scope.stationId), isNull(s.abSession.endedAt)));
    if (open) throw new Conflict('an A/B session is already open on this station; end it before starting another');
    const model = async (side: AbSide) => {
      const [row] = await tx.select({ id: s.model.id }).from(s.model).where(and(eq(s.model.companyId, scope.companyId), eq(s.model.name, side.model)));
      if (!row) throw new NotFound(`no model named "${side.model}"`);
      return row.id;
    };
    const seed = input.seed ?? Math.floor(Math.random() * 4294967296);
    const schedule = abSchedule({ seed, pairs: input.pairs });
    if (!schedule.ok) throw new Unprocessable(schedule.detail);
    const { crit } = await loadStationSlices(tx, scope);
    await tx.insert(s.abSession).values({
      id: input.id, stationId: scope.stationId, modelAId: await model(input.a), plannerA: input.a.planner || null, modelBId: await model(input.b), plannerB: input.b.planner || null,
      pairs: input.pairs, seed, evaluator: input.evaluator, lightingNote: input.lightingNote, criteriaVersion: criteriaVersion(crit), criteria: crit, day: input.date ?? localToday(),
    });
    await tx.insert(s.abRun).values(
      schedule.value.order.flatMap((order, pair) => [
        { sessionId: input.id, pair, position: 0, arm: order[0] as 'A' | 'B' },
        { sessionId: input.id, pair, position: 1, arm: order[1] as 'A' | 'B' },
      ]),
    );
    return { applied: true, session: (await loadAbSessions(tx, scope, input.id))[0] };
  });
}

async function openSession(tx: Db, scope: Scope, sessionId: string) {
  const [session] = await loadAbSessions(tx, scope, sessionId);
  if (!session) throw new NotFound('no such A/B session');
  return session;
}

/**
 * Files a saved run into its slot. The slot must be the next one in the run order, and the run must be of the model and planner
 * that slot was drawn for: the pairing is recorded from what ran, not from what the page says ran.
 */
export async function attachAbRun(db: Db, scope: Scope, sessionId: string, input: z.infer<typeof abAttachRequest>): Promise<{ applied: boolean; session: ApiAbSession }> {
  return db.transaction(async (tx) => {
    const session = await openSession(tx, scope, sessionId);
    const slot = session.slots.find((x) => x.pair === input.pair && x.position === input.position);
    if (!slot) throw new NotFound(`the session has no run ${input.position + 1} of pair ${input.pair + 1}`);
    if (slot.runId === input.runId) return { applied: false, session };
    if (session.ended) throw new Conflict('the session has ended');
    if (slot.runId) throw new Conflict('that slot already has its run');
    const next = session.slots.find((x) => x.runId === null)!;
    if (next !== slot) throw new Conflict(`the next run of the session is run ${next.position + 1} of pair ${next.pair + 1}`);
    const [run] = await tx
      .select({ model: s.model.name, planner: s.pack.planner, stationId: s.pack.stationId })
      .from(s.run)
      .innerJoin(s.pack, eq(s.pack.id, s.run.packId))
      .innerJoin(s.model, eq(s.model.id, s.pack.modelId))
      .where(eq(s.run.id, input.runId));
    if (!run || run.stationId !== scope.stationId) throw new NotFound('no such run');
    const side = slot.arm === 'A' ? session.a : session.b;
    if (run.model !== side.model || (run.planner ?? '') !== side.planner) {
      throw new Unprocessable(`that run is of ${sideText({ model: run.model, planner: run.planner ?? '' })}, and this slot was drawn for ${sideText(side)}`);
    }
    const [taken] = await tx.select({ sessionId: s.abRun.sessionId }).from(s.abRun).where(eq(s.abRun.runId, input.runId));
    if (taken) throw new Conflict('that run already belongs to an A/B pair');
    // Only an empty slot takes the run: two attaches at once cannot both win.
    const filed = await tx
      .update(s.abRun)
      .set({ runId: input.runId })
      .where(and(eq(s.abRun.sessionId, sessionId), eq(s.abRun.pair, input.pair), eq(s.abRun.position, input.position), isNull(s.abRun.runId)))
      .returning({ pair: s.abRun.pair });
    if (!filed.length) throw new Conflict('that slot already has its run');
    // The last run ends the session.
    if (session.slots.filter((x) => x.runId === null).length === 1) await tx.update(s.abSession).set({ endedAt: new Date() }).where(eq(s.abSession.id, sessionId));
    return { applied: true, session: await openSession(tx, scope, sessionId) };
  });
}

/** Ends a session early. The pairs already run stay; a pair with one run is left out of the paired result and counted. */
export async function endAbSession(db: Db, scope: Scope, sessionId: string): Promise<ApiAbSession> {
  return db.transaction(async (tx) => {
    const session = await openSession(tx, scope, sessionId);
    if (!session.ended) await tx.update(s.abSession).set({ endedAt: new Date() }).where(eq(s.abSession.id, sessionId));
    return openSession(tx, scope, sessionId);
  });
}

/** Keeps the photo of the scene as a run started. The first photo of a slot stays: a repeat does not replace it. */
export async function saveAbPhoto(db: Db, scope: Scope, sessionId: string, input: z.infer<typeof abPhotoRequest>): Promise<{ applied: boolean }> {
  return db.transaction(async (tx) => {
    const session = await openSession(tx, scope, sessionId);
    if (!session.slots.some((x) => x.pair === input.pair && x.position === input.position)) throw new NotFound(`the session has no run ${input.position + 1} of pair ${input.pair + 1}`);
    if (!Buffer.from(input.jpeg, 'base64').subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) throw new Unprocessable('the photo is not a JPEG');
    const rows = await tx
      .update(s.abRun)
      .set({ photoJpeg: input.jpeg })
      .where(and(eq(s.abRun.sessionId, sessionId), eq(s.abRun.pair, input.pair), eq(s.abRun.position, input.position), isNull(s.abRun.photoJpeg)))
      .returning({ pair: s.abRun.pair });
    return { applied: rows.length === 1 };
  });
}

export async function loadAbPhoto(db: Db, scope: Scope, sessionId: string, pair: number, position: number): Promise<Buffer> {
  const [row] = await db
    .select({ jpeg: s.abRun.photoJpeg })
    .from(s.abRun)
    .innerJoin(s.abSession, eq(s.abSession.id, s.abRun.sessionId))
    .where(and(eq(s.abSession.stationId, scope.stationId), eq(s.abRun.sessionId, sessionId), eq(s.abRun.pair, pair), eq(s.abRun.position, position)));
  if (!row?.jpeg) throw new NotFound('that run has no photo');
  return Buffer.from(row.jpeg, 'base64');
}

/** B6. Records what the team says about the setup of a model run. */
export async function setPackSetup(db: Db, scope: Scope, packId: string, sameSetup: boolean): Promise<{ packId: string; sameSetup: boolean }> {
  const rows = await db.update(s.pack).set({ sameSetup }).where(and(eq(s.pack.id, packId), eq(s.pack.stationId, scope.stationId))).returning({ id: s.pack.id });
  if (!rows.length) throw new NotFound('no such model run');
  return { packId, sameSetup };
}
