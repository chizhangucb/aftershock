import { json, uuidParam } from '@/lib/server/http';
import { blobStoreFor, withKey } from '@/lib/server/ingest/http';
import { runFiles } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 5: the stored files of a run, each with a signed GET URL that takes Range. */
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) =>
    json(await runFiles(db, principal.stations.map((x) => x.id), () => blobStoreFor(request), uuidParam((await context.params).id))),
  );
