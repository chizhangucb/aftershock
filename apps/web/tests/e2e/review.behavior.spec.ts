import type { Page } from '@playwright/test';
import { chipsAre, expect, open, test } from './harness';
import { TARGET } from './target';

// Every selector and string here exists on the prototype too, so the same file runs against either target.
// At 1280 wide the lanes are 820 px starting at x = 355, which makes tenths of the run land on whole pixels.
test.use({ viewport: { width: 1280, height: 720 }, colorScheme: 'light' });

const tag = { tag: '@review' };
// The app's green is a step darker than the prototype's, for contrast (SPEC B10; allowed-differences.ts).
const OK = TARGET === 'app' ? 'rgb(28, 124, 68)' : 'rgb(31, 138, 76)';
const BAD = 'rgb(194, 54, 47)';
const POLICY = 'rgb(79, 123, 232)';
const RESCUE = 'rgb(227, 154, 45)';
const HOVER = 'rgb(238, 242, 251)';

const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const cells = (page: Page, table: number, r: number) => page.locator('#editp table').nth(table).locator('tbody tr').nth(r).locator('td');

/** Viewport point at a fraction of the run, on the vertical middle of an element inside the lanes. */
async function at(page: Page, frac: number, selector = '#lanes') {
  const lanes = (await page.locator('#lanes').boundingBox())!;
  const el = (await page.locator(selector).boundingBox())!;
  return { x: Math.round(lanes.x + lanes.width * frac), y: Math.round(el.y + el.height / 2) };
}

