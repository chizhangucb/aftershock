import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { SHORTCUTS } from '../../lib/domain/shortcuts';
import { FIXTURE_FRAMES, framesParquet, realFiles, sendEpisode } from './episodes';
import { announcements, keepAnnouncements } from './announcements';
import { expect, open, saved, test } from './harness';
import { TARGET } from './target';

// SPEC B3 and B10 on Review: the player, its keys, the charts, links, the long list and keyboard access.
// None of it exists in the prototype, so the whole file is the app's.
test.skip(TARGET === 'prototype', 'SPEC B3 and B10 are improvements of the app; the prototype has no player keys, charts, links or windowed list');
test.use({ viewport: { width: 1280, height: 720 }, colorScheme: 'light' });

const tag = { tag: '@review' };
const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const frame = (page: Page) => page.locator('#rframe');
const time = (page: Page) => page.locator('#rt');
const videoReady = (page: Page) => expect.poll(() => page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
const times = (page: Page) => page.evaluate(() => ['#vtop', '#vwr'].map((s) => document.querySelector<HTMLVideoElement>(s)!.currentTime));

/** Numbers this file measures, kept next to the other evidence of the run. */
export function record(name: string, value: unknown) {
  mkdirSync('test-results-allowed/t4', { recursive: true });
  writeFileSync(`test-results-allowed/t4/${name}.json`, JSON.stringify(value, null, 2) + '\n');
  test.info().annotations.push({ type: 'measured', description: `${name}: ${JSON.stringify(value)}` });
}

test('a run without stored frames has one muted line where the charts go', tag, async ({ page }) => {
  await open(page, '/#review');
  const charts = page.locator('#charts');
  await expect(charts).toHaveText('No joint data is stored for this run.');
  await expect(charts).toHaveClass('charts none muted');
  expect((await charts.boundingBox())!.height).toBe(18);
  // It is the last thing in the stage, so nothing above it moved to make room.
  expect(await page.evaluate(() => document.querySelector('#v-review .stage > :nth-last-child(2)')!.id)).toBe('charts');
  await expect(page.locator('#charts svg')).toHaveCount(0);
});

test('muted text on Review reaches 4.5 to 1 on every surface it sits on, in both themes', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  await page.locator('#info').click();
  const worst = () =>
    page.evaluate(() => {
      const rgb = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]: number[]) => {
        const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const probe = document.createElement('i');
      probe.style.color = 'var(--ink-3)';
      document.body.append(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      const surface = (el: Element | null): number[] => {
        for (; el; el = el.parentElement) {
          const bg = rgb(getComputedStyle(el).backgroundColor);
          if (bg.length === 3 || bg[3] === 1) return bg;
        }
        return [255, 255, 255];
      };
      const ratios = [...document.querySelectorAll('header *, #v-review *')]
        .filter((el) => (el as HTMLElement).offsetParent && getComputedStyle(el).color === muted && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        .map((el) => {
          const [a, b] = [lum(rgb(muted)), lum(surface(el))].sort((x, y) => y - x);
          return (a + 0.05) / (b + 0.05);
        });
      return { texts: ratios.length, worst: Math.min(...ratios) };
    });
  const light = await worst();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(17, 19, 24)');
  const dark = await worst();
  record('muted-text-contrast', { light, dark });
  expect(light.texts).toBeGreaterThan(40);
  expect(dark.texts).toBe(light.texts);
  expect(light.worst).toBeGreaterThanOrEqual(4.5);
  expect(dark.worst).toBeGreaterThanOrEqual(4.5);
});

test('Success and Fail read at 4.5 to 1 or better, plain and selected, in both themes', tag, async ({ page }) => {
  await open(page, '/#review');
  const ratio = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const rgb = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]: number[]) => {
        const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const style = getComputedStyle(el);
      const [a, b] = [lum(rgb(style.color)), lum(rgb(style.backgroundColor))].sort((x, y) => y - x);
      return +((a + 0.05) / (b + 0.05)).toFixed(2);
    });
  const measured: Record<string, number> = {};
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Run #1 is failed: Fail is selected and tinted, Success is plain. Then the other way round.
    measured[`${scheme} Fail selected`] = await ratio('#rfail');
    measured[`${scheme} Success plain`] = await ratio('#rok');
    await page.locator('#rok').click();
    await expect(page.locator('#rok')).toHaveClass('btn ok on');
    measured[`${scheme} Success selected`] = await ratio('#rok');
    measured[`${scheme} Fail plain`] = await ratio('#rfail');
    await page.locator('#rfail').click();
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  }
  record('status-text-contrast', measured);
  expect(measured['light Success plain']).toBe(5.23);
  expect(measured['light Success selected']).toBe(4.59);
  for (const [name, value] of Object.entries(measured)) expect(value, name).toBeGreaterThanOrEqual(4.5);
});

