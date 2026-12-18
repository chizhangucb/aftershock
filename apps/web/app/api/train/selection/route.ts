import { trainSelectionRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { setTrainSelection } from '@/lib/server/repo/train';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, ...selection } = await body(request, trainSelectionRequest);
    return json(await setTrainSelection(db, scope, id, selection));
  });
