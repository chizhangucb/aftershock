import { randomUUID } from 'node:crypto';
import { checkStore } from '@/lib/server/blob/check';
import { blobStoreFor, withKey } from '@/lib/server/ingest/http';
import { json } from '@/lib/server/http';

export const dynamic = 'force-dynamic';

/** Proves this deployment's file store end to end for a key holder: one object goes in, is read, listed and deleted. 502 when a step fails. */
export const POST = (request: Request) =>
  withKey(request, async (_db, principal) => {
    const check = await checkStore(blobStoreFor(request), `selfcheck/${principal.company.id}/${randomUUID()}/`);
    return json({ driver: process.env.AFTERSHOCK_BLOB_STORE, deployment: process.env.VERCEL_DEPLOYMENT_ID ?? null, sha: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev', ...check }, check.ok ? 200 : 502);
  });