async function dragTo(page: Page, handle: string, frac: number) {
  const box = (await page.locator(handle).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const to = await at(page, frac);
  await page.mouse.move(to.x, to.y, { steps: 4 });
}

test('the pack selector lists every pack and switching pack changes the list', tag, async ({ page }) => {
  await open(page, '/#review');
  const pack = page.locator('#rlist .pack');
  await expect(pack.locator('.dtag')).toHaveText('Model run');
  await expect(pack.locator('b')).toHaveText('Model run pi0.5 LoRA v2');
  await expect(pack.locator('small')).toHaveText('Oct 26 · 40 runs');
  const menu = page.locator('#rlist .pmenu');
  await expect(menu).toBeHidden();

  await pack.click();
  await expect(pack).toHaveAttribute('aria-expanded', 'true');
  const items = menu.getByRole('menuitemradio');
  await expect(items.locator('b')).toHaveText(['pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules example', 'pi0.5 LoRA v1b example', 'pi0.5 LoRA v1 example']);
  await expect(items.locator('small')).toHaveText(['Oct 26 · 40 runs', 'Oct 26 · 20 runs', 'Oct 25 · 20 runs', 'Oct 24 · 20 runs']);
  await expect(items.locator('.tag')).toHaveText(['example', 'example', 'example']);
  await expect(items.first()).toHaveAttribute('aria-checked', 'true');
  await expect(menu.locator('.dtag')).toHaveCount(0);

  await page.locator('#rwhen').click();
  await expect(menu).toBeHidden();
  await expect(pack).toHaveAttribute('aria-expanded', 'false');

  await pack.click();
  await items.nth(2).click();
  await expect(menu).toBeHidden();
  await expect(pack.locator('b')).toHaveText('Model run pi0.5 LoRA v1b');
  await expect(pack.locator('small')).toHaveText('Oct 25 · 20 runs');
  await chipsAre(page, [20, 10, 10], [20, 10, 0, 10]);
  // A pack opens on its first failed run.
  await expect(page.locator('#rlist .run.on .dot')).toHaveClass('dot f');
  await expect(page.locator('#rwhen')).toContainText('Oct 25, ');
});

test('the filter chips count and filter the runs', tag, async ({ page }) => {
  await open(page, '/#review');
  const chip = (f: string) => page.locator(`#rlist .chip[data-f="${f}"]`);
  await chipsAre(page, [40, 9, 9], [40, 31, 0, 9]);
  await expect(chip('all')).toHaveClass('chip on');
  await expect(page.locator('#rlist .run')).toHaveCount(40);

  // The prototype's second chip lists the rescued runs. The app's chip there is Helped (SPEC B15, allowed-differences.ts):
  // runs completed with help, of which the seed has none.
  await chip('rescued').click();
  await expect(chip('rescued')).toHaveClass('chip on');
  await expect(chip('all')).toHaveClass(/^chip ?$/);
  await expect(page.locator('#rlist .run .nm')).toHaveText(TARGET === 'app' ? [] : ['#1', '#10', '#15', '#16', '#17', '#24', '#26', '#28', '#38']);

  await chip('failed').click();
  await expect(page.locator('#rlist .run')).toHaveCount(9);
  await expect(page.locator('#rlist .run .dot.f')).toHaveCount(9);

  await chip('all').click();
  await expect(page.locator('#rlist .run')).toHaveCount(40);
});

test('a list row shows the outcome dot, the name, the drive bar and the time', tag, async ({ page }) => {
  await open(page, '/#review');
  await expect(row(page, 0).locator('.dot')).toHaveCSS('background-color', OK);
  await expect(row(page, 0).locator('.nm')).toHaveText('#0');
  await expect(row(page, 0).locator('.nm')).toHaveClass('nm muted mono');
  await expect(row(page, 0).locator('.t')).toHaveText('08:36');
  await expect(row(page, 0)).toHaveAttribute('title', '08:36');
  await expect(row(page, 0).locator('.bar i')).toHaveCount(1);
  await expect(row(page, 0).locator('.bar i')).toHaveCSS('background-color', POLICY);

  await expect(row(page, 1).locator('.dot')).toHaveCSS('background-color', BAD);
  const bar = row(page, 1).locator('.bar i');
  await expect(bar).toHaveCount(2);
  await expect(bar.nth(0)).toHaveCSS('background-color', POLICY);
  await expect(bar.nth(1)).toHaveCSS('background-color', RESCUE);
  expect(await bar.nth(0).getAttribute('style')).toMatch(/^width: ?62\.4817518248175\d*%;?$/);

  await expect(row(page, 1)).toHaveClass('run on');
  await expect(row(page, 1)).toHaveCSS('background-color', HOVER);
  await expect(row(page, 0)).toHaveClass(/^run ?$/);
  await row(page, 0).click();
  await expect(row(page, 0)).toHaveClass('run on');
  await expect(page.locator('#rlist .run.on')).toHaveCount(1);
  await expect(page.locator('#rname')).toHaveText('Run #0');
  await expect(page.locator('#rwhen')).toHaveText('Oct 26, 08:36');
});

test('the run is renamed in place and Enter confirms', tag, async ({ page }) => {
  await open(page, '/#review');
  const name = page.locator('#rname');
  await expect(name).toHaveText('Run #1');
  await expect(name).toHaveAttribute('title', 'Click to rename');
  await expect(page.locator('#rwhen')).toHaveText('Oct 26, 08:37');

  await name.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Slip at lift');
  await expect(row(page, 1).locator('.nm')).toHaveText('Slip at lift');
  await expect(row(page, 1).locator('.nm')).toHaveClass('nm muted');
  await expect(row(page, 1)).toHaveAttribute('title', 'Slip at lift · 08:37');
  await expect(page.locator('#backrun')).toHaveText('Slip at lift');
  await page.keyboard.press('Enter');
  await expect(name).not.toBeFocused();
  await expect(name).toHaveText('Slip at lift');

  // The name survives a visit to another run.
  await row(page, 0).click();
  await expect(name).toHaveText('Run #0');
  await row(page, 1).click();
  await expect(name).toHaveText('Slip at lift');

  await name.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect(row(page, 1).locator('.nm')).toHaveText('#1');
  await expect(row(page, 1).locator('.nm')).toHaveClass('nm muted mono');
  await page.keyboard.press('Enter');
  await expect(name).toHaveText('Run #1');
});

test.describe('with a running clock', () => {
  // Playback needs real time.
  test.use({ frozen: false });

  test('the video plays and pauses with the wrist picture in picture and the time counts', tag, async ({ page }) => {
    await open(page, '/#review');
    const top = page.locator('#vtop');
    const wrist = page.locator('#vwr');
    await expect(top).toHaveAttribute('src', 'img/run1_top.mp4');
    await expect(top).toHaveAttribute('poster', 'img/run1_top.jpg');
    await expect(wrist).toHaveAttribute('src', 'img/run1_wrist.mp4');
    await expect(wrist).toHaveClass('pip');
    const big = (await top.boundingBox())!;
    const small = (await wrist.boundingBox())!;
    expect(big.width).toBe(820);
    expect(Math.round(small.width)).toBe(197);
    expect(Math.round(big.x + big.width - (small.x + small.width))).toBe(10);
    expect(Math.round(big.y + big.height - (small.y + small.height))).toBe(10);

    const play = page.locator('#play');
    const time = page.locator('#rt');
    await expect(play).toHaveText('▶');
    await expect(play).toHaveAttribute('aria-label', 'Play');
    await expect(time).toHaveText('0.0 s');
    await expect(time).toHaveClass('mono muted');

    await play.click();
    await expect(play).toHaveText('❚❚');
    await expect(time).not.toHaveText('0.0 s');
    await expect.poll(() => wrist.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    await play.click();
    await expect(play).toHaveText('▶');
    expect(await top.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    expect(await wrist.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await expect(time).toHaveText(/^\d+\.\d s$/);

    // Opening another run rewinds.
    await row(page, 0).click();
    await expect(time).toHaveText('0.0 s');
    await expect(page.locator('#tlhead')).toHaveAttribute('style', /left: ?0%/);
  });

  test('a click on the scrub strip moves the play-head', tag, async ({ page }) => {
    await open(page, '/#review');
    await expect(page.locator('#tl')).toHaveAttribute('title', 'Click to move the playhead');
    await expect(page.locator('#tlhead')).toHaveAttribute('style', /left: ?0%/);
    await expect.poll(() => page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
    const p = await at(page, 0.5, '#tl');
    await page.mouse.click(p.x, p.y);
    // Frame 343 of 685.
    await expect(page.locator('#rt')).toHaveText('11.4 s');
    const lanes = (await page.locator('#lanes').boundingBox())!;
    await expect.poll(async () => Math.round((await page.locator('#tlhead').boundingBox())!.x - lanes.x)).toBe(411);
    await expect(page.locator('#play')).toHaveText('▶');
  });
});

test('the lanes show who drove, the subtasks, and a failure marker on failed runs only', tag, async ({ page }) => {
  await open(page, '/#review');
  const drive = page.locator('#ldrive .sg');
  await expect(drive).toHaveCount(2);
  await expect(drive.nth(0)).toHaveClass('sg b');
  await expect(drive.nth(1)).toHaveClass('sg e');
  await expect(drive.nth(0)).toHaveCSS('background-color', POLICY);
  await expect(drive.nth(1)).toHaveCSS('background-color', RESCUE);
  await expect(page.locator('#ldrive')).toHaveCSS('height', '16px');

  const task = page.locator('#ltask .sg');
  await expect(task).toHaveCount(4);
  await expect(task.nth(0)).toHaveClass('sg t0');
  await expect(task.nth(3)).toHaveClass('sg t3');
  await expect(task.nth(0)).toHaveCSS('background-color', 'rgb(211, 198, 248)');
  await expect(page.locator('#ltask')).toHaveCSS('height', '10px');
  await expect(page.locator('#lanes .handle')).toHaveCount(0);

  const mark = page.locator('#fmark');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveCSS('border-top-color', BAD);
  await expect(mark).toHaveAttribute('data-tip', 'Grasp slip · 12.9 s');
  expect(await mark.getAttribute('style')).toMatch(/left: ?56\.6423/);

  await row(page, 0).click();
  await expect(mark).toBeHidden();
  await expect(drive).toHaveCount(1);

  // Judging a clean run as failed puts the marker in the middle, with no reason yet.
  await page.locator('#rfail').click();
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('data-tip', 'Failed · 5.6 s');
  await page.locator('#rok').click();
  await expect(mark).toBeHidden();
});

test('hovering a segment or the failure marker shows the tooltip', tag, async ({ page }) => {
  await open(page, '/#review');
  const tip = page.locator('#tip');
  await expect(tip).toBeHidden();

  let p = await at(page, 0.8, '#ldrive');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toBeVisible();
  // The app names the part of the rescue under the pointer (SPEC B16): this point is in the correction, after the split at 15.1 s.
  await expect(tip).toHaveText(TARGET === 'app' ? 'Correction · 15.1 s to 22.8 s' : 'Rescue · 14.3 s to 22.8 s');
  await expect(tip).toHaveCSS('left', `${p.x + 12}px`);
  await expect(tip).toHaveCSS('top', `${p.y - 30}px`);

  p = await at(page, 0.3, '#ldrive');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toHaveText('Policy · 0.0 s to 14.3 s');

  for (const [frac, text] of [
    [0.1, 'Reach · 0.0 s to 5.0 s'],
    [0.3, 'Grasp · 5.0 s to 9.6 s'],
    [0.5, 'Lift · 9.6 s to 15.1 s'],
    [0.8, 'Hold · 15.1 s to 22.8 s'],
  ] as const) {
    p = await at(page, frac, '#ltask');
    await page.mouse.move(p.x, p.y);
    await expect(tip).toHaveText(text);
  }

  await page.locator('#fmark').hover();
  await expect(tip).toHaveText('Grasp slip · 12.9 s');

  p = await at(page, 0.5, '#tl');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toBeHidden();

  p = await at(page, 0.8, '#ldrive');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toBeVisible();
  await page.locator('#rwhen').hover();
  await expect(tip).toBeHidden();
});

test('Success and Fail judge the run', tag, async ({ page }) => {
  await open(page, '/#review');
  const ok = page.locator('#rok');
  const fail = page.locator('#rfail');
  await expect(ok).toHaveText('Success');
  await expect(fail).toHaveText('Fail');
  await expect(fail).toHaveClass('btn bad on');
  await expect(fail).toHaveCSS('background-color', 'rgb(251, 233, 232)');
  await expect(ok).toHaveClass(/^btn ok ?$/);

  await ok.click();
  await expect(ok).toHaveClass('btn ok on');
  await expect(ok).toHaveCSS('background-color', 'rgb(228, 244, 234)');
  await expect(fail).toHaveClass(/^btn bad ?$/);
  // A success on a rescued run is one with help; the app adds an orange ring to its green dot (SPEC B15).
  await expect(row(page, 1).locator('.dot')).toHaveClass(TARGET === 'app' ? 'dot s h' : 'dot s');
  await chipsAre(page, [40, 9, 8], [40, 31, 1, 8]);
  await expect(page.locator('#fmark')).toBeHidden();

  await fail.click();
  await expect(fail).toHaveClass('btn bad on');
  await expect(row(page, 1).locator('.dot')).toHaveClass('dot f');
  await chipsAre(page, [40, 9, 9], [40, 31, 0, 9]);
  // The marker comes back where the first pass put it.
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · 12.9 s');
});

test('the pencil opens the edit panel with the drive and subtask tables', tag, async ({ page }) => {
  await open(page, '/#review');
  const panel = page.locator('#editp');
  const edit = page.locator('#edit');
  await expect(panel).toBeHidden();
  await expect(edit).toHaveAttribute('aria-label', 'Edit');
  await edit.click();
  await expect(panel).toBeVisible();
  await expect(edit).toHaveClass('iconbtn on');
  await expect(page.locator('#lanes')).toHaveClass('lanes editing');

  await expect(panel.locator('table').first().locator('thead th')).toHaveText(['', 'Start', 'End', 'Length', 'Frames', '']);
  await expect(cells(page, 0, 0)).toHaveText(['Policy', '0.0 s', '14.3 s', '14.3 s', '428 f', '']);
  await expect(cells(page, 0, 1)).toHaveText(['Rescue', '14.3 s', '22.8 s', '8.6 s', '257 f', '']);
  await expect(cells(page, 0, 0).locator('.sw')).toHaveCSS('background-color', POLICY);
  await expect(cells(page, 0, 1).locator('.sw')).toHaveCSS('background-color', RESCUE);
  await expect(panel.locator('tr.sub th')).toHaveText('Subtasks');

  await expect(panel.locator('.tcell .rsel')).toHaveText([/^reach\s*$/, /^grasp\s*$/, /^lift\s*$/, /^hold\s*$/]);
  await expect(cells(page, 0, 3).nth(1)).toHaveText('0.0 s');
  await expect(cells(page, 0, 3).nth(2)).toHaveText('5.0 s');
  await expect(cells(page, 0, 3).nth(3)).toHaveText('5.0 s');
  await expect(cells(page, 0, 3).nth(4)).toHaveText('151 f');
  await expect(cells(page, 0, 6).nth(1)).toHaveText('15.1 s');
  await expect(cells(page, 0, 6).nth(4)).toHaveText('233 f');
  await expect(panel.locator('.tdel')).toHaveCount(4);
  await expect(panel.locator('.tdel').nth(1)).toHaveAttribute('aria-label', 'Delete grasp');
  await expect(panel.locator('#addseg')).toHaveText('+ Subtask');

  await edit.click();
  await expect(panel).toBeHidden();
  await expect(edit).toHaveClass(/^iconbtn ?$/);
  await expect(page.locator('#lanes')).toHaveClass(/^lanes ?$/);
});

test('a subtask row picks its name from the dropdown or adds a new one', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  const cell = page.locator('#editp .tcell');
  const first = cell.nth(0);
  const menu = first.locator('.dmenu');
  await expect(menu).toBeHidden();

  await cell.nth(1).locator('.rsel').click();
  await expect(cell.nth(1).locator('.rsel')).toHaveAttribute('aria-expanded', 'true');
  await expect(cell.nth(1).locator('.dmenu').getByRole('menuitemradio')).toHaveText(['reach', 'grasp ✓', 'lift', 'hold']);

  // Opening another dropdown closes this one.
  await first.locator('.rsel').click();
  await expect(cell.nth(1).locator('.dmenu')).toBeHidden();
  await expect(cell.nth(1).locator('.rsel')).toHaveAttribute('aria-expanded', 'false');
  await expect(menu.getByRole('menuitemradio')).toHaveText(['reach ✓', 'grasp', 'lift', 'hold']);
  await expect(menu.locator('.addr')).toHaveText('+ Add subtask');
  await expect(menu.locator('.newr')).toBeHidden();
  await page.locator('#rwhen').click();
  await expect(menu).toBeHidden();

  await first.locator('.rsel').click();
  await menu.getByRole('menuitemradio').nth(3).click();
  await expect(menu).toBeHidden();
  await expect(first.locator('.rsel')).toHaveText(/^hold\s*$/);
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Hold · 0.0 s to 5.0 s');

  await first.locator('.rsel').click();
  await expect(menu.getByRole('menuitemradio')).toHaveText(['reach', 'grasp', 'lift', 'hold ✓']);
  await menu.locator('.addr').click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('.addr')).toBeHidden();
  const input = menu.locator('.newr');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', 'New subtask');

  // Escape drops the half-typed name.
  await input.fill('regr');
  await input.press('Escape');
  await expect(menu).toBeHidden();
  await expect(first.locator('.rsel')).toHaveText(/^hold\s*$/);

  await first.locator('.rsel').click();
  await expect(menu.locator('.addr')).toBeVisible();
  await menu.locator('.addr').click();
  await input.fill('regrasp');
  await input.press('Enter');
  await expect(menu).toBeHidden();
  await expect(first.locator('.rsel')).toHaveText(/^regrasp\s*$/);
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Regrasp · 0.0 s to 5.0 s');
  // The new name is offered to every row from now on.
  await cell.nth(1).locator('.rsel').click();
  await expect(cell.nth(1).locator('.dmenu').getByRole('menuitemradio')).toHaveText(['reach', 'grasp ✓', 'lift', 'hold', 'regrasp']);
});

test('× deletes a subtask and + Subtask splits the last one', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  const names = page.locator('#editp .tcell .rsel');
  await page.locator('#editp .tdel').nth(1).click();
  await expect(names).toHaveText([/^reach\s*$/, /^lift\s*$/, /^hold\s*$/]);
  // The deleted time goes to the subtask before it.
  await expect(cells(page, 0, 3)).toHaveText([/^reach/, '0.0 s', '9.6 s', '9.6 s', '288 f', '×']);
  await expect(page.locator('#ltask .sg')).toHaveCount(3);

  // Deleting the first one gives its time to the next.
  await page.locator('#editp .tdel').nth(0).click();
  await expect(names).toHaveText([/^lift\s*$/, /^hold\s*$/]);
  await expect(cells(page, 0, 3)).toHaveText([/^lift/, '0.0 s', '15.1 s', '15.1 s', '452 f', '×']);

  await page.locator('#editp .tdel').nth(1).click();
  await expect(names).toHaveText([/^lift\s*$/]);
  await expect(cells(page, 0, 3)).toHaveText([/^lift/, '0.0 s', '22.8 s', '22.8 s', '685 f', '']);
  await expect(page.locator('#editp .tdel')).toHaveCount(0);

  // The new half takes the first subtask name not in use.
  await page.locator('#addseg').click();
  await expect(names).toHaveText([/^lift\s*$/, /^reach\s*$/]);
  await expect(cells(page, 0, 3)).toHaveText([/^lift/, '0.0 s', '11.4 s', '11.4 s', '343 f', '×']);
  await expect(cells(page, 0, 4)).toHaveText([/^reach/, '11.4 s', '22.8 s', '11.4 s', '342 f', '×']);
  await expect(page.locator('#ltask .sg').nth(1)).toHaveAttribute('data-tip', 'Reach · 11.4 s to 22.8 s');
  await expect(page.locator('#ltask .handle')).toHaveCount(1);
});

test('the Failure section shows time, subtask and a reason dropdown', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  const sec = page.locator('#editp .fsec');
  await expect(sec.locator('h4')).toHaveText('Failure');
  await expect(sec.locator('h4')).toHaveCSS('color', BAD);
  await expect(sec.locator('thead th')).toHaveText(['Time', 'Subtask', 'Reason']);
  await expect(cells(page, 1, 0).nth(0)).toHaveText('12.9 s');
  await expect(cells(page, 1, 0).nth(1)).toHaveText('lift');
  const reason = sec.locator('.rsel');
  await expect(reason).toHaveText(/^Grasp slip\s*$/);

  await reason.click();
  const menu = sec.locator('.dmenu');
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Grasp slip ✓', 'No grasp', 'Dropped after lift', "Can't reach"]);
  await expect(menu.locator('.addr')).toHaveText('+ Add reason');
  await menu.getByRole('menuitemradio').nth(1).click();
  await expect(reason).toHaveText(/^No grasp\s*$/);
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'No grasp · 12.9 s');

  await reason.click();
  await menu.locator('.addr').click();
  const input = menu.locator('.newr');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', 'New reason');
  await input.fill('Tube rolled');
  await input.press('Enter');
  await expect(reason).toHaveText(/^Tube rolled\s*$/);
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Tube rolled · 12.9 s');
  await reason.click();
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach", 'Tube rolled ✓']);

  // Only failed runs have the section.
  await page.locator('#rok').click();
  await expect(sec).toHaveCount(0);
  await page.locator('#rfail').click();
  await expect(sec.locator('.rsel')).toHaveText(/^Tube rolled\s*$/);
});

