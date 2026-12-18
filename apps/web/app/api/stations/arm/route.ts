import { armReportRequest } from '@/lib/server/contract';
import { body, json, withPageScope } from '@/lib/server/http';
import { armCommand, reportArm } from '@/lib/server/repo/stations';

export const dynamic = 'force-dynamic';

/** B12. The Run screen says what the arm of its station is doing. A page of a station the browser has left is refused. */
export const POST = (request: Request) =>
  withPageScope(request, async (db, scope) => {
    const { state } = await body(request, armReportRequest);
    await reportArm(db, scope, state);
    return json({ ok: true });
  });

/**
 * B12. What the station list asks of this Run screen: `{ command: { kind: 'takeover', id } }` while a Take over waits for the arm
 * of its station, else null. A page of a station the browser has left is refused, so it never relays another station's Take over.
 */
export const GET = (request: Request) => withPageScope(request, async (db, scope) => json({ command: await armCommand(db, scope) }));
