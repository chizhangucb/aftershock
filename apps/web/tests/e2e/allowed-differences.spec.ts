import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ALLOWED_DIFFERENCES } from './allowed-differences';
import { boxOf, covers } from './differences';
import { VIEWPORTS, expect, open, test } from './harness';
import { STATES } from './states';
import { TARGET } from './target';

// SPEC A.10 allows T1 exactly two differences from the prototype: the wordmark's accessible name and the page title.
// Neither is visible, so the evidence is the header picture plus the two strings, written once per target.
const OUT = 'test-results-allowed';
const SIDE = TARGET === 'prototype' ? 'before-prototype' : 'after-app';
const EXPECTED = {
  prototype: { wordmark: 'AfterShock menu', title: 'AfterShock prototype' },
  app: { wordmark: 'AfterShock', title: 'AfterShock' },
}[TARGET];

test.use({ viewport: { width: 1920, height: 1072 }, colorScheme: 'light' });

test('the wordmark name and the page title, with the header they sit in', async ({ page }) => {
  await open(page, '/#review');
  const wordmark = page.locator('#mebtn');
  const tree = await wordmark.ariaSnapshot();
  const title = await page.title();

  await mkdir(OUT, { recursive: true });
  await page.locator('header').screenshot({ path: path.join(OUT, `${SIDE}-header-1920-light.png`), animations: 'disabled', caret: 'hide', scale: 'css' });
  await writeFile(path.join(OUT, `${SIDE}.txt`), `target: ${TARGET}\nwordmark in the accessibility tree: ${tree}\ndocument.title: ${title}\n`);

  await expect(wordmark).toHaveAccessibleName(EXPECTED.wordmark);
  expect(title).toBe(EXPECTED.title);
});

// T3 (SPEC B1 and B2) changes two places that exist in the prototype: the Check line of the Watch Setup popover now comes from the
// station's last episode, and the Review pack menu gains the Datasets items. The same two places, pictured on each target.
test('T3: the Watch Setup popover and the Review pack menu', async ({ page }) => {
  await mkdir(path.join(OUT, 't3'), { recursive: true });
  const shot = (selector: string, name: string) =>
    page.locator(selector).screenshot({ path: path.join(OUT, 't3', `${SIDE}-${name}.png`), animations: 'disabled', caret: 'hide', scale: 'css' });

  await open(page, '/?log#station');
  await page.locator('#logbtn').click();
  await expect(page.locator('#logmenu')).toContainText('✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.');
  await shot('#logmenu', 'watch-setup-popover');

  await open(page, '/#review');
  await page.locator('#rlist .pack').click();
  await expect(page.locator('#rlist .pmenu').first()).toBeVisible();
  await expect(page.locator('#rlist [data-panel]')).toHaveCount(TARGET === 'app' ? 2 : 0);
  await shot('#rlist', 'review-pack-menu');
});

// T4 (standing order 14): the manifest of allowed-differences.ts. A mask may hide its own element and no more, so on the app
// each mask's box must be the box of the element it names wherever that element shows, and nothing where it does not.
const MASKS = ALLOWED_DIFFERENCES.filter((e) => e.kind === 'mask');
for (const { width, height } of VIEWPORTS) {
  test(`T4: every mask of the manifest is exactly the box of its own element @${width}`, async ({ page }) => {
    test.skip(TARGET === 'prototype', 'the masked elements are the app\'s; the prototype has none of them');
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    let checked = 0;
    for (const state of STATES.filter((s) => s.screen !== 'gate')) {
      // A fresh page for each state, with nothing kept from the one before: the drivers assume both.
      if (!page.url().startsWith('about:')) await page.evaluate(() => localStorage.clear());
      await page.goto('about:blank');
      await state.drive(page);
      // Train puts a card up at once and replaces it with the server's when the queue answers. An element measured across that swap is gone.
      if (state.name === 'train after pressing Train') await expect(page.locator('#tjob[data-job]')).toBeVisible();
      for (const entry of MASKS.filter((e) => covers(e, state.name, width, 'light'))) {
        const element = page.locator(entry.selector);
        const box = await boxOf(page, entry);
        const label = `${entry.selector} in "${state.name}"`;
        if (!(await element.isVisible())) {
          expect(box, `${label} is not shown, so nothing is masked`).toBeNull();
          continue;
        }
        const own = (await element.boundingBox())!;
        expect(box, label).not.toBeNull();
        for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(box![side] - own[side]), `${label}: ${side} ${box![side]} against ${own[side]}`).toBeLessThan(0.02);
        checked++;
      }
    }
    // Every state behind the gate has the theme button; the four Review states have five more masks each on a desktop.
    // T5: the three Train states have the cloud note and the estimate row, one has the job's box, and the three Drive states of Run have the runner button.
    // T6: the Station and Run states have the mode line, and the Results states the rate cells and the box. On a phone a Results
    // state shows the list or the stage, not both, and by then the list has the model the Train state made, which has no rate: twelve at least.
    expect(checked).toBeGreaterThanOrEqual(17 + 4 + 12 + 6 + 1 + 3 + 12);
  });
}

