import { abAttachRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { attachAbRun } from '@/lib/server/repo/ab';

export const dynamic = 'force-dynamic';

/** B14. Files a saved run into the next slot of the session's run order. */
export const POST = (request: Request, context: { params: Promise<{ sessionId: string }> }) =>
  withScope(async (db, scope) => {
    const attached = await attachAbRun(db, scope, uuidParam((await context.params).sessionId), await body(request, abAttachRequest));
    return json(attached, attached.applied ? 201 : 200);
  });