test('boundary handles drag in edit mode and show the time while dragging', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  const tip = page.locator('#tip');
  // The app has one more handle there, for the split of the rescue (SPEC B16); it draws nothing of its own.
  await expect(page.locator('#ldrive .handle:not(.split)')).toHaveCount(1);
  await expect(page.locator('#ltask .handle')).toHaveCount(3);
  // The line is drawn the same on both; the app takes the pointer 24 px wide around it (SPEC B10), the prototype 12 px.
  await expect(page.locator('#ltask .handle').first()).toHaveCSS('width', TARGET === 'app' ? '24px' : '12px');
  await expect(page.locator('#ltask .handle').first()).toHaveCSS('cursor', 'ew-resize');

  // Frame 137 of 685 is two tenths of the run.
  await dragTo(page, '#ltask .handle[data-i="1"]', 0.2);
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('4.6 s');
  await page.mouse.up();
  await expect(tip).toBeHidden();
  await expect(cells(page, 0, 3)).toHaveText([/^reach/, '0.0 s', '4.6 s', '4.6 s', '137 f', '×']);
  await expect(cells(page, 0, 4)).toHaveText([/^grasp/, '4.6 s', '9.6 s', '5.0 s', '151 f', '×']);
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 4.6 s');

  // A boundary stops one frame short of the next one.
  await dragTo(page, '#ltask .handle[data-i="1"]', 0.9);
  await expect(tip).toHaveText('9.6 s');
  await page.mouse.up();
  await expect(cells(page, 0, 3)).toHaveText([/^reach/, '0.0 s', '9.6 s', '9.6 s', '287 f', '×']);
  await expect(cells(page, 0, 4)).toHaveText([/^grasp/, '9.6 s', '9.6 s', '0.0 s', '1 f', '×']);

  // Moving the takeover also redraws the run's bar in the list.
  await dragTo(page, '#ldrive .handle:not(.split)', 0.4);
  await expect(tip).toHaveText('9.1 s');
  await page.mouse.up();
  await expect(cells(page, 0, 0)).toHaveText(['Policy', '0.0 s', '9.1 s', '9.1 s', '274 f', '']);
  await expect(cells(page, 0, 1)).toHaveText(['Rescue', '9.1 s', '22.8 s', '13.7 s', '411 f', '']);
  await expect(row(page, 1).locator('.bar i').nth(0)).toHaveAttribute('style', /width: ?40%/);
  await expect(page.locator('#ldrive .sg').nth(1)).toHaveAttribute('data-tip', 'Rescue · 9.1 s to 22.8 s');
});

