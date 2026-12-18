import { json } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { stationCheck } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 4: the check of the station's last episode, which is what the Station "Check" line shows. */
export const GET = (request: Request, context: { params: Promise<{ name: string }> }) =>
  withKey(request, async (db, principal) => json(await stationCheck(db, principal, (await context.params).name)));
