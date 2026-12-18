import { trainOptionsRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { setTrainOptions, trainOptions } from '@/lib/server/repo/labels';

export const dynamic = 'force-dynamic';

export const GET = () => withScope(async (db, scope) => json(await trainOptions(db, scope)));

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, ...options } = await body(request, trainOptionsRequest);
    return json(await setTrainOptions(db, scope, id, options));
  });
