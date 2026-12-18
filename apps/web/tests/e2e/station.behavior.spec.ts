import type { Locator, Page } from '@playwright/test';
import { advance, expect, open, test } from './harness';
import { TARGET } from './target';

test.use({ viewport: { width: 1280, height: 720 } });

const TAG = { tag: '@station' };

const SNIPPET = `pip install aftershock-logger

from aftershock import Logger
log = Logger(station="so101-01")

# once per control step
log.frame(obs, sent_action,
          driver="policy",  # or "human"
          policy_action=a_policy)
log.end(outcome="success")`;

const DRIVE_DETAIL = ['usbmodem5C821079501 · claude_follower', 'usbmodem5C821091741 · claude_leader', 'camera 2 · 640×480', 'camera 0 · 640×480', 'camera 1 · 640×480'];
const WATCH_DETAIL = [
  'from logger · 6 joints · follower',
  'from logger · expert input',
  'from logger · images.top · 640×480',
  'from logger · images.side · 640×480',
  'from logger · images.wrist · 640×480',
];

const storedMode = (page: Page) => page.evaluate(() => localStorage.getItem('as_mode'));
const tipShown = (button: Locator) => button.evaluate((el) => getComputedStyle(el, '::after').content);
const selectedText = (page: Page) => page.evaluate(() => getSelection()?.toString());
const focusedData = (page: Page, key: string) => page.evaluate((k) => (document.activeElement as HTMLElement | null)?.dataset[k] ?? null, key);
const task = (page: Page, i: number) => page.locator('#tasks > li').nth(i);
const chipNames = (page: Page, i: number) => task(page, i).locator('.subs [data-s]');
const blur = (page: Page) => page.locator('.stn h2').click();
// The prototype redraws the list when a subtask name loses focus, and that swallows a click that starts on another chip.
// Clearing focus first lets one script drive both the prototype and the app.
// × shows only while the pointer is over its chip.
const removeChip = async (page: Page, id: string) => {
  await page.locator(`[data-sc="${id}"]`).hover();
  await page.locator(`[data-sx="${id}"]`).click();
};
const selectChip = async (page: Page, id: string) => {
  await blur(page);
  await page.locator(`[data-sc="${id}"]`).click();
};

test('Drive and Watch are a radiogroup with tooltips, saved in as_mode and forced by ?log', TAG, async ({ page }) => {
  await open(page, '/#station');
  const group = page.getByRole('radiogroup', { name: 'Mode' });
  await expect(group).toHaveId('stmode');
  const drive = group.getByRole('radio', { name: 'Drive' });
  const watch = group.getByRole('radio', { name: 'Watch' });
  await expect(drive).toHaveAttribute('aria-checked', 'true');
  await expect(watch).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#stconn')).toHaveText('connected');
  await expect(page.locator('#autobtn')).toBeVisible();
  await expect(page.locator('#logbtn')).toBeHidden();

  await expect(drive).toHaveAttribute('data-tip', 'Aftershock runs your robot and records every run.');
  await expect(watch).toHaveAttribute('data-tip', 'Aftershock connects to your existing system and only records.');
  expect(await tipShown(watch)).toBe('none');
  await drive.hover();
  expect(await tipShown(drive)).toBe('"Aftershock runs your robot and records every run."');
  await watch.hover();
  expect(await tipShown(watch)).toBe('"Aftershock connects to your existing system and only records."');
  expect(await tipShown(drive)).toBe('none');

  await watch.click();
  await expect(watch).toHaveAttribute('aria-checked', 'true');
  await expect(drive).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'log');
  await expect(page.locator('#stconn')).toHaveText('logger connected · 30 fps');
  await expect(page.locator('#autobtn')).toBeHidden();
  await expect(page.locator('#logbtn')).toBeVisible();
  expect(await storedMode(page)).toBe('log');

  await open(page, '/#station');
  await expect(watch).toHaveAttribute('aria-checked', 'true');

  await drive.click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'drive');
  expect(await storedMode(page)).toBe('drive');
  await open(page, '/?log#station');
  await expect(watch).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#stconn')).toHaveText('logger connected · 30 fps');
});

