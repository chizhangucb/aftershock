import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { requeueTrainJob } from '@/lib/server/repo/train';
import { jobActionRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

export const POST = (request: Request, { params }: { params: Promise<{ jobId: string }> }) =>
  withScope(async (db, scope) => json(await requeueTrainJob(db, scope, (await body(request, jobActionRequest)).id, uuidParam((await params).jobId))));
