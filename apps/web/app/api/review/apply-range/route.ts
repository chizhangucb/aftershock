import { applyRangeRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { applyToRange } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) => withScope(async (db, scope) => json(await applyToRange(db, scope, await body(request, applyRangeRequest))));
