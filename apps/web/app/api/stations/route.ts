import { stationCreateRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { createStation, listStations } from '@/lib/server/repo/stations';

export const dynamic = 'force-dynamic';

/** The stations of the company, with the one this browser works on marked. */
export const GET = () => withScope(async (db, scope) => json({ stations: await listStations(db, scope) }));

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, name } = await body(request, stationCreateRequest);
    return json(await createStation(db, scope, id, name));
  });
