import { json, uuidParam } from '@/lib/server/http';
import { blobStoreFor, withKey } from '@/lib/server/ingest/http';
import { jobDataset } from '@/lib/server/repo/queue';

export const dynamic = 'force-dynamic';

/** Runner protocol A3: the runs a job trains on, each with its labels and a signed GET URL per file. */
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => json(await jobDataset(db, principal, () => blobStoreFor(request), uuidParam((await context.params).id))));
