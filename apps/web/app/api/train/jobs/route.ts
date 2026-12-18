import { body, json, todayOf, withScope } from '@/lib/server/http';
import { listTrainJobs, startTrainJob } from '@/lib/server/repo/train';
import { trainJobRequest } from '@/lib/server/train/contract';

export const dynamic = 'force-dynamic';

export const GET = () => withScope(async (db, scope) => json({ jobs: await listTrainJobs(db, scope) }));

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const { id, ...input } = await body(request, trainJobRequest);
    const started = await startTrainJob(db, scope, id, input, todayOf(request));
    return json(started, started.applied ? 201 : 200);
  });
