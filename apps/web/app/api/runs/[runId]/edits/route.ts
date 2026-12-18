import { reviewEditRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { applyReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => {
    const { id, edit } = await body(request, reviewEditRequest);
    return json(await applyReviewEdit(db, scope, uuidParam((await params).runId), id, edit));
  });
