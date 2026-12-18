import type { Page } from '@playwright/test';
import { TARGET } from './target';
import { chipsAre, advance, expect, open, test } from './harness';

// What one screen does to another. Every selector exists on the prototype too.

test.use({ viewport: { width: 1280, height: 720 } });

const TAG = { tag: '@cross' };

async function nav(page: Page, route: string) {
  await page.locator(`nav a[href="#${route}"]`).click();
  await expect(page.locator(`#v-${route}`)).toBeVisible();
}

async function runOnce(page: Page, outcome: '#lok' | '#lfail') {
  await page.locator('#lrun').click();
  await advance(page, 2000);
  await page.locator('#lrun').click();
  await page.locator(outcome).click();
  await expect(page.locator('#lpill')).toHaveText('Ready');
}

const wallClock = (page: Page) => page.evaluate(() => new Date().toTimeString().slice(0, 5));
const reviewPack = (page: Page) => page.locator('#rlist .pack');

test('a run clicked in Results is the run Review opens, in its own pack', TAG, async ({ page }) => {
  await open(page, '/#results');
  await page.locator('[data-xo="2"]').click();
  const row = page.locator('[data-xr="2:5"]');
  await expect(row.locator('.nm')).toHaveText('#5');
  const time = await row.locator('.t').innerText();
  const outcome = await row.locator('.dot').getAttribute('class');
  await row.click();

  await expect(page).toHaveURL(/#review$/);
  await expect(page.locator('#v-review')).toHaveClass(/\bdetail\b/);
  await expect(reviewPack(page).locator('b')).toHaveText('Model run pi0.5 LoRA v1b');
  await expect(reviewPack(page).locator('small')).toHaveText('Oct 25 · 20 runs');
  await expect(page.locator('#rlist .run.on')).toHaveCount(1);
  await expect(page.locator('#rlist .run.on')).toHaveAttribute('data-e', '5');
  await expect(page.locator('#rlist .run.on .dot')).toHaveClass(outcome!);
  await expect(page.locator('#rname')).toHaveText('Run #5');
  await expect(page.locator('#rwhen')).toHaveText(`Oct 25, ${time}`);

  await nav(page, 'results');
  await page.locator('[data-xo="0"]').click();
  await page.locator('[data-xr="0:17"]').click();
  await expect(reviewPack(page).locator('b')).toHaveText('Model run pi0.5 LoRA v2');
  await expect(page.locator('#rlist .run.on')).toHaveAttribute('data-e', '17');
  await expect(page.locator('#rname')).toHaveText('Run #17');
});

test('a run saved on Run is in the Review list of the pack it ran for', TAG, async ({ page }) => {
  await open(page, '/#run');
  const time = await wallClock(page);
  await runOnce(page, '#lok');
  await nav(page, 'review');
  await expect(reviewPack(page).locator('b')).toHaveText('Model run pi0.5 LoRA v2');
  await expect(reviewPack(page).locator('small')).toHaveText('Oct 26 · 41 runs');
  await expect(page.locator('#rlist .chip').first()).toHaveText('All 41');
  const saved = page.locator('#rlist .run[data-e="40"]');
  await expect(saved.locator('.nm')).toHaveText('#40');
  await expect(saved.locator('.dot')).toHaveClass('dot s');
  await expect(saved.locator('.t')).toHaveText(time);
  await saved.click();
  await expect(page.locator('#rname')).toHaveText('Run #40');
  await expect(page.locator('#rwhen')).toHaveText(`Oct 26, ${time}`);

  await nav(page, 'run');
  await page.locator('#planner').selectOption('Rules');
  await runOnce(page, '#lfail');
  await nav(page, 'review');
  await expect(reviewPack(page).locator('b')).toHaveText('Model run pi0.5 LoRA v2 + Rules');
  await expect(reviewPack(page).locator('small')).toHaveText('Today · 1 run');
  await chipsAre(page, [1, 0, 1], [1, 0, 0, 1]);
  await expect(page.locator('#rlist .run')).toHaveCount(1);
  await expect(page.locator('#rlist .run.on')).toHaveAttribute('data-e', '0');
  await expect(page.locator('#rlist .run.on .dot')).toHaveClass('dot f');
  await expect(page.locator('#rname')).toHaveText('Run #0');
  await expect(page.locator('#rwhen')).toHaveText(`Today, ${time}`);

  await reviewPack(page).click();
  const items = page.locator('#rlist .pmenu').getByRole('menuitemradio');
  await expect(items.locator('small')).toHaveText(['Oct 26 · 41 runs', 'Oct 26 · 20 runs', 'Oct 25 · 20 runs', 'Oct 24 · 20 runs', 'Today · 1 run']);
  await expect(items.last()).toHaveAttribute('aria-checked', 'true');
});

test('a pack that Train filed as Not run yet gets its runs in Results after Run uses that model', TAG, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('#create').click();
  await nav(page, 'results');
  const trained = page.locator('.xpack').filter({ hasText: 'pi0.5 LoRA v3' });
  await expect(trained.locator('small')).toHaveText('Not run yet');
  await expect(trained.locator('.xrate')).toHaveCount(0);

  await nav(page, 'review');
  await reviewPack(page).click();
  await expect(page.locator('#rlist .pmenu').getByRole('menuitemradio').filter({ hasText: 'pi0.5 LoRA v3' })).toHaveCount(0);

  await nav(page, 'run');
  await page.locator('#model').selectOption('pi0.5 LoRA v3');
  await runOnce(page, '#lok');
  await runOnce(page, '#lfail');
  await expect(page.locator('#lcount')).toHaveText('1/2 done');

  await nav(page, 'results');
  await expect(page.locator('.xpack small').filter({ hasText: 'Not run yet' })).toHaveCount(0);
  await expect(trained.locator('small')).toHaveText('Today · 2 runs');
  // SPEC B6: the app puts the count and the range under the percent, and lists model runs by day, newest first; the prototype keeps list order.
  await expect(trained.locator(TARGET === 'app' ? '.xrate b' : '.xrate')).toHaveText('50%');
  const seeded = ['pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules', 'pi0.5 LoRA v1b', 'pi0.5 LoRA v1'];
  await expect(page.locator('.xpack .pk b')).toHaveText(TARGET === 'app' ? ['pi0.5 LoRA v3', ...seeded] : [...seeded, 'pi0.5 LoRA v3']);
  await page.locator('[data-xo="4"]').click();
  await expect(page.locator('#xlist .run .nm')).toHaveText(['#0', '#1']);
  await expect(page.locator('#xlist .run .dot')).toHaveClass(['dot s', 'dot f']);
  await page.locator('[data-xp="4"]').click();
  await expect(page.locator('#xstage .rhead b')).toHaveText('pi0.5 LoRA v3');
  await expect(page.locator('#xstage .rhead .mono.muted')).toHaveText('Today');

  await page.locator('[data-xr="4:1"]').click();
  await expect(reviewPack(page).locator('b')).toHaveText('Model run pi0.5 LoRA v3');
  await expect(reviewPack(page).locator('small')).toHaveText('Today · 2 runs');
  await expect(page.locator('#rlist .run.on')).toHaveAttribute('data-e', '1');
});
