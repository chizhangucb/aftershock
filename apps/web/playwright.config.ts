import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { PORTS, RECORDINGS_DIR, TARGET } from './tests/e2e/target';

// Workers inherit this, so the server and every test share one throwaway password that exists only in this process tree.
if (TARGET === 'app') process.env.E2E_GATE_PASSWORD ??= randomBytes(24).toString('base64url');

// The app keeps uploaded episode files with the fs store, in a directory and under a signing secret made up for this run.
if (TARGET === 'app') {
  process.env.AFTERSHOCK_BLOB_STORE ??= 'fs';
  process.env.AFTERSHOCK_BLOB_DIR ??= mkdtempSync(path.join(tmpdir(), 'aftershock-e2e-blobs-'));
  process.env.AFTERSHOCK_BLOB_SECRET ??= randomBytes(32).toString('hex');
}

const port = PORTS[TARGET];

// The pass rule of SPEC D.2. `pnpm e2e:exact` only tightens it to zero differing pixels, to measure how far a screen is from the baseline.
const PASS_RULE = process.env.E2E_EXACT === '1' ? { maxDiffPixels: 0, threshold: 0 } : { maxDiffPixelRatio: 0.002, threshold: 0.1 };

export default defineConfig({
  testDir: 'tests/e2e',
  // One path per state for both targets: the prototype run writes it, the app run compares against it.
  snapshotPathTemplate: '{testDir}/__baselines__/{arg}{ext}',
  updateSnapshots: TARGET === 'prototype' ? 'all' : 'none',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // CI runners differ in core count; a fixed number keeps the load, and so the timing, the same on each.
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  expect: {
    toHaveScreenshot: { ...PASS_RULE, animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  // The app target has no single server: the global setup builds it and makes the seeded template database,
  // and each worker starts its own `next start` on its own copy (tests/e2e/harness.ts).
  globalSetup: TARGET === 'app' ? './tests/e2e/global-setup.ts' : undefined,
  use: {
    baseURL: TARGET === 'prototype' ? `http://127.0.0.1:${port}` : undefined,
    browserName: 'chromium',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    // A driver that waits on a missing element belongs to a screen that is not built; fail it quickly.
    actionTimeout: 5_000,
    trace: process.env.CI ? 'retain-on-failure' : 'off',
  },
  projects: [
    { name: 'visual', testMatch: 'visual.spec.ts' },
    { name: 'axe', testMatch: 'axe.spec.ts' },
    { name: 'allowed', testMatch: 'allowed-differences.spec.ts' },
    // App only: what survives a reload and a server restart on the same database.
    { name: 'persistence', testMatch: '*.persistence.spec.ts' },
    // App only: episodes sent through the ingest API, seen on Station, Run and Review without a reload.
    // bypass.spec.ts needs no app: it checks which origins the browser of the live proofs sends the protection bypass header to.
    { name: 'ingest', testMatch: ['ingest.spec.ts', 'bypass.spec.ts'] },
    // App only: the measured targets of SPEC B3. One worker, so nothing else loads the machine while a frame time is taken.
    // No trace either: a trace takes a picture of every frame the page draws, and on a slow machine that work drops frames of the
    // scroll being timed (one core here: 12 to 42 of 154 frames over 25 ms with the trace, none without). A failure names its long frames itself.
    { name: 'perf', testMatch: '*.perf.spec.ts', workers: 1, use: { trace: 'off' } },
    // Every behavior test is filmed. outputDir keeps Playwright's own copy away from the report of the other projects.
    { name: 'behavior', testMatch: ['shell.spec.ts', '*.behavior.spec.ts'], outputDir: `${RECORDINGS_DIR}/.playwright`, use: { video: 'on' } },
  ],
  webServer:
    TARGET === 'prototype'
      ? { command: 'node tests/e2e/prototype-server.mjs', url: `http://127.0.0.1:${port}/__up`, env: { PORT: String(port) }, reuseExistingServer: false }
      : undefined,
});
