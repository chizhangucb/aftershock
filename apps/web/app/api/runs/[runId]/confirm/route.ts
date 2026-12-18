import { confirmRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { applyReviewEdit } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

/** Confirms the run's proposed outcome and labels in one call. It is the edit `confirm_labels`, so undo reverts it. */
export const POST = (request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => {
    const { id } = await body(request, confirmRequest);
    return json(await applyReviewEdit(db, scope, uuidParam((await params).runId), id, { type: 'confirm_labels' }));
  });
