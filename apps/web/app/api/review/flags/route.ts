import { json, packOf, withScope } from '@/lib/server/http';
import { flaggedRuns } from '@/lib/server/repo/labels';

export const dynamic = 'force-dynamic';

export const GET = (request: Request) => withScope(async (db, scope) => json({ flagged: await flaggedRuns(db, scope, packOf(request)) }));
