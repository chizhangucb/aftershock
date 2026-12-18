import { stationActionRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { applyStationAction } from '@/lib/server/repo/station';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, action } = await body(request, stationActionRequest);
    return json(await applyStationAction(db, scope, id, action));
  });
