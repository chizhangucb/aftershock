import { bulkOutcomeRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { bulkReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, runIds, outcome } = await body(request, bulkOutcomeRequest);
    return json(await bulkReviewEdit(db, scope, id, runIds, { type: 'set_outcome', outcome }));
  });
