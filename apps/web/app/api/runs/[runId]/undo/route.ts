import { undoRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { undoReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => {
    const { id } = await body(request, undoRequest);
    return json(await undoReviewEdit(db, scope, uuidParam((await params).runId), id));
  });
