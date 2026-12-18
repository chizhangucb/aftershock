import { body, json, uuidParam } from '@/lib/server/http';
import { withKey } from '@/lib/server/ingest/http';
import { applyEvent } from '@/lib/server/repo/queue';
import { eventRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

/** Runner protocol A4: one progress event of the runner that holds the job. Answers whether the job was cancelled. */
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) =>
  withKey(request, async (db, principal) => json(await applyEvent(db, principal, uuidParam((await context.params).id), await body(request, eventRequest))));
