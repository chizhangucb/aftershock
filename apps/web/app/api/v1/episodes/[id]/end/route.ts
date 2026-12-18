import { body, json, uuidParam } from '@/lib/server/http';
import { endEpisodeRequest } from '@/lib/server/ingest/contract';
import { blobStoreFor, withKey } from '@/lib/server/ingest/http';
import { endEpisode } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 3: end an episode. It becomes a run, or is refused with reasons and stays open. */
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => {
    const { id } = await context.params;
    return json(await endEpisode(db, principal, blobStoreFor(request), uuidParam(id), await body(request, endEpisodeRequest)));
  });
