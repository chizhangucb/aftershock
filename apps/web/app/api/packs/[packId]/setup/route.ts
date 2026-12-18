import { packSetupRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { setPackSetup } from '@/lib/server/repo/ab';

export const dynamic = 'force-dynamic';

/** B6. The "same setup" box of a model run on Results. */
export const POST = (request: Request, context: { params: Promise<{ packId: string }> }) =>
  withScope(async (db, scope) => json(await setPackSetup(db, scope, uuidParam((await context.params).packId), (await body(request, packSetupRequest)).sameSetup)));
