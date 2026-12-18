import { json, uuidParam, withScope } from '@/lib/server/http';
import { blobStoreFor } from '@/lib/server/ingest/http';
import { runFiles } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** The stored camera files of a run for the Review player, each with a signed URL the video element can read. */
export const GET = (request: Request, context: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => json(await runFiles(db, [scope.stationId], () => blobStoreFor(request), uuidParam((await context.params).runId))));
