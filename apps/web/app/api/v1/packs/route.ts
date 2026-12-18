import { HttpError } from '@/lib/server/errors';
import { json } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { exportPacks } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 5: the packs of a station with their runs. Export starts here. */
export const GET = (request: Request) =>
  withKey(request, async (db, principal) => {
    const station = new URL(request.url).searchParams.get('station');
    if (!station) throw new HttpError(400, 'invalid_request', 'Say which station: /api/v1/packs?station=<name>.');
    return json(await exportPacks(db, principal, station));
  });
