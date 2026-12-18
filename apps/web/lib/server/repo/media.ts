import { and, eq, inArray, isNotNull, like } from 'drizzle-orm';
import { schema, type Db } from '../db';
import { VIDEO_FILE, type Camera } from '../ingest/contract';

const s = schema;

/** For each run that has stored camera video: its camera names, in the order the episode declared them. */
export async function runCameras(db: Db, runIds: readonly string[]): Promise<Map<string, string[]>> {
  if (!runIds.length) return new Map();
  const rows = await db
    .select({ runId: s.episode.runId, cameras: s.episode.cameras, name: s.episodeFile.name })
    .from(s.episodeFile)
    .innerJoin(s.episode, eq(s.episode.id, s.episodeFile.episodeId))
    .where(and(inArray(s.episode.runId, [...runIds]), isNotNull(s.episodeFile.storedAt), like(s.episodeFile.name, 'videos/%')));
  const out = new Map<string, string[]>();
  for (const row of rows) {
    const camera = VIDEO_FILE.exec(row.name)?.[1];
    if (camera) out.set(row.runId!, [...(out.get(row.runId!) ?? []), camera]);
  }
  for (const row of rows) {
    const order = (row.cameras as Camera[]).map((c) => c.name);
    out.get(row.runId!)?.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }
  return out;
}
