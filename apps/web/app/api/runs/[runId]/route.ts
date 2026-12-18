import { json, uuidParam, withScope } from '@/lib/server/http';
import { getRun } from '@/lib/server/repo/review';

export const dynamic = 'force-dynamic';

export const GET = (_request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => json(await getRun(db, scope, uuidParam((await params).runId))));
