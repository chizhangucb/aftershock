import { json, uuidParam, withScope } from '@/lib/server/http';
import { getTrainJob } from '@/lib/server/repo/train';

export const dynamic = 'force-dynamic';

/** One job with its log tail, loss curve and newest events: what the progress card polls. */
export const GET = (_request: Request, { params }: { params: Promise<{ jobId: string }> }) =>
  withScope(async (db, scope) => json(await getTrainJob(db, scope, uuidParam((await params).jobId))));
