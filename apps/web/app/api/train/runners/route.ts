import { json, withScope } from '@/lib/server/http';
import { listRunners } from '@/lib/server/repo/train';

export const dynamic = 'force-dynamic';

/** `now` is the server's clock, so the page can tell how long ago a runner was seen without trusting its own. */
export const GET = () => withScope(async (db, scope) => json({ runners: await listRunners(db, scope), now: new Date().toISOString() }));
