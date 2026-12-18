import { saveRunRequest } from '@/lib/server/contract';
import { body, json, withScope } from '@/lib/server/http';
import { saveRun } from '@/lib/server/repo/runs';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  withScope(async (db, scope) => {
    const saved = await saveRun(db, scope, await body(request, saveRunRequest));
    return json(saved, saved.applied ? 201 : 200);
  });
