import { expect, open, test } from './harness';
import { TARGET } from './target';

test.use({ viewport: { width: 1280, height: 720 } });

test('the wordmark is a button named AfterShock that opens the account menu', { tag: '@shell' }, async ({ page }) => {
  test.skip(TARGET === 'prototype', 'allowed difference of SPEC A.10: the prototype names the wordmark "AfterShock menu"');
  await open(page, '/#review');
  const wordmark = page.getByRole('button', { name: 'AfterShock', exact: true });
  await expect(wordmark).toHaveId('mebtn');
  await expect(page.locator('#memenu')).toBeHidden();
  await wordmark.click();
  await expect(wordmark).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('menuitem', { name: 'My account' }).click();
  await expect(page.locator('#memenu')).toBeHidden();
  await expect(page.locator('#v-account')).toBeVisible();
  await expect(page.locator('#v-review')).toBeHidden();
});

test('the page title is AfterShock on the app and on the gate', { tag: '@shell' }, async ({ page }) => {
  test.skip(TARGET === 'prototype', 'allowed difference of SPEC A.10: the prototype is titled "AfterShock prototype"');
  await open(page, '/');
  await expect(page).toHaveTitle('AfterShock');
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page).toHaveTitle('AfterShock');
});

test('no hash opens Review and the nav marks the current screen', { tag: '@shell' }, async ({ page }) => {
  await open(page, '/');
  await expect(page.locator('nav a[aria-current]')).toHaveText('Review');
  await page.locator('nav a[href="#train"]').click();
  await expect(page.locator('nav a[aria-current]')).toHaveText('Train');
  await expect(page.locator('#v-train')).toBeVisible();
});

test('the window wears the mode color and the theme-color meta follows it', { tag: '@shell' }, async ({ page }) => {
  await open(page, '/#account');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'drive');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#4f7be8');
  await open(page, '/?log#account');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'log');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#8b7cf6');
  expect(await page.evaluate(() => localStorage.getItem('as_mode'))).toBe('log');
});

test('New API key replaces the key and the note', { tag: '@account' }, async ({ page }) => {
  await open(page, '/#account');
  await expect(page.locator('#key')).toHaveText('aftr_••••••••3f9c');
  await expect(page.locator('#keynote')).toHaveText('shown once');
  await page.locator('#newkey').click();
  // The prototype makes up a short random key; the app shows the real one the server issued.
  await expect(page.locator('#key')).toHaveText(TARGET === 'app' ? /^aftr_[A-Za-z0-9_-]{32}$/ : /^aftr_[a-z0-9]{1,12}$/);
  await expect(page.locator('#keynote')).toHaveText('copy it now, it is shown once');
});

test('a wrong password shows the error line and leaves the gate closed', { tag: '@gate' }, async ({ page }) => {
  test.skip(TARGET === 'prototype', 'the gate is the app\'s; the test-only prototype server has no password');
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Enter' }).click();
  await expect(page.locator('small')).toHaveText('Wrong password');
  expect(await page.context().cookies()).toEqual([]);
});

test('My account lists the company, the station and the key', { tag: '@account' }, async ({ page }) => {
  await open(page, '/#account');
  await expect(page.locator('#v-account h2')).toHaveText('My account');
  await expect(page.locator('#v-account dt')).toHaveText(['Company', 'Stations', 'API key']);
  await expect(page.locator('#v-account dd').nth(0)).toHaveText('Chad Tube Pick');
  await expect(page.locator('#v-account dd').nth(1)).toHaveText('so101-01');
  await expect(page.locator('#v-account dd').nth(1)).toHaveClass('mono');
});

test('Connect your agent opens to the command that adds the MCP server', { tag: '@account' }, async ({ page }) => {
  await open(page, '/#account');
  const details = page.locator('#v-account details');
  const command = details.locator('pre');
  await expect(details.locator('summary')).toHaveText('Connect your agent');
  await expect(command).toBeHidden();
  await details.locator('summary').click();
  await expect(details).toHaveJSProperty('open', true);
  await expect(command).toBeVisible();
  // The host is the one thing that may differ from the prototype: SPEC A.7 asks for a placeholder until the domain is picked.
  await expect(command).toHaveText(/^claude mcp add --transport http aftershock https:\/\/\S+ --header "Authorization: Bearer YOUR_KEY"$/);
  await details.locator('summary').click();
  await expect(command).toBeHidden();
});
