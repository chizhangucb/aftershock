import { expect, open, test } from './harness';

test.use({ viewport: { width: 1280, height: 720 } });

test('the wordmark menu closes on a second click, on Escape and on a click outside', { tag: '@account' }, async ({ page }) => {
  await open(page, '/#review');
  const wordmark = page.locator('#mebtn');
  const menu = page.locator('#memenu');
  await expect(menu).toBeHidden();
  await expect(wordmark).toHaveAttribute('aria-expanded', 'false');

  await wordmark.click();
  await expect(menu).toBeVisible();
  // The app lists the stations and "+ New station" below it; the prototype has this one item.
  await expect(menu.getByRole('menuitem').first()).toHaveText('My account');
  await expect(wordmark).toHaveAttribute('aria-expanded', 'true');
  await wordmark.click();
  await expect(menu).toBeHidden();
  await expect(wordmark).toHaveAttribute('aria-expanded', 'false');

  await wordmark.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(wordmark).toHaveAttribute('aria-expanded', 'false');

  await wordmark.click();
  await expect(menu).toBeVisible();
  await page.locator('#v-review').click({ position: { x: 600, y: 600 } });
  await expect(menu).toBeHidden();
  await expect(wordmark).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#v-review')).toBeVisible();
});
