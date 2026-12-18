import { json } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { loadStation } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** What a logger needs to know about a station: its task in use and its camera names. */
export const GET = (request: Request, context: { params: Promise<{ name: string }> }) =>
  withKey(request, async (db, principal) => json(await loadStation(db, principal, (await context.params).name)));
