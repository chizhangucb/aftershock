import { json, packOf, withScope } from '@/lib/server/http';
import { outcomeCounts } from '@/lib/server/repo/labels';

export const dynamic = 'force-dynamic';

export const GET = (request: Request) => withScope(async (db, scope) => json({ packs: await outcomeCounts(db, scope, packOf(request)) }));