test('the Drive Setup menu opens, lists its items and closes on Escape, an outside click or a pick', TAG, async ({ page }) => {
  await open(page, '/#station');
  const button = page.locator('#autobtn');
  const menu = page.locator('#setmenu');
  await expect(button).toHaveText('Setup');
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await expect(menu).toBeHidden();

  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.locator('#auto b')).toHaveText('Auto detect');
  await expect(menu.locator('#auto small')).toHaveText('Finds the arms and cameras. Move the leader arm when asked.');
  await expect(menu.locator('.mlabel')).toHaveText(['Robot type', 'Policy runs on']);
  await expect(menu.getByRole('group', { name: 'Supported robots' }).getByRole('menuitemradio')).toHaveText(['SO-101', 'Koch v1.1', 'AgileX Piper', 'Other']);
  await expect(menu.getByRole('group', { name: 'Where the policy runs' }).getByRole('menuitemradio')).toHaveText([
    "This computer's GPU",
    'A model server',
    'A hosted API',
  ]);

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  await button.click();
  await button.click();
  await expect(menu).toBeHidden();

  await button.click();
  await blur(page);
  await expect(menu).toBeHidden();

  await button.click();
  await menu.locator('[data-p="server"]').click();
  await expect(menu).toBeHidden();
});

test('Auto detect counts down six seconds and then reports what it found', TAG, async ({ page }) => {
  await open(page, '/#station');
  const message = page.locator('#automsg');
  await expect(message).toBeHidden();
  await page.locator('#autobtn').click();
  await page.locator('#auto').click();
  await expect(page.locator('#setmenu')).toBeHidden();
  await expect(page.locator('#autobtn')).toBeDisabled();
  await expect(message).toBeVisible();
  for (let n = 6; n > 0; n--) {
    await expect(message).toHaveText(`Move the leader arm by hand now · ${n}`);
    await expect(page.locator('#autobtn')).toBeDisabled();
    await advance(page, 1000);
  }
  await expect(message).toHaveText('Set up. Found 2 arms and 3 cameras.');
  await expect(page.locator('#autobtn')).toBeEnabled();
  await advance(page, 3000);
  await expect(message).toHaveText('Set up. Found 2 arms and 3 cameras.');
});

test('Robot type greys the arm cards and shows its note; Policy runs on moves the check', TAG, async ({ page }) => {
  await open(page, '/#station');
  const arms = page.locator('.hwi.arm');
  const note = page.locator('#automsg');
  const pick = async (attr: string) => {
    await page.locator('#autobtn').click();
    await page.locator(`#setmenu [${attr}]`).click();
  };
  const checked = (group: string) => page.locator(`#setmenu [${group}][aria-checked="true"]`);

  await arms.nth(0).click();
  await expect(arms.nth(0).locator('.more')).toBeVisible();
  await expect(checked('data-r')).toHaveText('SO-101');
  await expect(checked('data-r')).toHaveClass('chip on');

  await pick('data-r="koch"');
  await expect(checked('data-r')).toHaveText('Koch v1.1');
  await expect(checked('data-r')).toHaveClass('chip on');
  await expect(page.locator('#setmenu [data-r].on')).toHaveCount(1);
  await expect(arms).toHaveClass(['hwi arm empty', 'hwi arm empty']);
  await expect(arms.locator('.rn')).toHaveText(['Koch v1.1 · not set up', 'Koch v1.1 · not set up']);
  await expect(arms.locator('img').first()).toHaveCSS('visibility', 'hidden');
  await expect(arms.nth(0).locator('.more')).toBeHidden();
  await expect(note).toBeVisible();
  await expect(note).toHaveText('Supported by LeRobot, not tested on a station yet. Plug it in and pick Auto setup.');

  await arms.nth(1).click();
  await expect(arms.nth(1).locator('.more')).toBeHidden();
  await page.locator('.hwi').nth(2).click();
  await expect(page.locator('.hwi').nth(2).locator('.more')).toBeVisible();
  await expect(page.locator('.hwi').nth(2)).toHaveClass('hwi');

  await pick('data-r="piper"');
  await expect(arms.locator('.rn')).toHaveText(['AgileX Piper · not set up', 'AgileX Piper · not set up']);
  await expect(note).toHaveText('Supported by LeRobot over a CAN adapter, not tested on a station yet. Plug it in and pick Auto setup.');

  await pick('data-r="other"');
  await expect(checked('data-r')).toHaveText('Other');
  await expect(arms.locator('.rn')).toHaveText(['Your robot · not set up', 'Your robot · not set up']);
  await expect(note).toHaveText('Connect it with a LeRobot robot config, or let your agent write one. Plug it in and pick Auto setup.');

  await pick('data-r="so101"');
  await expect(arms).toHaveClass(['hwi arm', 'hwi arm']);
  await expect(arms.locator('.rn')).toHaveText(['SO-101', 'SO-101']);
  await expect(arms.locator('img').first()).toHaveCSS('visibility', 'visible');
  await expect(note).toBeHidden();

  await expect(checked('data-p')).toHaveText("This computer's GPU");
  await pick('data-p="server"');
  await expect(checked('data-p')).toHaveText('A model server');
  await expect(page.locator('#setmenu [data-p].on')).toHaveCount(1);
  await pick('data-p="api"');
  await expect(checked('data-p')).toHaveText('A hosted API');
  await expect(checked('data-p')).toHaveClass('chip on');
  await expect(checked('data-r')).toHaveText('SO-101');
});

