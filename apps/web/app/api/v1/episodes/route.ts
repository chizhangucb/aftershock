import { body, json } from '@/lib/server/http';
import { startEpisodeRequest } from '@/lib/server/ingest/contract';
import { withKey } from '@/lib/server/ingest/http';
import { startEpisode } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 1: start an episode. 201 the first time, 200 with the same body on a replay. */
export const POST = (request: Request) =>
  withKey(request, async (db, principal) => {
    const started = await startEpisode(db, principal, await body(request, startEpisodeRequest));
    return json(started.body, started.created ? 201 : 200);
  });
