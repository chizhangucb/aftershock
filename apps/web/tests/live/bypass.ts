// Vercel Deployment Protection lets a request through when it carries the project's automation secret in this header.
// The secret is for the app alone: a signed file URL on the storage host, or any other origin, must never see it.
import type { BrowserContext } from '@playwright/test';

export const BYPASS_ENV = 'VERCEL_AUTOMATION_BYPASS_SECRET';
export const BYPASS_HEADER = 'x-vercel-protection-bypass';

type Env = Record<string, string | undefined>;

/** The headers to add to a request for `url`: the bypass header when the variable is set and `url` is on the app's origin, else none. */
export function bypassHeaders(appUrl: string, url: string, env: Env = process.env): Record<string, string> {
  const secret = env[BYPASS_ENV];
  if (!secret || new URL(url, appUrl).origin !== new URL(appUrl).origin) return {};
  return { [BYPASS_HEADER]: secret };
}

/**
 * Makes every request the pages of `context` send to the app's origin carry the bypass header. Does nothing when the variable is unset.
 * `extraHTTPHeaders` would not do: the browser sends those to every origin. `context.request` is not covered; give it `bypassHeaders`.
 * A redirect that the app answers with keeps the header, wherever it leads; the app redirects only to itself.
 */
export async function scopeBypass(context: BrowserContext, appUrl: string, env: Env = process.env) {
  const headers = bypassHeaders(appUrl, appUrl, env);
  if (!Object.keys(headers).length) return;
  const origin = new URL(appUrl).origin;
  await context.route(
    (url) => url.origin === origin,
    (route) => route.continue({ headers: { ...route.request().headers(), ...headers } }),
  );
}