test('lane segments take the focus and say what they are, and the play-head is a slider', tag, async ({ page }) => {
  await open(page, '/#review');
  const drive = page.locator('#ldrive .sg');
  await expect(drive.nth(0)).toHaveAttribute('aria-label', 'Policy, 0.0 to 14.3 seconds');
  await expect(drive.nth(1)).toHaveAttribute('aria-label', 'Rescue, 14.3 to 22.8 seconds: recovery to 15.1, then correction');
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('aria-label', 'Reach, 0.0 to 5.0 seconds');
  await expect(page.locator('#lanes .sg')).toHaveCount(6);
  for (const sg of await page.locator('#lanes .sg').all()) {
    await expect(sg).toHaveAttribute('tabindex', '0');
    await expect(sg).toHaveRole('img');
  }
  // Tab from the video reaches the first segment; its tooltip shows as it does under the pointer, and the ring is drawn inside the lane.
  await drive.nth(1).focus();
  await expect(page.locator('#tip')).toHaveText('Recovery · 14.3 s to 15.1 s, Correction · 15.1 s to 22.8 s');
  await page.keyboard.press('Shift+Tab');
  await expect(drive.nth(0)).toBeFocused();
  await expect(page.locator('#tip')).toHaveText('Policy · 0.0 s to 14.3 s');
  await expect(drive.nth(0)).toHaveCSS('outline-style', 'solid');
  await expect(drive.nth(0)).toHaveCSS('outline-offset', '-2px');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#ltask .sg').nth(0)).toBeFocused();

  const head = page.locator('#tl');
  await expect(head).toHaveRole('slider');
  await expect(head).toHaveAttribute('aria-valuetext', '0.0 seconds, frame 0');
  await expect(head).toHaveAttribute('aria-valuemax', '684');
});

test('the pack menu and a dropdown work from the keyboard: arrows move, Escape closes and gives the focus back', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  const pack = page.locator('#rlist .pack');
  const menu = page.locator('#rlist .pmenu').first();
  await pack.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-pack="0"]')).toBeFocused();
  // A letter typed in an open menu is not a shortcut: the run stays failed.
  await page.keyboard.press('s');
  await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-pack="1"]')).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.locator('[data-panel="export"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-pack="0"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.locator('[data-panel="export"]')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(pack).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(page.locator('#rlist .pack b')).toContainText('+ Rules');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.locator('#rlist .pack b')).not.toContainText('+ Rules');

  const reason = page.locator('.rsel[data-dd="r"]');
  await reason.focus();
  await page.keyboard.press('ArrowDown');
  const reasons = page.locator('.fsec .dmenu');
  await expect(reasons).toBeVisible();
  await expect(reasons.locator('[aria-checked="true"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(reasons).toBeHidden();
  await expect(reason).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.locator('.rsel[data-dd="r"]')).toContainText('Grasp slip');
});

