import { json, todayOf, withScope } from '@/lib/server/http';
import { loadBootstrap } from '@/lib/server/repo/state';

export const dynamic = 'force-dynamic';

/** Everything the client store persists, in the store's own shape. */
export const GET = (request: Request) => withScope(async (db, scope) => json(await loadBootstrap(db, scope, todayOf(request))));