test('the failure marker drags in edit mode only', tag, async ({ page }) => {
  await open(page, '/#review');
  const tip = page.locator('#tip');
  await dragTo(page, '#fmark', 0.2);
  await page.mouse.up();
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · 12.9 s');

  await page.locator('#edit').click();
  await expect(page.locator('#fmark')).toHaveCSS('border-top-width', '7px');
  await dragTo(page, '#fmark', 0.2);
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('4.6 s');
  await page.mouse.up();
  await expect(tip).toBeHidden();
  await expect(cells(page, 1, 0).nth(0)).toHaveText('4.6 s');
  await expect(cells(page, 1, 0).nth(1)).toHaveText('reach');
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · 4.6 s');
  expect(await page.locator('#fmark').getAttribute('style')).toMatch(/left: ?20%/);
});

test('the info button opens the details drawer', tag, async ({ page }) => {
  await open(page, '/#review');
  const drawer = page.locator('#drawer');
  const info = page.locator('#info');
  await expect(drawer).toBeHidden();
  await expect(info).toHaveAttribute('aria-label', 'Details');

  await info.click();
  await expect(drawer).toBeVisible();
  await expect(info).toHaveClass('iconbtn on');
  await expect(drawer.locator('dt')).toHaveText(['Run', 'Started', 'Length', 'Batch', 'Model', 'Takeover']);
  await expect(drawer.locator('dd')).toHaveText(['#1', 'Oct 26, 08:37', '22.8 s · 685 frames', 'round 2b', 'pi0.5 LoRA v2', '14.3 s']);
  expect((await drawer.boundingBox())!.width).toBe(240);

  // A run nobody took over has no Takeover line.
  await row(page, 0).click();
  await expect(drawer.locator('dt')).toHaveText(['Run', 'Started', 'Length', 'Batch', 'Model']);
  await expect(drawer.locator('dd')).toHaveText(['#0', 'Oct 26, 08:36', '11.2 s · 337 frames', 'round 2b', 'pi0.5 LoRA v2']);

  await info.click();
  await expect(drawer).toBeHidden();
  await expect(info).toHaveClass(/^iconbtn ?$/);
});