test('a save, an undo and a redo are announced in a polite live region, and Saved queues behind Undo instead of replacing it', tag, async ({ page }) => {
  await open(page, '/#review');
  const live = page.locator('#rlive');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  // A log announces what is added to it and leaves the rest unread, so a second message does not cut the first one off.
  await expect(live).toHaveRole('log');
  await expect(live).toHaveAttribute('aria-atomic', 'false');
  await expect(live).toHaveAttribute('aria-relevant', 'additions');
  await expect(live).toHaveText('');
  await page.keyboard.press('s');
  await expect(page.locator('#rok')).toHaveClass('btn ok on');
  await expect(live.locator('span')).toHaveText(['Saved']);
  await keepAnnouncements(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  await saved(page);
  // Both are in the region at once, each its own element, in the order they happened.
  await expect(live.locator('span')).toHaveText(['Saved', 'Undo', 'Saved']);
  expect(await announcements(page)).toEqual(['Undo', 'Saved']);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await saved(page);
  await page.keyboard.press('4');
  await saved(page);
  expect(await announcements(page)).toEqual(['Undo', 'Saved', 'Redo', 'Saved', 'Quality 4 of 5', 'Saved']);
  // The region keeps the last four messages; the ones before leave without being announced.
  await expect(live.locator('span')).toHaveText(['Redo', 'Saved', 'Quality 4 of 5', 'Saved']);
  // It is read by screen readers only.
  expect((await live.boundingBox())!.height).toBeLessThanOrEqual(1);
});

test('Ctrl or Cmd+Shift+Z brings back the edit that was undone, and the database holds it', tag, async ({ page, appServer }) => {
  await open(page, '/#review');
  const outcome = async () => (await appServer!.query<{ outcome: string }>(`select r.outcome from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = 1`))[0].outcome;
  await page.keyboard.press('s');
  await expect(page.locator('#rok')).toHaveClass('btn ok on');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  await saved(page);
  expect(await outcome()).toBe('failed');
  await keepAnnouncements(page);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => announcements(page)).toContain('Redo');
  await expect(page.locator('#rok')).toHaveClass('btn ok on');
  await saved(page);
  expect(await outcome()).toBe('completed_with_help');
  // Nothing is left to bring back: the server answers 409 and the page stays as it is.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await saved(page);
  await expect(page.locator('#rok')).toHaveClass('btn ok on');
});

test('a chosen theme is on the page before any script of the app has run', tag, async ({ page }) => {
  // Without the app's scripts nothing hydrates, so the attribute can only come from the inline script in the head.
  await page.route('**/_next/static/**/*.js', (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('as_theme', 'dark'));
  await page.goto('/#review');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  // The device asks for light here, so the dark palette on the page is the stored choice and nothing else.
  const palette = await page.evaluate(() => {
    const bg = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const chosen = bg();
    delete document.documentElement.dataset.theme;
    return { chosen, device: bg() };
  });
  expect(palette.chosen).not.toBe(palette.device);
  // "System" sets nothing, so the device decides, as before.
  await page.goto('about:blank');
  await page.addInitScript(() => localStorage.setItem('as_theme', 'system'));
  await page.goto('/#review');
  expect(await page.evaluate(() => document.documentElement.dataset.theme ?? null)).toBeNull();
});

test('every control on Review is a target of at least 24 by 24 px', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  await page.locator('#info').click();
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('#v-review button, #v-review [role="slider"], #theme')]
      .filter((el) => el.offsetParent)
      .map((el) => ({ el: el.id || el.className, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 24 || box.height < 24)
      .map(({ el, box }) => `${el} ${box.width}x${box.height}`),
  );
  // The scrub strip is drawn 14 px tall and takes the pointer 24 px tall; the same goes for the handles and the marker below.
  expect(small).toEqual(['tl 742x14']);
  const hit = (selector: string, dx: number, dy: number) =>
    page.evaluate(
      ([s, x, y]) => {
        const box = document.querySelector(s as string)!.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + box.width / 2 + (x as number), box.top + box.height / 2 + (y as number));
        return !!at?.closest(s as string);
      },
      [selector, dx, dy] as const,
    );
  for (const [selector, dx, dy] of [
    ['#tl', 200, -9], ['#tl', 200, 13], ['#ldrive .handle', -11, 0], ['#ldrive .handle', 11, 11],
    ['#ltask .handle[data-i="2"]', 11, 0], ['#ltask .handle[data-i="2"]', 0, 11], ['#fmark', -11, 0], ['#fmark', 11, 8],
  ] as const) {
    expect(await hit(selector, dx, dy), `${selector} takes the pointer at ${dx}, ${dy} from its middle`).toBe(true);
  }
});

