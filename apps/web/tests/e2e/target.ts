import type { BrowserContext } from '@playwright/test';

/**
 * What the harness renders. "prototype" is reference/prototype served as is and produces the baselines.
 * "app" is the built Next.js app and is compared against them.
 */
export type Target = 'prototype' | 'app';
export const TARGET: Target = process.env.E2E_TARGET === 'prototype' ? 'prototype' : 'app';
const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 4310);
export const PORTS: Record<Target, number> = { prototype: PORT_BASE + 1, app: PORT_BASE };

/** Where the film of each behavior test lands, one file per test named after it. Gitignored; CI uploads the app's. */
export const RECORDINGS_DIR = `test-results-recordings/${TARGET}`;

/** The cookie the test-only prototype server takes as "signed in", standing in for the deployed prototype's session. */
export const PROTOTYPE_COOKIE = 'prototype_session';

/** Gets the context past the password gate of the current target. */
export async function signIn(context: BrowserContext, baseURL: string) {
  if (TARGET === 'prototype') {
    await context.addCookies([{ name: PROTOTYPE_COOKIE, value: '1', url: baseURL }]);
    return;
  }
  const response = await context.request.post(baseURL + '/__login', { form: { password: process.env.E2E_GATE_PASSWORD ?? '' }, maxRedirects: 0 });
  if (response.status() !== 303) throw new Error(`gate login answered ${response.status()}, expected 303`);
}
