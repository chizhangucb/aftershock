import type { Page } from '@playwright/test';
import { expect, open, test } from './harness';
import { TARGET } from './target';

// SPEC B10: the area of a control that takes the pointer is at least 24 by 24 CSS px (WCAG 2.5.8), on a desktop and on a phone.
test.skip(TARGET === 'prototype', 'SPEC B10 is an improvement of the app; the prototype draws several controls under 24 px');

/**
 * Every control on the page whose pointer area is under 24 px in either direction. The area is found by asking the page what
 * lies 11.5 px from the middle of the control, so an area that a control extends past its drawn box counts.
 * Left out: a link inside a sentence, which WCAG exempts, and the lane segments and the play-head strip of the Review timeline,
 * whose heights (16, 10 and 14 px) are the prototype's timeline itself; each has a keyboard path and a text alternative.
 */
const smallTargets = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const controls = 'button, a[href], input, select, textarea, summary, [role=button], [role=radio], [role=tab], [role=menuitem], [role=menuitemradio]';
    for (const el of document.querySelectorAll<HTMLElement>(controls)) {
      if (el.closest('[hidden], [aria-hidden=true]') || (el as HTMLButtonElement).disabled) continue;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || style.visibility === 'hidden' || style.pointerEvents === 'none') continue;
      if (el.matches('a') && style.display === 'inline') continue;
      // A checkbox or radio is pressed through its label.
      const target = el.matches('input[type=checkbox], input[type=radio]') ? (el.closest('label') ?? el) : el;
      const r = target.getBoundingClientRect();
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
      if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
      const mine = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (target.contains(hit) || hit.contains(target) && hit === target);
      };
      // Covered at its middle by something else, a sticky header say: not a target where it is now.
      if (!mine(cx, cy)) continue;
      const tall = r.height >= 23.5 || (mine(cx, cy - 11.5) && mine(cx, cy + 11.5));
      const wide = r.width >= 23.5 || (mine(cx - 11.5, cy) && mine(cx + 11.5, cy));
      if (!tall || !wide) out.push(`${el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + el.className} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20)}"`);
    }
    return out;
  });

const SCREENS: Record<string, (page: Page) => Promise<void>> = {
  'Station in Drive with the setup menu': async (page) => {
    await open(page, '/#station');
    await page.locator('#autobtn').click();
  },
  'Station in Watch with the setup popover': async (page) => {
    await open(page, '/?log#station');
    await page.locator('#logbtn').click();
  },
  'Run with both panels open': async (page) => {
    await open(page, '/#run');
    await page.locator('#critsum').click();
    await page.locator('#plan > summary').click();
  },
  'Review with the editor': (page) => open(page, '/?edit&detail#review'),
  'Review, the list': (page) => open(page, '/#review'),
  'Train with every card open': async (page) => {
    await open(page, '/#train');
    await page.locator('[data-open="teleop"]').click();
    await page.locator('[data-open="rec"]').click();
    await page.locator('[data-open="teleop0"]').click();
    await page.locator('#topts summary').click();
  },
  'Results with the receipt': async (page) => {
    await open(page, '/#results');
    if (page.viewportSize()!.width <= 760) await page.locator('[data-xp="0"]').click();
    await page.locator('#rbtn').click();
  },
  'My account': async (page) => {
    await open(page, '/#account');
    await page.locator('#v-account details summary').click();
  },
  'the wordmark menu with the new station field': async (page) => {
    await open(page, '/#review');
    await page.locator('#mebtn').click();
    await expect(page.locator('#stlist button')).toHaveCount(1);
    await page.locator('#stadd').click();
  },
};

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`every control takes the pointer over at least 24 by 24 px at ${viewport.width}`, { tag: '@targets' }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const found: Record<string, string[]> = {};
    for (const [name, drive] of Object.entries(SCREENS)) {
      await page.goto('about:blank');
      await drive(page);
      const small = (await smallTargets(page)).filter((line) => !/^i\.sg |^#tl /.test(line));
      if (small.length) found[name] = small;
      await page.evaluate(() => localStorage.clear());
    }
    expect(found).toEqual({});
  });
}