test.describe('with a running clock', () => {
  // Video frames and animation frames need real time.
  test.use({ frozen: false });

  test('the frame number and the speed sit next to the time and follow the player', tag, async ({ page }) => {
    await open(page, '/#review');
    await videoReady(page);
    await expect(frame(page)).toHaveText('f 0');
    const [t, meta, ok] = await Promise.all(['#rt', '#rmeta', '#rok'].map(async (s) => (await page.locator(s).boundingBox())!));
    expect(Math.round(meta.x - (t.x + t.width))).toBe(10);
    expect([meta.width, meta.height]).toEqual([132, 30]);

    const lanes = (await page.locator('#lanes').boundingBox())!;
    const strip = (await page.locator('#tl').boundingBox())!;
    await page.mouse.click(Math.round(lanes.x + lanes.width * 0.5), strip.y + strip.height / 2);
    await expect(frame(page)).toHaveText('f 343');
    await expect(time(page)).toHaveText('11.4 s');
    // The box is fixed, so three more digits widened nothing and the buttons at the right stayed put.
    const after = (await page.locator('#rmeta').boundingBox())!;
    expect([after.width, after.height]).toEqual([132, 30]);
    expect((await page.locator('#rok').boundingBox())!).toEqual(ok);
    // Both cameras are on the middle of frame 343.
    for (const at of await times(page)) expect(at).toBeCloseTo(343.5 / 30, 2);

    const rate = page.locator('#rrate');
    await expect(rate).toHaveText('1x');
    await expect(rate).toHaveAccessibleName('Speed 1x');
    await rate.click();
    await expect(rate).toHaveText('2x');
    await rate.click();
    await expect(rate).toHaveText('0.5x');
    await rate.click();
    await expect(rate).toHaveText('1x');
    await expect(page.locator('#play')).toHaveText('▶');
  });

  test('the keyboard drives the player: Space, the arrows with and without Shift, J K L and the brackets', tag, async ({ page }) => {
    await open(page, '/#review');
    await videoReady(page);
    const steps: [string, string, string][] = [
      ['ArrowRight', 'f 1', '0.0 s'], ['ArrowRight', 'f 2', '0.1 s'], ['ArrowLeft', 'f 1', '0.0 s'],
      ['Shift+ArrowRight', 'f 31', '1.0 s'], ['Shift+ArrowLeft', 'f 1', '0.0 s'], ['ArrowLeft', 'f 0', '0.0 s'], ['ArrowLeft', 'f 0', '0.0 s'],
      // Subtask cuts of run #1 at frames 151, 288 and 452, the takeover at 428, the end at 685.
      [']', 'f 151', '5.0 s'], [']', 'f 288', '9.6 s'], [']', 'f 428', '14.3 s'], [']', 'f 452', '15.1 s'], [']', 'f 684', '22.8 s'], [']', 'f 684', '22.8 s'],
      ['[', 'f 452', '15.1 s'], ['[', 'f 428', '14.3 s'],
    ];
    for (const [key, f, t] of steps) {
      await page.keyboard.press(key);
      await expect(frame(page), key).toHaveText(f);
      await expect(time(page), key).toHaveText(t);
    }
    for (const at of await times(page)) expect(at).toBeCloseTo(428.5 / 30, 2);
    await expect(page.locator('#tl')).toHaveAttribute('aria-valuetext', '14.3 seconds, frame 428');

    const play = page.locator('#play');
    await page.keyboard.press('Space');
    await expect(play).toHaveText('❚❚');
    await expect(play).toHaveAccessibleName('Pause');
    await expect.poll(async () => Number((await frame(page).textContent())!.slice(2))).toBeGreaterThan(434);
    await page.keyboard.press('Space');
    await expect(play).toHaveText('▶');
    await expect(play).toHaveAccessibleName('Play');
    expect(await page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);

    await page.keyboard.press('l');
    await expect(play).toHaveText('❚❚');
    await expect(page.locator('#rrate')).toHaveText('2x');
    await page.keyboard.press('l');
    await expect(page.locator('#rrate')).toHaveText('2x');
    await page.keyboard.press('k');
    await expect(play).toHaveText('▶');
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await expect(page.locator('#rrate')).toHaveText('0.5x');
    await expect(play).toHaveText('❚❚');
    await expect.poll(() => page.locator('#vwr').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
    expect(await page.locator('#vwr').evaluate((v: HTMLVideoElement) => Math.round(v.playbackRate * 10) / 10)).toBe(0.5);
    await page.keyboard.press('k');

    // On a run row Space still plays: the row is not picked again, which would rewind.
    await row(page, 0).click();
    await expect(page.locator('#rname')).toHaveText('Run #0');
    await page.keyboard.press(']');
    const cut = await frame(page).textContent();
    expect(cut).not.toBe('f 0');
    await row(page, 0).focus();
    await page.keyboard.press('Space');
    await expect(play).toHaveText('❚❚');
    await page.keyboard.press('k');
    await expect(play).toHaveText('▶');
    expect(Number((await frame(page).textContent())!.slice(2))).toBeGreaterThanOrEqual(Number(cut!.slice(2)));
  });

  test('N and P step through the runs the filter shows, S F and E label the run, and no key fires while typing', tag, async ({ page }) => {
    await open(page, '/#review');
    const name = page.locator('#rname');
    await expect(name).toHaveText('Run #1');
    await page.keyboard.press('n');
    await expect(name).toHaveText('Run #2');
    await expect(row(page, 2)).toHaveClass('run on');
    await page.keyboard.press('p');
    await page.keyboard.press('p');
    await expect(name).toHaveText('Run #0');
    await page.keyboard.press('p');
    await expect(name).toHaveText('Run #0');
    await page.locator('[data-f="failed"]').click();
    await page.keyboard.press('n');
    await expect(name).toHaveText('Run #1');
    await page.keyboard.press('n');
    await expect(name).toHaveText('Run #10');
    await page.locator('[data-f="all"]').click();

    await page.keyboard.press('s');
    await expect(page.locator('#rok')).toHaveClass('btn ok on');
    // Run #10 was rescued, so a success there is one with help: the green dot with the orange ring.
    await expect(row(page, 10).locator('.dot')).toHaveClass('dot s h');
    await page.keyboard.press('f');
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await page.keyboard.press('e');
    await expect(page.locator('#editp')).toBeVisible();
    await expect(page.locator('#edit')).toHaveAttribute('aria-pressed', 'true');

    // In the run name and in a dropdown's text field every one of these is a letter.
    await name.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('fen sp ] [ ?');
    await expect(name).toHaveText('fen sp ] [ ?');
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await expect(page.locator('#editp')).toBeVisible();
    await expect(page.locator('#sheet')).toBeHidden();
    await page.keyboard.press('Enter');
    await page.locator('.rsel[data-dd="r"]').click();
    await page.locator('.fsec .addr').click();
    await page.keyboard.type('knse');
    await expect(page.locator('.fsec .newr')).toHaveValue('knse');
    await expect(page.locator('#rname')).toHaveText('fen sp ] [ ?');
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await expect(page.locator('#editp')).toBeHidden();
  });

  test('? opens the shortcut sheet, which lists every key from the one table, keeps the focus and closes on Escape', tag, async ({ page }) => {
    await open(page, '/#review');
    const sheet = page.locator('#sheet');
    await expect(sheet).toBeHidden();
    await row(page, 3).focus();
    await page.keyboard.press('?');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveRole('dialog');
    await expect(sheet).toHaveAccessibleName('Keyboard shortcuts');
    expect(await sheet.locator('tr').evaluateAll((rows) => rows.map((r) => [r.querySelector('kbd')!.textContent, r.querySelector('td')!.textContent]))).toEqual(
      ['Playback', 'Runs', 'Labels', 'Help'].flatMap((group) => SHORTCUTS.filter((s) => s.group === group).map((s) => [s.show, s.does])),
    );
    expect(SHORTCUTS.map((s) => s.show)).toEqual(['Space', '←', '→', 'Shift ←', 'Shift →', 'J', 'K', 'L', '[', ']', 'N', 'P', 'S', 'F', 'E', 'Ctrl Z', 'Ctrl Shift Z', 'C', '1', '2', '3', '4', '5', '0', 'U', 'X', '?']);

    // The focus is inside and stays inside; the keys under it do nothing to the run.
    const inside = () => page.evaluate(() => !!document.activeElement?.closest('#sheet'));
    expect(await inside()).toBe(true);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await inside()).toBe(true);
    }
    await page.keyboard.press('s');
    await page.keyboard.press('n');
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await expect(page.locator('#rname')).toHaveText('Run #1');

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(row(page, 3)).toBeFocused();
    await page.locator('#keys').click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press('?');
    await expect(sheet).toBeHidden();
    await page.keyboard.press('?');
    await page.locator('#sheet-close').click();
    await expect(sheet).toBeHidden();
  });

  test('a link opens its run at its time, the address follows the run and the pause, Back and Forward work, and an unknown run changes nothing', tag, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await open(page, '/#review');
    await videoReady(page);
    // Until the viewer does something, the address is the one that was typed.
    await expect(page).toHaveURL(/#review$/);

    await row(page, 0).click();
    await expect(page).toHaveURL(/#review\/[0-9a-f-]{36}\?t=0$/);
    const run0 = /#review\/([0-9a-f-]{36})/.exec(page.url())![1];
    await row(page, 1).click();
    const run1 = /#review\/([0-9a-f-]{36})/.exec(page.url())![1];
    expect(run1).not.toBe(run0);
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(new RegExp(`#review/${run1}\\?t=1\\.03$`));
    await page.keyboard.press('Space');
    await expect(page.locator('#play')).toHaveText('❚❚');
    await page.keyboard.press('Space');
    await expect(page.locator('#play')).toHaveText('▶');
    const paused = Number((await frame(page).textContent())!.slice(2));
    await expect(page).toHaveURL(new RegExp(`\\?t=${Number((paused / 30).toFixed(2))}$`.replace('.', '\\.')));
    expect(await page.evaluate(() => history.length), 'the address was replaced, not pushed').toBeLessThanOrEqual(2);

    // A hash typed into the open page.
    await page.evaluate((hash) => (location.hash = hash), `#review/${run0}?t=1.5`);
    await expect(page.locator('#rname')).toHaveText('Run #0');
    await expect(frame(page)).toHaveText('f 45');
    await expect(time(page)).toHaveText('1.5 s');
    await expect(row(page, 0)).toHaveClass('run on');

    // A fresh page.
    await page.goto('about:blank');
    await open(page, `/#review/${run1}?t=12.4`);
    await expect(page.locator('#rname')).toHaveText('Run #1');
    await expect(frame(page)).toHaveText('f 372');
    await expect(time(page)).toHaveText('12.4 s');
    // Each clip is on its own frame 372: the two files differ in length by a third of a millisecond.
    await expect.poll(async () => (await times(page)).map((t) => Math.floor(t * 30 + 0.01))).toEqual([372, 372]);
    await expect(page).toHaveURL(new RegExp(`#review/${run1}\\?t=12\\.4$`));

    await page.locator('nav a[href="#train"]').click();
    await expect(page.locator('#v-train')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#v-review')).toBeVisible();
    await expect(page.locator('#rname')).toHaveText('Run #1');
    await expect(frame(page)).toHaveText('f 372');
    await page.goForward();
    await expect(page.locator('#v-train')).toBeVisible();

    // A link to a run of another pack opens that pack.
    await page.goto('about:blank');
    await open(page, '/#review');
    await page.locator('#rlist .pack').click();
    await page.locator('#rlist [data-pack="1"]').click();
    const other = await page.locator('#rlist .pack b').textContent();
    await page.locator('#rlist .run').nth(2).click();
    const link = page.url();
    const title = await page.locator('#rname').textContent();
    await page.goto('about:blank');
    await open(page, link.replace(/\?t=.*/, '?t=0.5'));
    await expect(page.locator('#rlist .pack b')).toHaveText(other!);
    await expect(page.locator('#rname')).toHaveText(title!);
    await expect(frame(page)).toHaveText('f 15');

    await page.goto('about:blank');
    await open(page, '/#review/00000000-0000-4000-8000-000000000000?t=5');
    await expect(page.locator('#v-review')).toBeVisible();
    await expect(page.locator('#rname')).toHaveText('Run #1');
    await expect(frame(page)).toHaveText('f 0');
    await page.goto('about:blank');
    await open(page, '/#review/not-a-run?t=abc');
    await expect(page.locator('#rname')).toHaveText('Run #1');
    expect(errors).toEqual([]);
  });

  test('the charts read joint state and the sent and policy action from the stored frames by range requests, follow the play-head and read out under the pointer', tag, async ({ page, baseURL }) => {
    const { runId, index } = await sendEpisode(page, baseURL!, realFiles());
    // Review would open on this run, the one unlabelled run there is. Confirmed, it waits in the list like any other.
    expect((await page.request.post(`/api/runs/${runId}/confirm`, { data: { id: crypto.randomUUID() } })).status()).toBe(200);
    const ranges: string[] = [];
    const scripts: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/frames.parquet')) ranges.push(`${request.method()} ${request.headers().range ?? 'whole file'}`);
      if (request.resourceType() === 'script') scripts.push(request.url());
    });
    await open(page, '/#review');
    const before = scripts.length;
    await page.evaluate((hash) => (location.hash = hash), `#review/${runId}?t=0`);
    await expect(page.locator('#rname')).toHaveText(`Run #${index}`);

    // The box has its full height while the table loads, so nothing moves when the lines arrive.
    const charts = page.locator('#charts');
    expect((await charts.boundingBox())!.height).toBe(330);
    await expect(page.locator('#chart-state path.cline')).toHaveCount(6);
    expect((await charts.boundingBox())!.height).toBe(330);
    expect(scripts.length, 'the parquet reader is loaded when a run with frames opens, not with the page').toBeGreaterThan(before);
    // 79 KB of frames: one ranged request. A file over 512 KB is read footer first and then by column.
    expect(ranges).toEqual([`GET bytes=0-${framesParquet().length - 1}`]);
    record('frames-parquet-ranges', { file_bytes: framesParquet().length, requests: ranges });

    // One line per joint, each in its own series color; sent solid and policy dashed in the action chart.
    const strokes = await page.locator('#chart-state path.cline').evaluateAll((paths) => paths.map((p) => getComputedStyle(p).stroke));
    expect(strokes).toEqual(['rgb(42, 120, 214)', 'rgb(235, 104, 52)', 'rgb(27, 175, 122)', 'rgb(237, 161, 0)', 'rgb(232, 123, 164)', 'rgb(0, 131, 0)']);
    await expect(page.locator('#chart-state .cjoint')).toHaveText(['j1', 'j2', 'j3', 'j4', 'j5', 'j6']);
    await expect(page.locator('#chart-action figcaption')).toHaveText('Action · j1Sent to the robotPolicy');
    await expect(page.locator('#chart-action path.sent')).toHaveCSS('stroke', 'rgb(22, 25, 31)');
    await expect(page.locator('#chart-action path.policy')).toHaveCSS('stroke', 'rgb(79, 123, 232)');
    await expect(page.locator('#chart-action path.policy')).toHaveCSS('stroke-dasharray', '5px, 3px');
    // The fixture's values at frame 0: state sin(0) = 0, and the policy drives, so sent equals policy.
    await expect(page.locator('#cread')).toHaveText('0.0 s · f 0 · state 0.000 · sent 0.020 · policy 0.020');

    // The play-head runs through both charts at the frame the player is on.
    await page.keyboard.press(']');
    const f = Number((await frame(page).textContent())!.slice(2));
    expect(f).toBeGreaterThan(0);
    await page.locator('#cread').scrollIntoViewIfNeeded();
    const plot = (await page.locator('#chart-state .plot').boundingBox())!;
    for (const chart of ['#chart-state', '#chart-action']) {
      const head = (await page.locator(`${chart} .chead`).boundingBox())!;
      expect(Math.abs(head.x + head.width / 2 - (plot.x + 1 + ((plot.width - 2) * f) / (FIXTURE_FRAMES - 1)))).toBeLessThan(1.5);
    }
    await expect(page.locator('#cread')).toContainText(`f ${f} ·`);

    // Past the takeover at frame 400 the human's action leaves the policy's: frame 500 of the fixture.
    await page.mouse.move(plot.x + 1 + ((plot.width - 2) * 500) / (FIXTURE_FRAMES - 1), plot.y + 40);
    await page.mouse.move(plot.x + 1 + ((plot.width - 2) * 500) / (FIXTURE_FRAMES - 1), plot.y + 40);
    await expect(page.locator('#cread')).toHaveText('16.7 s · f 500 · state 0.187 · sent 0.417 · policy 0.205');
    await expect(page.locator('#chart-action .chover')).toBeVisible();
    await page.mouse.click(plot.x + 1 + ((plot.width - 2) * 500) / (FIXTURE_FRAMES - 1), plot.y + 40);
    await expect(frame(page)).toHaveText('f 500');
    await page.mouse.move(0, 0);

    // Another joint in the action chart.
    await page.locator('.cjoint[data-joint="3"]').click();
    await expect(page.locator('#chart-action figcaption b')).toHaveText('Action · j4');
    await expect(page.locator('.cjoint[data-joint="3"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#chart-state path.cline.on')).toHaveCSS('stroke', 'rgb(237, 161, 0)');

    // Dark steps of the same hues on the dark surface.
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('#chart-state path.cline').first()).toHaveCSS('stroke', 'rgb(57, 135, 229)');
    await page.emulateMedia({ colorScheme: 'light' });

    // A seeded run again: one line, no charts.
    await row(page, 1).click();
    await expect(charts).toHaveText('No joint data is stored for this run.');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the frame number is one line under the control row and the row is as wide as before', tag, async ({ page }) => {
    await open(page, '/?detail#review');
    const [meta, ctrls, ok, fail] = await Promise.all(['#rmeta', '.ctrls', '#rok', '#rfail'].map(async (s) => (await page.locator(s).boundingBox())!));
    expect([meta.x, meta.y, meta.height]).toEqual([ctrls.x, ctrls.y + ctrls.height, 14]);
    await expect(page.locator('#rframe')).toHaveText('f 0');
    await expect(page.locator('#rrate')).toBeHidden();
    // Success and Fail still share the row evenly, to its right end.
    expect(Math.abs(ok.width - fail.width)).toBeLessThan(12);
    await saved(page);
  });
});