test('switching mode hides the note under the mode row', TAG, async ({ page }) => {
  await open(page, '/#station');
  await page.locator('#autobtn').click();
  await page.locator('#setmenu [data-r="koch"]').click();
  await expect(page.locator('#automsg')).toBeVisible();
  await page.locator('[data-mode="log"]').click();
  await expect(page.locator('#automsg')).toBeHidden();
  await page.locator('[data-mode="drive"]').click();
  await expect(page.locator('#automsg')).toBeHidden();
  await expect(page.locator('.hwi.arm .rn').first()).toHaveText('Koch v1.1 · not set up');
});

test('the Watch Setup popover shows the logger code and the Check line', TAG, async ({ page }) => {
  await open(page, '/?log#station');
  const button = page.locator('#logbtn');
  const menu = page.locator('#logmenu');
  await expect(button).toHaveText('Setup');
  await expect(menu).toBeHidden();
  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.locator('.mlabel')).toHaveText(['Add it to your control loop', 'Check']);
  expect(await menu.locator('pre').evaluate((el) => el.textContent)).toBe(SNIPPET);
  await expect(menu.locator('p.muted')).toHaveText('Or tell your agent: add the Aftershock logger to my control loop.');
  await expect(menu.locator('.lcheck')).toHaveText('✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.');

  await menu.locator('pre').click();
  await expect(menu).toBeVisible();
  // The prototype closes only the Drive menu on Escape.
  await page.keyboard.press('Escape');
  await expect(menu).toBeVisible();
  await blur(page);
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  await button.click();
  await button.click();
  await expect(menu).toBeHidden();
});

test('a hardware card toggles its detail line, worded for the current mode', TAG, async ({ page }) => {
  await open(page, '/#station');
  const cards = page.locator('.hwi');
  await expect(cards.locator('b')).toHaveText(['Robot arm', 'Leader arm', 'Top camera', 'Side camera', 'Wrist camera']);
  await expect(cards.locator('span:not(.more)')).toHaveText(['SO-101', 'SO-101', 'Acer A610', 'C920', 'icspring']);
  for (let i = 0; i < 5; i++) {
    const more = cards.nth(i).locator('.more');
    await expect(more).toBeHidden();
    await cards.nth(i).click();
    await expect(more).toBeVisible();
    await expect(more).toHaveText(DRIVE_DETAIL[i]);
    await expect(more).toHaveClass('mono more');
  }
  await cards.nth(3).click();
  await expect(cards.nth(3).locator('.more')).toBeHidden();

  await page.locator('[data-mode="log"]').click();
  for (let i = 0; i < 5; i++) {
    const more = cards.nth(i).locator('.more');
    if (i === 3) {
      await expect(more).toBeHidden();
      await cards.nth(i).click();
    }
    await expect(more).toBeVisible();
    await expect(more).toHaveText(WATCH_DETAIL[i]);
    await cards.nth(i).click();
    await expect(more).toBeHidden();
  }
});

