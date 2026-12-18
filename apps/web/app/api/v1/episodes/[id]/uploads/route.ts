import { body, json, uuidParam } from '@/lib/server/http';
import { uploadsRequest } from '@/lib/server/ingest/contract';
import { blobStoreFor, withKey } from '@/lib/server/ingest/http';
import { requestUploads } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 2: signed upload URLs for the files of an open episode. */
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => {
    const { id } = await context.params;
    return json(await requestUploads(db, principal, blobStoreFor(request), uuidParam(id), await body(request, uploadsRequest)));
  });
