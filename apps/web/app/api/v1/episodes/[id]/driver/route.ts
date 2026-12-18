import { body, json, uuidParam } from '@/lib/server/http';
import { driverReport } from '@/lib/server/ingest/contract';
import { withKey } from '@/lib/server/ingest/http';
import { reportDriver } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol: who drives an open episode now. The station list shows it while the reports keep coming. */
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => {
    const { id } = await context.params;
    return json(await reportDriver(db, principal, uuidParam(id), (await body(request, driverReport)).driver));
  });