test('a task is renamed in place and Use moves the "in use" pill and the header task', TAG, async ({ page }) => {
  await open(page, '/#station');
  await expect(page.locator('.tasks h3')).toHaveText('Tasks');
  await expect(page.locator('#tasks [data-i]')).toHaveText(['Pick up the tube by the cap and lift it', 'Put the tube back in the rack']);
  await expect(page.locator('#tasks .use')).toHaveText(['in use', 'Use']);
  await expect(page.locator('#tasks .use').nth(0)).toHaveClass('use on');
  await expect(page.locator('.ds')).toHaveText('Current task: Pick up the tube by the cap and lift it · SO-101');

  const name = task(page, 0).locator('[data-i]');
  await name.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Lift the tube');
  await expect(name).toHaveText('Lift the tube');
  await expect(name).toBeFocused();
  await expect(page.locator('.ds')).toHaveText('Current task: Lift the tube · SO-101');

  await task(page, 1).locator('.use').click();
  await expect(page.locator('#tasks .use')).toHaveText(['Use', 'in use']);
  await expect(page.locator('#tasks .use').nth(1)).toHaveClass('use on');
  await expect(page.locator('#tasks .use').nth(0)).toHaveClass('use');
  await expect(page.locator('.ds')).toHaveText('Current task: Put the tube back in the rack · SO-101');
  await expect(page.locator('#tasks [data-i]').nth(0)).toHaveText('Lift the tube');

  await task(page, 1).locator('[data-i]').fill('Rack the tube');
  await expect(page.locator('.ds')).toHaveText('Current task: Rack the tube · SO-101');
});

test('a subtask chip selects and shows its editable description', TAG, async ({ page }) => {
  await open(page, '/#station');
  await expect(task(page, 0).getByRole('list', { name: 'Subtasks' })).toBeVisible();
  await expect(chipNames(page, 0)).toHaveText(['reach', 'grasp', 'lift', 'hold']);
  await expect(chipNames(page, 1)).toHaveText(['reach', 'grasp', 'carry', 'place']);
  await expect(page.locator('.sdone')).toHaveCount(0);

  await selectChip(page, '0.1');
  await expect(page.locator('[data-sc="0.1"]')).toHaveClass('on');
  await expect(page.locator('.subs li.on')).toHaveCount(1);
  await expect(page.locator('#sd0 .sdone b')).toHaveText('grasp');
  await expect(page.locator('#sd0 .sdone i')).toHaveClass('sw t1');
  await expect(page.locator('[data-dw="0.1"]')).toHaveText('Close the gripper on the cap so the tube is held firmly.');

  await page.locator('[data-dw="0.1"]').fill('Pinch the cap.');
  await selectChip(page, '0.3');
  await expect(page.locator('[data-sc="0.3"]')).toHaveClass('on');
  await expect(page.locator('.subs li.on')).toHaveCount(1);
  await expect(page.locator('#sd0 .sdone b')).toHaveText('hold');
  await expect(page.locator('[data-dw="0.3"]')).toHaveText('Keep the tube up and steady for about 2 seconds.');
  await selectChip(page, '0.1');
  await expect(page.locator('[data-dw="0.1"]')).toHaveText('Pinch the cap.');

  await selectChip(page, '1.2');
  await expect(page.locator('.sdone')).toHaveCount(1);
  await expect(page.locator('#sd1 .sdone b')).toHaveText('carry');
  await expect(page.locator('[data-dw="1.2"]')).toHaveText('Carry the tube over an empty slot in the rack.');
  await expect(page.locator('.subs li.on')).toHaveCount(1);
  await expect(page.locator('[data-sc="1.2"]')).toHaveClass('on');
});

