import { expect, open, test } from './harness';
import { TARGET } from './target';

// SPEC B11: one muted line that says what the mode means and which controls it hides, on Station and on Run.
test.skip(TARGET !== 'app', 'the prototype changes the screens between modes without a word');

const DRIVE = 'Drive: AfterShock runs your robot and records every run.';
const WATCH = 'Watch: your software drives, AfterShock only records. Model, planner and Run controls are hidden.';

test('Station and Run say in one line what the mode means and which controls it hides', { tag: '@station' }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '/#station');
  const station = page.locator('#modenote');
  await expect(station).toHaveText(DRIVE);
  // It lies in the gap under the mode row: the hardware row is where it was, 22 px under the row.
  const bar = (await page.locator('#v-station .modebar').boundingBox())!;
  const note = (await station.boundingBox())!;
  const hardware = (await page.locator('#v-station .hw').boundingBox())!;
  expect(note.y).toBeCloseTo(bar.y + bar.height + 3, 1);
  expect(note.height).toBe(16);
  expect(hardware.y).toBeCloseTo(bar.y + bar.height + 22, 1);
  expect(await station.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.locator('#stmode [data-mode="log"]').click();
  await expect(station).toHaveText(WATCH);
  expect(await station.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.locator('nav a', { hasText: 'Run' }).click();
  const run = page.locator('#runnote');
  await expect(run).toHaveText(WATCH);
  await expect(page.locator('#runnote-b')).toBeHidden();
  await expect(page.locator('#model')).toBeHidden();
  await expect(page.locator('#planner')).toBeHidden();
  await expect(page.locator('#lrun')).toBeHidden();
  const tool = (await page.locator('#v-run .tool').boundingBox())!;
  expect((await run.boundingBox())!.y).toBeCloseTo(tool.y - 20, 1);

  await page.locator('nav a', { hasText: 'Station' }).click();
  await page.locator('#stmode [data-mode="drive"]').click();
  await page.locator('nav a', { hasText: 'Run' }).click();
  await expect(run).toHaveText(DRIVE);
  await expect(page.locator('#model')).toBeVisible();
});

test('on a phone the line on Run is two pieces inside the padding, and the page is no longer than before', { tag: '@run' }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/?log#run');
  await expect(page.locator('#runnote')).toHaveText('Watch: your software drives, AfterShock only records.', { useInnerText: true });
  await expect(page.locator('#runnote-b')).toHaveText('Model, planner and Run controls are hidden.');
  const live = (await page.locator('#v-run .live').boundingBox())!;
  const first = (await page.locator('#runnote').boundingBox())!;
  const second = (await page.locator('#runnote-b').boundingBox())!;
  expect([first.y, first.height]).toEqual([live.y - 15, 14]);
  expect([second.y, second.height]).toEqual([live.y + live.height + 1, 14]);
  for (const id of ['#runnote', '#runnote-b']) expect(await page.locator(id).evaluate((el) => el.scrollWidth <= el.clientWidth), `${id} is not cut`).toBe(true);
  // Both pieces are inside the 16 px padding of the screen, so nothing scrolls that did not before.
  expect(await page.locator('#v-run').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);

  // On Station the line takes two lines in the gap under the mode row.
  await open(page, '/?log#station');
  const note = (await page.locator('#modenote').boundingBox())!;
  const bar = (await page.locator('#v-station .modebar').boundingBox())!;
  expect([note.y, note.height]).toEqual([bar.y + bar.height, 22]);
  // Two lines of 11 px, both inside the box.
  expect(await page.locator('#modenote').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rows = [...new Set([...range.getClientRects()].map((r) => Math.round(r.top)))];
    return [rows.length, el.scrollWidth <= el.clientWidth, range.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1.5];
  })).toEqual([2, true, true]);

  await page.evaluate(() => localStorage.setItem('as_mode', 'drive'));
  await page.goto('about:blank');
  await open(page, '/#run');
  await expect(page.locator('#runnote')).toHaveText('Drive: AfterShock runs your robot and records every run.');
  await expect(page.locator('#runnote-b')).toHaveCount(0);
});
