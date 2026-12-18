import { NextResponse, type NextRequest } from 'next/server';
import { SECURITY_HEADERS } from './lib/gate/headers';
import { WRONG_PASSWORD, gatePage } from './lib/gate/page';
import { GATE_COOKIE, LOGIN_PATH, cookieMatches, passwordMatches, sessionToken } from './lib/gate/session';

const HEALTH_PATH = '/api/health';
const API_V1_PREFIX = '/api/v1/';
const SESSION_SECONDS = 60 * 60 * 24 * 30;

const gate = (error = '') =>
  new NextResponse(gatePage(error), { status: 401, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS } });

/** The password gate. Runs on every request, so nothing but the health check is reachable without the session cookie. */
export async function proxy(request: NextRequest) {
  const password = process.env.GATE_PASSWORD;
  const { pathname, protocol } = request.nextUrl;
  // /api/v1 is for programs: each route there checks an API key, and a browser session cookie means nothing to it.
  if (pathname === HEALTH_PATH || pathname.startsWith(API_V1_PREFIX)) return NextResponse.next();

  if (pathname === LOGIN_PATH && request.method === 'POST') {
    const form = await request.formData().catch(() => null);
    const submitted = form?.get('password');
    if (typeof submitted !== 'string' || !password || !passwordMatches(submitted, password)) return gate(WRONG_PASSWORD);
    const response = NextResponse.redirect(new URL('/', request.url), { status: 303, headers: { 'cache-control': 'no-store' } });
    response.cookies.set(GATE_COOKIE, sessionToken(password).toString('hex'), {
      httpOnly: true, sameSite: 'lax', secure: protocol === 'https:', path: '/', maxAge: SESSION_SECONDS,
    });
    return response;
  }

  if (cookieMatches(request.cookies.get(GATE_COOKIE)?.value, password)) return NextResponse.next();
  return gate();
}

// File uploads and downloads of the fs file store skip the proxy, which would hold a copy of each body in memory. Their signed URL is the credential.
export const config = { matcher: ['/((?!api/v1/blobs/).*)'] };
