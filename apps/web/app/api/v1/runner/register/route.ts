import { body, json } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { registerRunner } from '@/lib/server/repo/queue';
import { registerRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

/** Runner protocol A1: a runner says what machine it is. Registering again with the same id updates it. */
export const POST = (request: Request) => withKey(request, async (db, principal) => json(await registerRunner(db, principal, await body(request, registerRequest))));
