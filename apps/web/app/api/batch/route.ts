import { z } from 'zod';
import { body, json, problem, withDb } from '@/lib/server/http';
import { POST as packSetup } from '../packs/[packId]/setup/route';
import { POST as edit } from '../runs/[runId]/edits/route';
import { POST as confirm } from '../runs/[runId]/confirm/route';
import { POST as redo } from '../runs/[runId]/redo/route';
import { POST as undo } from '../runs/[runId]/undo/route';
import { POST as applyRange } from '../review/apply-range/route';
import { POST as bulk } from '../review/bulk/route';
import { POST as bulkOutcome } from '../review/bulk-outcome/route';
import { POST as saveRun } from '../runs/route';
import { POST as station } from '../station/actions/route';
import { POST as trainJob } from '../train/jobs/route';
import { POST as trainOptions } from '../train/options/route';
import { POST as selection } from '../train/selection/route';

export const dynamic = 'force-dynamic';

const batchRequest = z.object({ requests: z.array(z.object({ path: z.string().max(500), body: z.record(z.string(), z.unknown()) })).min(1).max(1000) });

type Handler = (request: Request, runId: string) => Promise<Response>;
const runRoute = (post: typeof edit): Handler => (request, runId) => post(request, { params: Promise.resolve({ runId }) });

/** The data routes a batch may carry, each with the statuses that mean "nothing to do" there. Every one of them ignores a repeated id. */
const ROUTES: { path: RegExp; post: Handler; quiet?: number[] }[] = [
  { path: /^\/api\/station\/actions$/, post: station },
  { path: /^\/api\/runs$/, post: saveRun },
  { path: /^\/api\/runs\/([^/]+)\/edits$/, post: runRoute(edit) },
  { path: /^\/api\/runs\/([^/]+)\/undo$/, post: runRoute(undo), quiet: [409] },
  { path: /^\/api\/runs\/([^/]+)\/redo$/, post: runRoute(redo), quiet: [409] },
  { path: /^\/api\/runs\/([^/]+)\/confirm$/, post: runRoute(confirm) },
  { path: /^\/api\/review\/bulk$/, post: bulk },
  { path: /^\/api\/review\/bulk-outcome$/, post: bulkOutcome },
  { path: /^\/api\/review\/apply-range$/, post: applyRange },
  { path: /^\/api\/train\/options$/, post: trainOptions },
  { path: /^\/api\/train\/selection$/, post: selection },
  { path: /^\/api\/train\/jobs$/, post: trainJob },
  { path: /^\/api\/packs\/([^/]+)\/setup$/, post: (request, packId) => packSetup(request, { params: Promise.resolve({ packId }) }) },
];

/**
 * Applies the requests a leaving page still had queued, one after the other in the order given, each exactly as its own route would.
 * It stops at the first one a route refuses, as the page's own queue does.
 */
export const POST = (request: Request) =>
  withDb(async () => {
    const { requests } = await body(request, batchRequest);
    let applied = 0;
    for (const item of requests) {
      const url = new URL(item.path, request.url);
      const route = ROUTES.find((r) => r.path.test(url.pathname));
      if (!route) return problem(400, 'invalid_request', `A batch cannot carry ${url.pathname}.`, { applied });
      const inner = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item.body) });
      const response = await route.post(inner, route.path.exec(url.pathname)![1]);
      if (response.status >= 400 && !route.quiet?.includes(response.status)) return json({ applied, refused: { path: url.pathname, status: response.status, body: await response.json() } });
      applied++;
    }
    return json({ applied });
  });