test('a subtask is renamed to trimmed lowercase, Enter ends the edit and an empty name is refused', TAG, async ({ page }) => {
  await open(page, '/#station');
  const grasp = page.locator('[data-s="0.1"]');
  await grasp.click();
  await grasp.fill('  Pinch Cap ');
  await blur(page);
  await expect(grasp).toHaveText('pinch cap');
  await expect(page.locator('#sd0 .sdone b')).toHaveText('pinch cap');
  await expect(page.locator('[data-sx="0.1"]')).toHaveAttribute('aria-label', 'Remove pinch cap');

  const lift = page.locator('[data-s="0.2"]');
  await lift.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Raise');
  await page.keyboard.press('Enter');
  await expect(lift).not.toBeFocused();
  await expect(lift).toHaveText('raise');

  await lift.fill('');
  await blur(page);
  await expect(lift).toHaveText('raise');
  await expect(chipNames(page, 0)).toHaveText(['reach', 'pinch cap', 'raise', 'hold']);
});

test('subtasks are removed down to one and never to none', TAG, async ({ page }) => {
  await open(page, '/#station');
  await selectChip(page, '1.0');
  await expect(page.locator('#sd1 .sdone')).toHaveCount(1);
  await expect(page.locator('[data-sx="1.1"]')).toHaveAttribute('aria-label', 'Remove grasp');
  await expect(page.locator('[data-sx="1.1"]')).toHaveCSS('visibility', 'hidden');
  await page.locator('[data-sc="1.1"]').hover();
  await expect(page.locator('[data-sx="1.1"]')).toHaveCSS('visibility', 'visible');
  await expect(page.locator('[data-sx="1.1"]')).toHaveText('×');
  await blur(page);

  await removeChip(page, '1.1');
  await expect(chipNames(page, 1)).toHaveText(['reach', 'carry', 'place']);
  await expect(page.locator('.sdone')).toHaveCount(0);
  await expect(page.locator('.subs li.on')).toHaveCount(0);

  await removeChip(page, '1.0');
  await removeChip(page, '1.0');
  await expect(chipNames(page, 1)).toHaveText(['place']);
  await removeChip(page, '1.0');
  await expect(chipNames(page, 1)).toHaveText(['place']);
  await expect(chipNames(page, 0)).toHaveText(['reach', 'grasp', 'lift', 'hold']);
});

test('+ Subtask adds "new subtask", selected for typing, with its description open', TAG, async ({ page }) => {
  await open(page, '/#station');
  const add = task(page, 0).locator('.sadd');
  await expect(add).toHaveText('+ Subtask');
  await add.click();
  await expect(chipNames(page, 0)).toHaveText(['reach', 'grasp', 'lift', 'hold', 'new subtask']);
  expect(await focusedData(page, 's')).toBe('0.4');
  expect(await selectedText(page)).toBe('new subtask');
  await expect(page.locator('[data-sc="0.4"]')).toHaveClass('on');
  await expect(page.locator('[data-sc="0.4"] i')).toHaveClass('sw t4');
  await expect(page.locator('#sd0 .sdone b')).toHaveText('new subtask');
  await expect(page.locator('[data-dw="0.4"]')).toHaveText('Describe what the arm does in this step.');

  await page.keyboard.type('Lower');
  await page.keyboard.press('Enter');
  await expect(chipNames(page, 0)).toHaveText(['reach', 'grasp', 'lift', 'hold', 'lower']);
  await expect(page.locator('#sd0 .sdone b')).toHaveText('lower');
  await expect(chipNames(page, 1)).toHaveText(['reach', 'grasp', 'carry', 'place']);
});

test('renaming a subtask of the task in use renames it on labeled runs', TAG, async ({ page }) => {
  await open(page, '/#station');
  await page.locator('[data-s="1.1"]').fill('clamp');
  await blur(page);
  await page.locator('nav a[href="#review"]').click();
  await expect(page.locator('#ltask [data-tip^="Grasp ·"]')).toHaveCount(1);
  await expect(page.locator('#ltask [data-tip^="Clamp ·"]')).toHaveCount(0);

  await page.locator('nav a[href="#station"]').click();
  await page.locator('[data-s="0.1"]').fill('Pinch');
  await blur(page);
  await page.locator('nav a[href="#review"]').click();
  await expect(page.locator('#ltask [data-tip^="Pinch ·"]')).toHaveCount(1);
  await expect(page.locator('#ltask [data-tip^="Grasp ·"]')).toHaveCount(0);
});

