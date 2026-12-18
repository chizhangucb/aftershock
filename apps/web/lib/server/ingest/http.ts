import { bearerToken, verifyApiKey, type Principal } from '../auth';
import { getBlobStore, type BlobStore } from '../blob/store';
import type { Db } from '../db';
import { problem, withDb } from '../http';
import { Refused } from '../repo/episodes';

const UNAUTHORIZED = { error: 'unauthorized', reason: 'Send a current API key as "Authorization: Bearer <key>".' };

/** A refusal as the ingest protocol sends it: one sentence per reason, and the check when an episode end was refused. */
export const refusal = (error: Refused) => problem(422, error.code, error.message, { reasons: error.reasons, ...(error.check ? { check: error.check } : {}) });

/** An /api/v1 route: the API key is the only credential, and a refusal answers 422 with its reasons. */
export const withKey = (request: Request, handler: (db: Db, principal: Principal) => Promise<Response>) =>
  withDb(async (db) => {
    const principal = await verifyApiKey(db, bearerToken(request.headers.get('authorization')));
    if (!principal) return Response.json(UNAUTHORIZED, { status: 401, headers: { 'cache-control': 'no-store', 'www-authenticate': 'Bearer' } });
    try {
      return await handler(db, principal);
    } catch (error) {
      if (error instanceof Refused) return refusal(error);
      throw error;
    }
  });

/** The address the client used, which signed URLs of the fs file store point back at. Behind a proxy the forwarded headers carry it. */
export function originOf(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? url.host;
  const proto = request.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '');
  return `${proto}://${host}`;
}

export const blobStoreFor = (request: Request): BlobStore => getBlobStore(originOf(request));
