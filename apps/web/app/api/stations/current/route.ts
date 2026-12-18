import { stationSwitchRequest } from '@/lib/server/contract';
import { NotFound } from '@/lib/server/errors';
import { body, chooseStation, json, withScope } from '@/lib/server/http';
import { listStations } from '@/lib/server/repo/stations';

export const dynamic = 'force-dynamic';

/** Makes a station of the company the one this browser works on. The page loads again to show it. */
export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { station } = await body(request, stationSwitchRequest);
    const found = (await listStations(db, scope)).find((x) => x.id === station);
    if (!found) throw new NotFound('The company has no such station.');
    return chooseStation(request, json({ station: { id: found.id, name: found.name } }), found.id);
  });
