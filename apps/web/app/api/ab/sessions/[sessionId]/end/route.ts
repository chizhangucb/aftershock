import { abEndRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { endAbSession } from '@/lib/server/repo/ab';

export const dynamic = 'force-dynamic';

export const POST = (request: Request, context: { params: Promise<{ sessionId: string }> }) =>
  withScope(async (db, scope) => {
    await body(request, abEndRequest);
    return json({ session: await endAbSession(db, scope, uuidParam((await context.params).sessionId)) });
  });
