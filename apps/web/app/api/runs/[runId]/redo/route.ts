import { redoRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { redoReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const POST = (request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => {
    const { id } = await body(request, redoRequest);
    return json(await redoReviewEdit(db, scope, uuidParam((await params).runId), id));
  });
