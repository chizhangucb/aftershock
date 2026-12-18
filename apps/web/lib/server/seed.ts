import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
  ACCOUNT, FPS, FTYPES, HARDWARE, RUN_MODELS, STATION_ID, seedCrit, seedDemos, seedModels, seedPacks, seedPlanner, seedTasks,
  type CritGroup, type HardwareCard,
} from '../domain';
import { kindOfDriver, outcomeFromLook } from '../contract';
import { schema, type Db } from './db';
import { firstPass } from './first-pass';
import type { Camera, EpisodeCheck } from './ingest/contract';

const s = schema;

export const SEED_COMPANY_SLUG = 'chad-tube-pick';
/** The prototype shows days without a year ("Oct 26"); the session it was recorded in ran in 2026. */
const SEED_YEAR = 2026;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const isoDay = (day: string) => {
  const [month, date] = day.split(' ');
  return `${SEED_YEAR}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${date.padStart(2, '0')}`;
};
const METHOD = { LoRA: 'lora', 'Full fine-tune': 'full' } as const;
const SIX_JOINTS = { dtype: 'float32', shape: [6] };

/** The stream a camera card says the logger sends, read from its line "from logger · images.top · 640×480". */
function cameraOf(card: HardwareCard): Camera | null {
  const match = /images\.(\w+) · (\d+)×(\d+)/.exec(card.log);
  return match ? { name: match[1], width: Number(match[2]), height: Number(match[3]) } : null;
}

/**
 * Loads the prototype's account: the 40 real runs, the three example packs, the demos, tasks and station,
 * all read from lib/domain. A database that already has the account is left exactly as it is.
 */
