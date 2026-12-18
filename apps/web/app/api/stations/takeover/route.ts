import { stationSwitchRequest } from '@/lib/server/contract';
import { body, chooseStation, json, withScope } from '@/lib/server/http';
import { takeOverStation } from '@/lib/server/repo/stations';

export const dynamic = 'force-dynamic';

/** B12. Makes a station the company's one Take over target and the station this browser works on. The page loads its Run screen. */
export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { station } = await body(request, stationSwitchRequest);
    const target = await takeOverStation(db, scope, station);
    return chooseStation(request, json({ station: target }), target.id);
  });
