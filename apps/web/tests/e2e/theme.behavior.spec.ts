import type { Page } from '@playwright/test';
import { expect, open, test } from './harness';
import { TARGET } from './target';

// SPEC B9: the header theme button. The prototype follows the device and has no button.
test.skip(TARGET === 'prototype', 'SPEC B9 is an improvement of the app; the prototype has no theme button');

const tag = { tag: '@header' };
const LIGHT_BG = 'rgb(246, 247, 249)';
const DARK_BG = 'rgb(17, 19, 24)';
const glow = (page: Page) => page.evaluate(() => getComputedStyle(document.body, '::after').boxShadow);
const theme = (page: Page) => page.evaluate(() => [document.documentElement.dataset.theme ?? null, localStorage.getItem('as_theme')]);

/** Where everything else in the header sits, with the theme button there and with it taken out. */
const others = (page: Page) =>
  page.evaluate(() => {
    const boxes = () =>
      [...document.querySelectorAll('header, header .me, header #mebtn, header nav, header nav a, header .ds')].map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y, width, height];
      });
    const holder = document.querySelector<HTMLElement>('header .thm')!;
    const withButton = boxes();
    holder.style.display = 'none';
    const without = boxes();
    holder.style.display = '';
    return { withButton, without };
  });

test('the theme button goes from System to Light to Dark, is kept in this browser, and moves nothing else in the header', tag, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/#review');
  const button = page.locator('#theme');
  const body = page.locator('body');

  // System: no attribute, the device decides, as in the prototype.
  await expect(button).toHaveAccessibleName('Theme: System. Switch to Light');
  expect(await theme(page)).toEqual([null, 'system']);
  await expect(body).toHaveCSS('background-color', DARK_BG);
  const darkGlow = await glow(page);
  expect(darkGlow).not.toBe('none');

  await button.click();
  await expect(button).toHaveAccessibleName('Theme: Light. Switch to Dark');
  expect(await theme(page)).toEqual(['light', 'light']);
  await expect(body).toHaveCSS('background-color', LIGHT_BG);
  await expect(page.locator('#rt')).toHaveCSS('color', 'rgb(103, 110, 127)');
  // The mode glow is drawn from the light palette's mode color now.
  const lightGlow = await glow(page);
  expect(lightGlow).not.toBe('none');
  expect(lightGlow).not.toBe(darkGlow);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#4f7be8');

  await button.click();
  await expect(button).toHaveAccessibleName('Theme: Dark. Switch to System');
  expect(await theme(page)).toEqual(['dark', 'dark']);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(body).toHaveCSS('background-color', DARK_BG);
  expect(await glow(page)).not.toBe(lightGlow);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#6b91f0');

  // Watch mode changes the glow in the chosen theme too.
  await page.locator('nav a[href="#station"]').click();
  const driveGlow = await glow(page);
  await page.locator('#stmode [data-mode="log"]').click();
  await expect.poll(() => glow(page)).not.toBe(driveGlow);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#a597ff');
  await page.locator('#stmode [data-mode="drive"]').click();

  // Kept across a reload and on every screen.
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await expect(button).toHaveAccessibleName('Theme: Dark. Switch to System');
  await expect(body).toHaveCSS('background-color', DARK_BG);
  for (const route of ['station', 'run', 'review', 'train', 'results', 'account']) {
    await page.evaluate((hash) => (location.hash = hash), '#' + route);
    await expect(page.locator(`#v-${route}`)).toBeVisible();
    await expect(button).toBeVisible();
  }

  await button.click();
  await expect(button).toHaveAccessibleName('Theme: System. Switch to Light');
  expect(await theme(page)).toEqual([null, 'system']);
  await expect(body).toHaveCSS('background-color', LIGHT_BG);

  // 24 by 24 px, in the gap after the nav; with it or without it every other header box is the same, down to a squeezed 800 px.
  const box = (await button.boundingBox())!;
  expect([box.width, box.height]).toEqual([24, 24]);
  for (const width of [1920, 1280, 800, 390]) {
    await page.setViewportSize({ width, height: 720 });
    const { withButton, without } = await others(page);
    expect(withButton, `header boxes at ${width} px`).toEqual(without);
    await expect(button).toBeInViewport({ ratio: 1 });
    const overlaps = await page.evaluate(() => {
      const a = document.querySelector('#theme')!.getBoundingClientRect();
      return [...document.querySelectorAll('header #mebtn, header nav a, header .ds')].filter((el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      }).length;
    });
    expect(overlaps, `the button covers nothing at ${width} px`).toBe(0);
  }
});

test('the button is reached with Tab and pressed with Enter or Space', tag, async ({ page }) => {
  await open(page, '/#review');
  const button = page.locator('#theme');
  await page.locator('nav a[href="#results"]').focus();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await theme(page)).toEqual(['light', 'light']);
  // Space on a focused button presses the button; it is not Review's play key here.
  await page.keyboard.press('Space');
  expect(await theme(page)).toEqual(['dark', 'dark']);
  await expect(page.locator('#play')).toHaveText('▶');
});
