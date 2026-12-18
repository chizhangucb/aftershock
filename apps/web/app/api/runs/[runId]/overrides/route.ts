import { json, uuidParam, withScope } from '@/lib/server/http';
import { outcomeOverrides } from '@/lib/server/repo/labels';

export const dynamic = 'force-dynamic';

export const GET = (_request: Request, { params }: { params: Promise<{ runId: string }> }) =>
  withScope(async (db, scope) => json({ overrides: await outcomeOverrides(db, scope, uuidParam((await params).runId)) }));