test('T4: every entry of the manifest pictured on each target', async ({ page }) => {
  // One test drives a state up to four times for every entry, so its time grows with the manifest: 19 entries took 45 s.
  test.setTimeout(ALLOWED_DIFFERENCES.length * 10_000);
  const dir = path.join(OUT, 't4');
  await mkdir(dir, { recursive: true });
  // The state each masked element is pictured in. On a phone the stage is only on screen with a run open, which `detail` asks for.
  const shown: Record<string, { state: string; phone?: string }> = {
    '#theme': { state: 'review list with run selected', phone: '/?edit&detail#review' },
    '#rmeta': { state: 'review list with run selected', phone: '/?edit&detail#review' },
    '#charts': { state: 'review with segment editor open', phone: '/?edit&detail#review' },
    '#rchips': { state: 'review list with run selected' },
    '#rempty': { state: 'review rescued filter' },
    '#rsaved': { state: 'review list with run selected', phone: '/?edit&detail#review' },
    '#lsplit': { state: 'review list with run selected', phone: '/?edit&detail#review' },
    '#rsplit': { state: 'review with segment editor open', phone: '/?edit&detail#review' },
    '#rquality': { state: 'review details drawer open' },
    ...Object.fromEntries([0, 1, 2, 3].map((line) => [`#ragree${line}`, { state: 'run expanded task demo' }])),
    '#tcloudnote': { state: 'train' },
    '#tjob': { state: 'train after pressing Train' },
    '#topts': { state: 'train after pressing Train' },
    '#rconn': { state: 'run idle' },
    // T6
    ...Object.fromEntries([0, 1, 2, 3].map((row) => [`#xrate${row}`, { state: 'results' }])),
    '#xmore': { state: 'results', phone: '/#results' },
    '#modenote': { state: 'station watch' },
    '#runnote': { state: 'run watch' },
    '#runnote-b': { state: 'run watch' },
    // T7
    '#lrun': { state: 'run idle' },
    '#create': { state: 'train' },
    '#enter': { state: 'gate' },
    '#lpill': { state: 'run in progress' },
    '#revents': { state: 'review with segment editor open', phone: '/?edit&detail#review' },
  };
  // The gate state signs the browser out to show the gate; the entries after it need the session back.
  const session = await page.context().cookies();
  // The rate cells of the Results list go first: the Train state pictured later adds models that have not run, which have no rate.
  const rateFirst = (e: (typeof ALLOWED_DIFFERENCES)[number]) => (e.kind === 'mask' && e.selector.startsWith('#xrate') ? 0 : 1);
  for (const [i, entry] of [...ALLOWED_DIFFERENCES.entries()].sort(([, a], [, b]) => rateFirst(a) - rateFirst(b))) {
    const name = `${SIDE}-${i + 1}-${entry.spec}-${entry.kind === 'mask' ? entry.selector.slice(1) : entry.tokens.join('').replace(/^--/, '')}`;
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      if (entry.kind === 'token') {
        await STATES.find((s) => s.name === 'review details drawer open')!.drive(page);
        await page.screenshot({ path: path.join(dir, `${name}-1920-${colorScheme}.png`), animations: 'disabled', caret: 'hide', scale: 'css' });
        continue;
      }
      for (const [width, height] of [[1920, 1072], [390, 844]] as const) {
        await page.setViewportSize({ width, height });
        const where = shown[entry.selector];
        // A fresh page for each state, as in the test above: one driven before may have left Watch mode on, or a run going.
        // The page may still be navigating (a redirect or a reload the last state started), which destroys the context under evaluate.
        // Retry only that error, up to three times, settling the load between tries; any other error fails at once.
        if (!page.url().startsWith('about:')) {
          for (let attempt = 0; ; attempt++) {
            try {
              await page.waitForLoadState('load');
              await page.evaluate(() => localStorage.clear());
              break;
            } catch (error) {
              if (attempt >= 2 || !/Execution context was destroyed|navigation/i.test(String(error))) throw error;
            }
          }
        }
        await page.goto('about:blank');
        await STATES.find((s) => s.name === where.state)!.drive(page);
        if (width === 390 && where.phone) await open(page, where.phone);
        if (entry.selector === '#charts' || entry.selector === '#rsplit') await page.locator('#v-review .stage').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        let box = await boxOf(page, entry);
        // The details drawer is not shown on a phone, so there is nothing of it to picture there.
        if (!box) continue;
        if (box.y + box.height > height) {
          // Below the fold: the wheel scrolls whatever holds it, on either target.
          await page.mouse.move(width / 2, height / 2);
          await page.mouse.wheel(0, box.y + box.height - height + 80);
          const was = box.y;
          await expect.poll(async () => (await boxOf(page, entry))?.y, { timeout: 2_000 }).not.toBe(was).catch(() => {});
          box = (await boxOf(page, entry))!;
        }
        // The prototype's page ends above a place only the app has anything at; there is nothing of it to picture there.
        if (box.y - 60 >= height) continue;
        const pad = 60;
        const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: Math.min(width, box.width + 2 * pad), height: box.height + 2 * pad };
        clip.width = Math.min(clip.width, width - clip.x);
        clip.height = Math.min(clip.height, height - clip.y);
        await page.screenshot({ path: path.join(dir, `${name}-${width}-${colorScheme}.png`), clip, animations: 'disabled', caret: 'hide', scale: 'css' });
      }
      await page.setViewportSize({ width: 1920, height: 1072 });
    }
    if (entry.state === 'gate') {
      await page.context().addCookies(session);
      // The gate is at "/", and the next address differs from it by its hash only, which would load nothing.
      await page.goto('about:blank');
    }
  }
});
