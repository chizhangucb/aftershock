import { dbStatus } from '@/lib/server/db';

export const dynamic = 'force-dynamic';

/** Always answers, with or without a database: `db` is "unconfigured", "ok" or "down". */
export async function GET() {
  return Response.json({ ok: true, sha: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev', db: await dbStatus() }, { headers: { 'cache-control': 'no-store' } });
}
