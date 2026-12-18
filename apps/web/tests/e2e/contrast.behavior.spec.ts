import type { Page } from '@playwright/test';
import { lowContrastText, ownContrast } from './contrast';
import { SCHEMES, advance, expect, open, test } from './harness';
import { STATES } from './states';
import { TARGET } from './target';

// SPEC B9 and B10: text is at least 4.5 to 1 on every screen in both themes. The prototype's palette misses that in places.
test.skip(TARGET === 'prototype', 'SPEC B9 and B10 are improvements of the app; the prototype keeps its palette');

const tag = { tag: '@contrast' };

/** States that show text the reference states of states.ts do not. */
const MORE: Record<string, (page: Page) => Promise<void>> = {
  'the wordmark menu with the new station field': async (page) => {
    await open(page, '/#review');
    await page.locator('#mebtn').click();
    await expect(page.locator('#stlist button')).toHaveCount(1);
    await page.locator('#stadd').click();
    await page.locator('#stname').fill('so101-02');
  },
  'Station with the Drive setup menu open': async (page) => {
    await open(page, '/#station');
    await page.locator('#autobtn').click();
  },
  'Run with a person driving': async (page) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 2000);
    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Human');
  },
  'Train on Dream-1, whose two cards both warn': async (page) => {
    await open(page, '/#train');
    await page.locator('#tbase').selectOption({ label: 'Dream-1 · base' });
    await expect(page.locator('#tmeth .twarn:not([data-unsupported])')).toHaveCount(2);
    // The estimate answers a moment later and adds a third line to the chosen card: no runner trains this family. Wait for it, so it is measured every time.
    await expect(page.locator('#tmeth [data-unsupported]')).toHaveCount(1);
    await page.locator('[data-open="rec"]').click();
    await page.locator('#topts summary').click();
  },
  'Results with the receipt and each tab': async (page) => {
    await open(page, '/#results');
    if (page.viewportSize()!.width <= 760) await page.locator('[data-xp="0"]').click();
    await page.locator('#rbtn').click();
  },
  'My account with a new key and the agent command': async (page) => {
    await open(page, '/#account');
    await page.locator('#v-account details summary').click();
    await page.locator('#newkey').click();
    await expect(page.locator('#keynote')).toHaveText('copy it now, it is shown once');
  },
};
const TABS = ['outcomes', 'progress', 'rescues', 'failures', 'compare', 'ab', 'smooth', 'stations', 'viewer'];

for (const scheme of SCHEMES) {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    test(`no text is under 4.5 to 1 on any screen, ${scheme} at ${viewport.width}`, tag, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });
      const found: Record<string, unknown> = {};
      const look = async (name: string) => {
        const low = await lowContrastText(page);
        if (low.length) found[name] = low;
      };
      for (const state of STATES) {
        await page.goto('about:blank');
        await state.drive(page);
        await look(state.name);
        if (state.name === 'gate') await page.context().addCookies(saved);
        else await page.evaluate(() => localStorage.clear());
      }
      for (const [name, drive] of Object.entries(MORE)) {
        await page.goto('about:blank');
        await drive(page);
        await look(name);
        if (name.startsWith('Results')) {
          for (const tab of TABS) {
            await page.locator(`#xtab-${tab}`).click();
            await expect(page.locator(`#xpanel[data-tab="${tab}"]`)).toBeVisible();
            await look(`Results, the ${tab} tab`);
          }
        }
        await page.evaluate(() => localStorage.clear());
      }
      expect(found).toEqual({});
    });
  }
}
let saved: Awaited<ReturnType<import('@playwright/test').BrowserContext['cookies']>> = [];
test.beforeEach(async ({ page }) => {
  saved = await page.context().cookies();
});

test('the label of a filled button is at least 4.5 to 1 on its fill in both themes: Run, Train and Start', tag, async ({ page }) => {
  const measured: Record<string, number> = {};
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, '/#run');
    measured[`${scheme} Run`] = await ownContrast(page, '#lrun');
    await page.locator('#model').selectOption('__ab');
    measured[`${scheme} Start`] = await ownContrast(page, '#abstart');
    await open(page, '/#train');
    measured[`${scheme} Train`] = await ownContrast(page, '#create');
  }
  // White on the light accent as in the prototype; the dark accent is too light for white, so its label is the dark background color.
  expect(measured).toEqual({ 'light Run': 5.9, 'light Start': 5.9, 'light Train': 5.9, 'dark Run': 6.96, 'dark Start': 6.96, 'dark Train': 6.96 });
  await expect(page.locator('#create')).toHaveCSS('color', 'rgb(17, 19, 24)');
});

test('the Enter button of the gate is at least 4.5 to 1 in both themes', tag, async ({ page }) => {
  await page.context().clearCookies();
  const measured: Record<string, number> = {};
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await page.locator('form[action="/__login"]').waitFor();
    measured[scheme] = await ownContrast(page, '#enter');
    expect(await lowContrastText(page)).toEqual([]);
  }
  expect(measured).toEqual({ light: 5.9, dark: 6.96 });
  await page.context().addCookies(saved);
});

test('the Policy and Human pills over the camera read at 4.5 to 1 or better in both themes', tag, async ({ page }) => {
  const measured: Record<string, number> = {};
  const both = async (pill: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      measured[`${scheme} ${pill}`] = await ownContrast(page, '#lpill');
    }
  };
  await open(page, '/#run');
  await page.locator('#lrun').click();
  await advance(page, 2000);
  await expect(page.locator('#lpill')).toHaveText('Policy');
  await both('Policy');
  await page.locator('#ltake').click();
  await expect(page.locator('#lpill')).toHaveText('Human');
  await both('Human');
  for (const [name, value] of Object.entries(measured)) expect(value, name).toBeGreaterThanOrEqual(4.5);
  expect(measured['light Policy']).toBe(5.33);
});

test('warning lines on the training cards read at 4.5 to 1 or better in both themes', tag, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('#tbase').selectOption({ label: 'Dream-1 · base' });
  const ratio = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const rgb = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]: number[]) => {
        const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(el.closest('.type')!).backgroundColor))].sort((x, y) => y - x);
      return +((a + 0.05) / (b + 0.05)).toFixed(2);
    });
  const measured: Record<string, number> = {};
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    measured[`${scheme} full`] = await ratio('#tmeth [data-m="full"] .twarn');
    measured[`${scheme} lora`] = await ratio('#tmeth [data-m="lora"] .twarn >> nth=0');
  }
  for (const [name, value] of Object.entries(measured)) expect(value, name).toBeGreaterThanOrEqual(4.5);
});
