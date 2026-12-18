import { json, uuidParam } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { exportRun } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

/** Ingest protocol 5: one run with its outcome, drive segments, subtask segments and failure marker as Review left them. */
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => json(await exportRun(db, principal, uuidParam((await context.params).id))));