export async function seedDatabase(db: Db): Promise<{ seeded: boolean }> {
  return db.transaction(async (tx) => {
    // Two seeds started together must not both find the account missing.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${SEED_COMPANY_SLUG}))`);
    const [existing] = await tx.select({ id: s.company.id }).from(s.company).where(eq(s.company.slug, SEED_COMPANY_SLUG));
    if (existing) return { seeded: false };

    const [company] = await tx.insert(s.company).values({ slug: SEED_COMPANY_SLUG, name: ACCOUNT.company }).returning();
    const planner = seedPlanner();
    const [station] = await tx.insert(s.station).values({ companyId: company.id, name: STATION_ID, rules: planner.rules || 'none' }).returning();
    const stationId = station.id;

    await tx.insert(s.hardware).values(
      // A camera card's logger line names its stream: "from logger · images.top · 640×480" is the camera "top".
      HARDWARE.map((c, position) => ({ stationId, position, title: c.title, model: c.model, img: c.img, isArm: c.arm, driveDetail: c.drive, logDetail: c.log, camera: cameraOf(c)?.name ?? null })),
    );
    await tx.insert(s.plannerLlm).values(planner.llm.map((m, position) => ({ stationId, position, name: m.name, cost: m.cost, connected: m.connected })));
    const crit = seedCrit();
    await tx.insert(s.criterion).values(
      (Object.keys(crit) as CritGroup[]).flatMap((group) => crit[group].map(([name, sentence], position) => ({ stationId, group, position, name, sentence }))),
    );
    const reasonRows = await tx.insert(s.failureReason).values(FTYPES.map((name, position) => ({ companyId: company.id, position, name }))).returning();
    const reasons = new Map(reasonRows.map((r) => [r.name, r.id]));

    const tasks = seedTasks();
    const taskRows = await tx.insert(s.task).values(tasks.map((t, position) => ({ stationId, position, name: t.name, inUse: t.inUse, demo: t.demo }))).returning();
    const subtaskRows = await tx
      .insert(s.subtask)
      .values(tasks.flatMap((t, i) => t.subtasks.map((x, position) => ({ taskId: taskRows[i].id, position, name: x.name, description: x.desc }))))
      .returning();
    const active = taskRows[tasks.findIndex((t) => t.inUse)];
    const activeSubtasks = subtaskRows.filter((x) => x.taskId === active.id).sort((a, b) => a.position - b.position);

    const demos = seedDemos();
    const datasetRows = await tx
      .insert(s.dataset)
      .values(demos.map((d, position) => ({ stationId, position, name: d.model, day: isoDay(d.day), labeled: !!d.lab, isExample: !!d.ex })))
      .returning();
    const episodeRows = await tx
      .insert(s.datasetEpisode)
      .values(demos.flatMap((d, i) => d.runs.map((e) => ({ datasetId: datasetRows[i].id, index: e.e, frames: e.n, trainSelected: e.tr }))))
      .returning();

    const packs = seedPacks(activeSubtasks.length);
    const trainModels = seedModels();
    const names = [...new Set([...trainModels.map((m) => m.name), ...RUN_MODELS, ...packs.map((p) => p.model)])];
    const modelRows = await tx
      .insert(s.model)
      .values(
        names.map((name) => {
          const train = trainModels.findIndex((m) => m.name === name);
          const run = RUN_MODELS.indexOf(name);
          const m = trainModels[train];
          return { companyId: company.id, name, family: m?.fam ?? null, isBase: !!m?.base, isCurrent: !!m?.cur, trainOrder: train < 0 ? null : train, runOrder: run < 0 ? null : run };
        }),
      )
      .returning();
    const modelId = (name: string) => modelRows.find((m) => m.name === name)!.id;

    const packRows = await tx
      .insert(s.pack)
      .values(packs.map((p, position) => ({ stationId, position, modelId: modelId(p.model), planner: p.planner ?? null, day: isoDay(p.day), batch: p.batch ?? null, isExample: !!p.ex, pending: !!p.pending })))
      .returning();
    const runRows = await tx
      .insert(s.run)
      .values(
        packs.flatMap((p, i) =>
          p.runs.map((r) => ({
            packId: packRows[i].id,
            index: r.e,
            // In the prototype every failed run is a rescued run; a seed success never had a rescue.
            outcome: outcomeFromLook(r.o, false),
            // The real session is the prototype's "40 labeled runs": a person stands behind its labels. The example packs stay proposals.
            outcomeConfirmed: !p.ex,
            frames: r.n,
            startedAt: `${isoDay(p.day)} ${r.t}:00`,
            taskId: active.id,
            trainSelected: r.tr,
          })),
        ),
      )
      .returning();
    const runId = (pack: number, e: number) => runRows.find((r) => r.packId === packRows[pack].id && r.index === e)!.id;

    // The first pass of every run, auto-labeled by the rules detector.
    const labels = await Promise.all(
      packs.flatMap((p, i) =>
        p.runs.map((r) =>
          firstPass({
            runId: runId(i, r.e), frames: r.n, subtasks: activeSubtasks, reasons, confirmed: !p.ex, failed: r.o === 'f',
            segs: r.s.map(([driver, start, length]) => ({ kind: kindOfDriver(driver), start, end: start + length })),
          }),
        ),
      ),
    );
    await tx.insert(s.driveSegment).values(labels.flatMap((l) => l.drive));
    await tx.insert(s.subtaskSegment).values(labels.flatMap((l) => l.subtask));
    await tx.insert(s.failure).values(labels.flatMap((l) => l.failure));
    await tx.insert(s.labelProposal).values(labels.map((l) => l.proposal));

    // Seed data: the last run of the real session as the logger episode it arrived as, so the Station "Check" line reads
    // its green state from a row. It carries the metadata the hardware cards state and no files or manifest.
    const lastRun = packs[0].runs.at(-1)!;
    const startedWall = `${isoDay(packs[0].day)} ${lastRun.t}:00`;
    const ended = new Date(new Date(`${startedWall.replace(' ', 'T')}Z`).getTime() + Math.round((lastRun.n / FPS) * 1000));
    await tx.insert(s.episode).values({
      id: randomUUID(), stationId, task: active.name, fps: FPS,
      cameras: HARDWARE.flatMap((c) => cameraOf(c) ?? []),
      features: { 'observation.state': SIX_JOINTS, action: SIX_JOINTS, policy_action: SIX_JOINTS },
      source: 'logger', model: packs[0].model, startedAt: new Date(`${startedWall.replace(' ', 'T')}Z`), startedWall, requestHash: createHash('sha256').update('seed').digest('hex'),
      status: 'complete', outcome: 'success', runId: runId(0, lastRun.e), endedAt: ended, checkedAt: ended, arrival: sql`nextval('episode_arrival_seq')`,
      check: { ok: true, fields: { cameras: true, joints: true, driver: true, policy_action: true, outcome: true }, reasons: [] } satisfies EpisodeCheck,
    });

    // One finished job per trained model: its receipt is what the packs of that model show.
    const trained = new Map(packs.filter((p) => p.sel).map((p) => [p.model, p]));
    for (const p of trained.values()) {
      const [job] = await tx
        .insert(s.trainJob)
        .values({
          companyId: company.id, modelId: modelId(p.model), baseModelId: modelId(p.base), method: METHOD[p.method as keyof typeof METHOD],
          state: 'done', recipe: p.recipe, data: p.data, prompts: p.prompts,
        })
        .returning();
      await tx.insert(s.trainJobSource).values(
        p.sel!.flatMap((sel) =>
          sel.runs.map((e) =>
            sel.k === 'teleop'
              ? { jobId: job.id, kind: sel.k, episodeId: episodeRows.find((x) => x.datasetId === datasetRows[sel.pack].id && x.index === e)!.id }
              : { jobId: job.id, kind: sel.k, runId: runId(sel.pack, e) },
          ),
        ),
      );
    }
    return { seeded: true };
  });
}
