import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp, startApp, type App } from '../server/app';
import { createSeededDatabase, type TestDatabase } from '../server/database';

// What every answer of `next start` carries, whoever asks: the headers that keep the app out of frames, keep a signed file URL
// out of Referer and stop a browser from guessing a content type.

let database: TestDatabase;
let app: App;
let gateCookie = '';

beforeAll(async () => {
  buildApp();
  database = await createSeededDatabase();
  app = await startApp(database.url, { password: 'a-throwaway-test-value' });
  const login = await fetch(`${app.base}/__login`, { method: 'POST', body: new URLSearchParams({ password: 'a-throwaway-test-value' }), redirect: 'manual' });
  gateCookie = login.headers.getSetCookie()[0];
});
afterAll(async () => {
  await app.stop();
  await database.drop();
});

const EXPECTED = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "frame-ancestors 'none'" };
const headersOf = async (pathname: string, init: RequestInit = {}) => {
  const response = await fetch(app.base + pathname, { redirect: 'manual', ...init });
  return { status: response.status, headers: Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, response.headers.get(name)])), powered: response.headers.get('x-powered-by') };
};

describe('security headers', () => {
  test.each([
    ['the gate, to a visitor with no session', '/', {}, 401],
    ['a wrong password', '/__login', { method: 'POST', body: new URLSearchParams({ password: 'wrong' }) }, 401],
    ['the health check', '/api/health', {}, 200],
    ['a key route asked without a key', '/api/v1/whoami', {}, 401],
    ['a signed file route asked without a signature', '/api/v1/blobs/episodes/x/frames.parquet?op=get', {}, 404],
  ] as const)('%s', async (_name, pathname, init, status) => {
    expect(await headersOf(pathname, init as RequestInit)).toEqual({ status, headers: EXPECTED, powered: null });
  });

  test('the page and a data route, signed in', async () => {
    const cookie = gateCookie.split(';')[0];
    expect(await headersOf('/', { headers: { cookie } })).toEqual({ status: 200, headers: EXPECTED, powered: null });
    expect(await headersOf('/api/bootstrap', { headers: { cookie } })).toEqual({ status: 200, headers: EXPECTED, powered: null });
  });

  test('the session cookie is http-only, same-site and scoped to the whole site, and never holds the password', () => {
    expect(gateCookie).toMatch(/^as_gate=[0-9a-f]{64}; Path=\/; .*HttpOnly/);
    expect(gateCookie.toLowerCase()).toContain('samesite=lax');
    expect(gateCookie).not.toContain('a-throwaway-test-value');
  });
});

describe('an address the app does not have', () => {
  test('answers 404 with a sentence and a way back, signed in, and the gate without a session', async () => {
    const signedIn = await fetch(`${app.base}/no/such/page`, { headers: { cookie: gateCookie.split(';')[0] } });
    expect(signedIn.status).toBe(404);
    const html = await signedIn.text();
    expect(html).toContain('There is no page at this address. AfterShock is one page: go to the start and pick a screen there.');
    expect(html).toContain('Go to AfterShock');
    expect((await fetch(`${app.base}/no/such/page`)).status).toBe(401);
  });
});

