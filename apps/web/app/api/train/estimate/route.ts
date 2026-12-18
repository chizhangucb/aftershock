import { body, json, todayOf, withScope } from '@/lib/server/http';
import { estimateTrainJob } from '@/lib/server/repo/train';
import { trainEstimateRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

/** What Train shows before a job starts: GPU memory, wall clock and where each number comes from. Writes nothing. */
export const POST = (request: Request) =>
  withScope(async (db, scope) => json(await estimateTrainJob(db, scope, await body(request, trainEstimateRequest), todayOf(request))));
