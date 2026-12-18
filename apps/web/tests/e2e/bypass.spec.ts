import { expect, test, type Browser } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BYPASS_HEADER, scopeBypass } from '../live/bypass';

// The browser of the live proofs, between two servers that stand for the app and for a file storage host. Each records what it was sent.

interface Origin {
  url: string;
  /** "<path> <value of the bypass header, or none>" per request, in arrival order. */
  seen: string[];
  close(): Promise<void>;
}

async function origin(): Promise<Origin> {
  const seen: string[] = [];
  const server = http.createServer((request, response) => {
    if (request.method !== 'OPTIONS') seen.push(`${request.url} ${request.headers[BYPASS_HEADER] ?? 'none'}`);
    response.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' });
    response.end('<!doctype html><title>t</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A page of the app navigates, fetches from the app, fetches from storage and loads an image from storage. */
async function visit(browser: Browser, env: Record<string, string>) {
  const [app, storage] = [await origin(), await origin()];
  const context = await browser.newContext({ baseURL: app.url });
  await scopeBypass(context, app.url, env);
  const page = await context.newPage();
  await page.goto('/review');
  await page.evaluate(async (other) => {
    await fetch('/api/v1/packs');
    await fetch(`${other}/signed-put`, { method: 'PUT', body: 'x' });
    await new Promise((done) => Object.assign(new Image(), { onload: done, onerror: done, src: `${other}/signed-get` }));
  }, storage.url);
  await context.close();
  await Promise.all([app.close(), storage.close()]);
  return { app: app.seen.filter((line) => !line.startsWith('/favicon')), storage: storage.seen };
}

test('with the variable set, the browser sends the bypass header to the app and to no other origin', async ({ browser }) => {
  const seen = await visit(browser, { VERCEL_AUTOMATION_BYPASS_SECRET: 'e2e-only-value' });
  expect(seen).toEqual({ app: ['/review e2e-only-value', '/api/v1/packs e2e-only-value'], storage: ['/signed-put none', '/signed-get none'] });
});

test('with the variable unset, the browser sends no bypass header', async ({ browser }) => {
  const seen = await visit(browser, {});
  expect(seen).toEqual({ app: ['/review none', '/api/v1/packs none'], storage: ['/signed-put none', '/signed-get none'] });
});