test('?edit opens the edit panel and ?detail opens the run', tag, async ({ page }) => {
  await open(page, '/?edit#review');
  await expect(page.locator('#editp')).toBeVisible();
  await expect(page.locator('#edit')).toHaveClass('iconbtn on');
  await expect(page.locator('#v-review')).toHaveClass(/^view ?$/);

  await open(page, '/?detail#review');
  await expect(page.locator('#editp')).toBeHidden();
  await expect(page.locator('#v-review')).toHaveClass('view detail');

  await open(page, '/?edit&detail#review');
  await expect(page.locator('#editp')).toBeVisible();
  await expect(page.locator('#v-review')).toHaveClass('view detail');
});

test.describe('below 760px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the list and the run are two steps joined by the Runs button', tag, async ({ page }) => {
    await open(page, '/#review');
    const list = page.locator('#rlist');
    const stage = page.locator('#v-review .stage');
    await expect(list).toBeVisible();
    await expect(stage).toBeHidden();

    await row(page, 10).click();
    await expect(list).toBeHidden();
    await expect(stage).toBeVisible();
    await expect(page.locator('#v-review')).toHaveClass('view detail');
    const back = page.locator('#back');
    await expect(back).toBeVisible();
    await expect(back).toHaveText('‹ Runs #10');
    await expect(page.locator('#rname')).toHaveText('Run #10');
    await expect(page.locator('#info')).toBeHidden();

    await back.click();
    await expect(list).toBeVisible();
    await expect(stage).toBeHidden();
    await expect(row(page, 10)).toHaveClass('run on');
  });

  test('?detail opens straight on the run', tag, async ({ page }) => {
    await open(page, '/?detail#review');
    await expect(page.locator('#rlist')).toBeHidden();
    await expect(page.locator('#back')).toHaveText('‹ Runs #1');
    await expect(page.locator('#drawer')).toBeHidden();
  });
});

test('at desktop width the Runs button is not shown', tag, async ({ page }) => {
  await open(page, '/#review');
  await expect(page.locator('#back')).toBeHidden();
  await expect(page.locator('#rlist')).toBeVisible();
  await expect(page.locator('#v-review .stage')).toBeVisible();
});
