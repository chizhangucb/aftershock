import { bearerToken, verifyApiKey } from '@/lib/server/auth';
import { json, withDb } from '@/lib/server/http';

export const dynamic = 'force-dynamic';

const UNAUTHORIZED = { error: 'unauthorized', reason: 'Send a current API key as "Authorization: Bearer <key>".' };

/** Who an API key belongs to. The proxy lets /api/v1 through without the gate cookie; the key is the only credential here. */
export const GET = (request: Request) =>
  withDb(async (db) => {
    const principal = await verifyApiKey(db, bearerToken(request.headers.get('authorization')));
    if (principal) return json(principal);
    return Response.json(UNAUTHORIZED, { status: 401, headers: { 'cache-control': 'no-store', 'www-authenticate': 'Bearer' } });
  });
