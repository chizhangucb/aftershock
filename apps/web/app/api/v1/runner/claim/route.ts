import { body, json } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { claimJob } from '@/lib/server/repo/queue';
import { claimRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

/** Runner protocol A2: the oldest waiting job this runner can run, leased to it, or `{job: null}`. */
export const POST = (request: Request) => withKey(request, async (db, principal) => json(await claimJob(db, principal, await body(request, claimRequest))));
