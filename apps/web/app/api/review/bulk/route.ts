import { bulkEditRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { bulkReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, runIds, edit } = await body(request, bulkEditRequest);
    return json(await bulkReviewEdit(db, scope, id, runIds, edit));
  });
