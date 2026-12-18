import { abSessionRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { createAbSession, loadAbSessions } from '@/lib/server/repo/ab';

export const dynamic = 'force-dynamic';

/** B14. Every A/B session of the station, newest first. */
export const GET = () => withScope(async (db, scope) => json({ sessions: await loadAbSessions(db, scope) }));

/** B14. Starts a session and draws its run order from the seed. */
export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const made = await createAbSession(db, scope, await body(request, abSessionRequest));
    return json(made, made.applied ? 201 : 200);
  });
