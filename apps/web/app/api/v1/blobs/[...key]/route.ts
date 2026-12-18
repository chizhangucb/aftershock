import { fsReceive, fsServe, type FsAnswer } from '@/lib/server/blob/fs';
import { fsSettings } from '@/lib/server/blob/store';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ key: string[] }> };

const NO_STORE = { 'cache-control': 'no-store' };
const NOT_HERE = () => Response.json({ error: 'not_found', reason: 'This deployment does not keep files itself.' }, { status: 404, headers: NO_STORE });

function answer(a: FsAnswer): Response {
  if (a.body && !(a.body instanceof ReadableStream)) return Response.json(a.body, { status: a.status, headers: NO_STORE });
  return new Response(a.body ?? null, { status: a.status, headers: a.headers });
}

async function serve(request: Request, context: Context, withBody: boolean) {
  const settings = fsSettings();
  if (!settings) return NOT_HERE();
  const { key } = await context.params;
  return answer(await fsServe(settings, key.join('/'), new URL(request.url).searchParams, request.headers.get('range'), withBody));
}

/** The signed upload URL of the fs file store. The body streams to disk; nothing here holds a whole file in memory. */
export async function PUT(request: Request, context: Context) {
  const settings = fsSettings();
  if (!settings) return NOT_HERE();
  const { key } = await context.params;
  return answer(await fsReceive(settings, key.join('/'), new URL(request.url).searchParams, request.body));
}

export const GET = (request: Request, context: Context) => serve(request, context, true);
export const HEAD = (request: Request, context: Context) => serve(request, context, false);
