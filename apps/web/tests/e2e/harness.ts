import { test as base, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';
import { startAppServer, type AppServer } from './app-server';
import { RECORDINGS_DIR, TARGET, signIn } from './target';

export const VIEWPORTS = [
  { width: 1920, height: 1072 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
] as const;
export const SCHEMES = ['light', 'dark'] as const;

/**
 * Every page starts at this instant with the clock stopped; drivers move time with advance().
 * The day is not one the seed data ran on: a pack that ran "today" reads "Today", and the seeded packs must keep their dates.
 */
export const FIXED_TIME = new Date('2026-11-10T15:00:00Z');

const seedRandom = () => {
  let x = 20261026;
  Math.random = () => (x = (x * 9301 + 49297) % 233280) / 233280;
};

/** `<spec>--<describe and test title>.webm`, the name INTERACTIONS.md cites. */
export const recordingName = (info: Pick<TestInfo, 'file' | 'titlePath'>) => {
  const slug = info.titlePath
    .slice(1)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${path.basename(info.file).replace(/\.spec\.ts$/, '')}--${slug}.webm`;
};

export const test = base.extend<{ frozen: boolean }, { appServer: AppServer | null }>({
  frozen: [true, { option: true }],
  // The app target gives each worker its own server on its own database; the prototype is one static server for all.
  appServer: [
    async ({}, provide, workerInfo) => {
      if (TARGET !== 'app') return provide(null);
      const server = await startAppServer(workerInfo.workerIndex, workerInfo.parallelIndex);
      await provide(server);
      await server.stop();
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  baseURL: async ({ appServer, baseURL }, provide) => provide(appServer?.url ?? baseURL),
  page: async ({ page, context, baseURL, appServer, frozen }, provide, testInfo) => {
    // Every test starts from the seed, whatever the test before it on this worker changed.
    await appServer?.reset();
    await signIn(context, baseURL!);
    await page.addInitScript(seedRandom);
    if (frozen) {
      // The installed clock runs until it is paused, so it starts an hour early: pausing at the install instant asks it to go backwards once a millisecond has passed.
      await page.clock.install({ time: FIXED_TIME.getTime() - 3_600_000 });
      await page.clock.pauseAt(FIXED_TIME);
    }
    // The store applies every change before the server answers. A request the server refuses means the two disagree,
    // so any test that makes one fails, whatever else it checks. 409 is the undo route saying there is nothing to undo.
    const refused: string[] = [];
    page.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (pathname.startsWith('/api/') && response.status() >= 400 && response.status() !== 409) refused.push(`${response.status()} ${response.request().method()} ${pathname}`);
    });
    await provide(page);
    if (!page.isClosed()) await saved(page);
    expect(refused, 'data API requests the server refused').toEqual([]);
    const video = page.video();
    if (video) {
      // The film is complete only once its page has closed.
      await page.close();
      await video.saveAs(path.join(RECORDINGS_DIR, recordingName(testInfo)));
    }
  },
});
export { expect };

/** Loads a URL of the single page and waits until the script has set the mode, which both targets do last on startup. */
export async function open(page: Page, url: string) {
  await page.goto(url);
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await expect.poll(() => page.evaluate(() => Array.from(document.images).every((img) => img.complete))).toBe(true);
}

/** Waits until the server has answered every change the page made. The prototype saves nothing, so it never waits. */
export const saved = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.documentElement.dataset.sync !== 'saving').catch(() => false), 'every change reached the server').toBe(true);

/** Moves the stopped clock forward, firing every timer on the way. */
export const advance = (page: Page, ms: number) => page.clock.runFor(ms);

/** The only regions hidden from comparison: video frames and the live run clock. */
export const masks = (page: Page): Locator[] => [page.locator('video'), page.locator('#lclock')];

/**
 * The filter chips of Review. The prototype has All, Rescued and Failed. The app has All, Autonomous, Helped and Failed first
 * (SPEC B15, allowed-differences.ts), and its counts are the server's, so they are waited for.
 */
export const chipsAre = (page: Page, prototype: [number, number, number], app: [number, number, number, number]) =>
  TARGET === 'app'
    ? expect(page.locator('#rlist .chip:nth-child(-n+4)')).toHaveText([`All ${app[0]}`, `Autonomous ${app[1]}`, `Helped ${app[2]}`, `Failed ${app[3]}`])
    : expect(page.locator('#rlist .chip')).toHaveText([`All ${prototype[0]}`, `Rescued ${prototype[1]}`, `Failed ${prototype[2]}`]);