test('the demo thumb toggles play on click', TAG, async ({ page }) => {
  await open(page, '/#station');
  const video = task(page, 0).locator('.demo video');
  await expect(video).toHaveAttribute('src', 'img/demo_t0.mp4');
  await expect(video).toHaveAttribute('poster', 'img/demo_t0.jpg');
  await expect(task(page, 0).locator('.demo span')).toHaveText('Demo · leader arm · 15 s');
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  expect(await paused()).toBe(true);
  await video.click();
  expect(await paused()).toBe(false);
  await video.click();
  expect(await paused()).toBe(true);
});

test('Record a demo counts down in Drive and attaches the clip; Watch shows the muted line', TAG, async ({ page }) => {
  await open(page, '/#station');
  const demo = task(page, 1).locator('.demo');
  const record = demo.locator('[data-rec="1"]');
  await expect(record).toHaveText('Record a demo');
  await expect(record).toBeEnabled();
  await record.click();
  for (const n of [3, 2, 1]) {
    await expect(record).toHaveText(`Move the leader arm now · ${n}`);
    await expect(record).toBeDisabled();
    await advance(page, 700);
  }
  await expect(record).toHaveCount(0);
  await expect(demo.locator('video')).toHaveAttribute('src', 'img/demo_t0.mp4');
  await expect(demo.locator('span')).toHaveText('Demo · leader arm · 15 s');

  await page.locator('#addtask').click();
  await expect(task(page, 2).locator('.demo [data-rec="2"]')).toHaveText('Record a demo');
  await page.locator('[data-mode="log"]').click();
  await expect(task(page, 2).locator('.demo button')).toHaveCount(0);
  await expect(task(page, 2).locator('.demo .wait')).toHaveText('Record a demo with your software. It shows up here.');
  await expect(task(page, 2).locator('.demo .wait')).toHaveClass('muted wait');
  await expect(task(page, 1).locator('.demo video')).toHaveCount(1);
});

test('+ New task appends a task with its name selected for typing', TAG, async ({ page }) => {
  await open(page, '/#station');
  await expect(page.locator('#addtask')).toHaveText('+ New task');
  await page.locator('#addtask').click();
  await expect(page.locator('#tasks > li')).toHaveCount(3);
  const added = task(page, 2);
  await expect(added.locator('[data-i]')).toHaveText('Describe the task in plain words');
  expect(await focusedData(page, 'i')).toBe('2');
  expect(await selectedText(page)).toBe('Describe the task in plain words');
  await expect(added.locator('.use')).toHaveText('Use');
  await expect(chipNames(page, 2)).toHaveText(['reach', 'grasp']);
  await expect(added.locator('.demo [data-rec="2"]')).toHaveText('Record a demo');

  await page.keyboard.type('Open the drawer');
  await expect(added.locator('[data-i]')).toHaveText('Open the drawer');
  await selectChip(page, '2.0');
  await expect(page.locator('[data-dw="2.0"]')).toHaveText('Move the open gripper to the object.');
  await selectChip(page, '2.1');
  await expect(page.locator('[data-dw="2.1"]')).toHaveText('Close the gripper on the object.');

  await blur(page);
  await added.locator('.use').click();
  await expect(page.locator('#tasks .use')).toHaveText(['Use', 'Use', 'in use']);
  await expect(page.locator('.ds')).toHaveText('Current task: Open the drawer · SO-101');
});

test('a click on another chip or on × lands while a subtask name still has focus', TAG, async ({ page }) => {
  test.skip(TARGET === 'prototype', 'the prototype loses this click to its redraw on focus out');
  await open(page, '/#station');
  await page.locator('[data-s="0.0"]').click();
  await expect(page.locator('[data-s="0.0"]')).toBeFocused();
  await page.locator('[data-sc="0.2"]').click();
  await expect(page.locator('[data-sc="0.2"]')).toHaveClass('on');
  await expect(page.locator('#sd0 .sdone b')).toHaveText('lift');
  await removeChip(page, '0.1');
  await expect(chipNames(page, 0)).toHaveText(['reach', 'lift', 'hold']);
});
