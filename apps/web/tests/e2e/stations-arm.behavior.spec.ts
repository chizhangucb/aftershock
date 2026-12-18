import type { Page } from '@playwright/test';
import { addStationByApi, reportArm, stationIds } from './arms';
import { expect, open, test } from './harness';
import { keyHolder, startDriveRunner, type DriveRunner } from './runner';
import { TARGET, signIn } from './target';

// SPEC B12: the station list shows each arm's state (idle, policy running, needs help, human driving) with one Take over target.
// The first test drives the real `aftershock-runner drive --replay` from one browser, and reads the list and presses Take over in a second one.
test.skip(TARGET === 'prototype', 'SPEC B12 is an improvement of the app; the prototype has one station');
test.use({ viewport: { width: 1280, height: 800 } });

const TAG = { tag: '@header' };
const RUN_STARTS = { timeout: 30_000 };
const rows = (page: Page) => page.locator('#stlist [role="menuitemradio"]');
const takeButtons = (page: Page) => page.locator('#stlist [data-take]');
const targets = (page: Page) => page.locator('#stlist [data-target]');
const status = (runner: DriveRunner) => fetch(`${runner.address}/status`, { headers: { authorization: `Bearer ${runner.token}` } }).then((r) => r.json());

async function connect(page: Page, runner: DriveRunner) {
  await page.locator('#rconn').click();
  await page.locator('#raddr').fill(runner.address);
  await page.locator('#rtoken').fill(runner.token);
  await page.locator('#rconnect').click();
  await expect(page.locator('#rstate')).toContainText('Connected. REPLAY');
  await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
}

test.describe('with a runner', () => {
  test.use({ frozen: false });
  test.describe.configure({ timeout: 180_000 });

  test('the station list follows the arm, and Take over pressed there in a second browser hands the arm of the runner to a person, once per press', TAG, async ({ page, baseURL, browser, appServer }) => {
    const second = await addStationByApi(page, 'so101-02');
    const targetCount = async () => (await appServer!.query<{ n: number }>(`select count(*)::int as n from station where takeover_target`))[0].n;

    // The supervisor is a second browser of the same company, working on the other station. It never holds the runner link.
    const supervisorContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL });
    await signIn(supervisorContext, baseURL!);
    expect((await supervisorContext.request.post('/api/stations/current', { data: { station: second } })).status()).toBe(200);
    const supervisor = await supervisorContext.newPage();
    const pressTakeOver = async () => {
      await Promise.all([supervisor.waitForEvent('load'), takeButtons(supervisor).click()]);
      await supervisor.locator('html[data-mode]').waitFor({ state: 'attached' });
    };

    const holder = await keyHolder(page, baseURL!);
    // 40 s of recording: the run below waits on the list of the second browser several times while its frames go by.
    const runner = await startDriveRunner(baseURL!, holder.key, { frames: 1200 });
    try {
      await open(page, '/#run');
      await connect(page, runner);
      await open(supervisor, '/#station');
      await expect(supervisor.locator('#v-station h2')).toHaveText('so101-02');
      expect(await supervisor.evaluate(() => localStorage.getItem('aftershock.runner'))).toBeNull();
      await supervisor.locator('#mebtn').click();
      await expect(rows(supervisor)).toHaveText(['so101-01idle · 100 runs', 'so101-02idle · 0 runs']);
      await expect(takeButtons(supervisor)).toHaveCount(0);
      await expect(targets(supervisor)).toHaveCount(0);

      // The open menu reads the list again on its own, so each change below shows without a reload.
      await page.locator('#lrun').click();
      await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
      await expect(rows(supervisor)).toHaveText(['so101-01policy running · 100 runs', 'so101-02idle · 0 runs'], { timeout: 15_000 });
      await expect(takeButtons(supervisor)).toHaveText(['Take over']);
      await expect(takeButtons(supervisor)).toHaveAccessibleName('Take over so101-01');
      await expect(takeButtons(supervisor)).toHaveRole('menuitem');
      const box = (await takeButtons(supervisor).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);

      await page.locator('#lpause').click();
      await expect(page.locator('#lpill')).toHaveText('Paused');
      await expect(rows(supervisor).first()).toHaveText('so101-01needs help · 100 runs', { timeout: 15_000 });
      await expect(takeButtons(supervisor)).toHaveCount(1);
      expect(await targetCount()).toBe(0);
      expect((await status(runner)).state).toBe('paused');
      await expect(page.locator('#ltaken')).toHaveCount(0);

      // Take over in the supervisor's list. Nothing is pressed in the browser that holds the link: its Run screen reads the
      // request and tells the runner, which syncs the leader arm and hands the arm over.
      await pressTakeOver();
      expect(new URL(supervisor.url()).hash).toBe('#run');
      await expect(supervisor.locator('#v-run')).toBeVisible();
      await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 20_000 });
      await expect(page.locator('#ltaken')).toHaveText('Take over was pressed for this station in the station list. The runner was told to hand the arm to a person.');
      await expect(page.locator('#ltake')).toHaveText('Hand back');
      await expect.poll(async () => (await status(runner)).episode.corrections.length).toBe(1);
      expect(await status(runner)).toMatchObject({ state: 'human', episode: { driver: 'human' } });
      await supervisor.locator('#mebtn').click();
      await expect(rows(supervisor)).toHaveText(['so101-01human driving · 100 runs', 'so101-02idle · 0 runs'], { timeout: 15_000 });
      await expect(rows(supervisor).first()).toHaveAttribute('aria-checked', 'true');
      await expect(targets(supervisor)).toHaveText(['Take over target']);
      await expect(targets(supervisor)).toHaveAttribute('data-target', 'so101-01');
      await expect(takeButtons(supervisor)).toHaveCount(0);
      expect(await targetCount()).toBe(1);

      // Handed back at the arm, the policy runs again. The press was used: three more reads of the list's request do not take the arm again.
      await page.locator('#ltake').click();
      await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
      await expect(page.locator('#ltaken')).toHaveCount(0);
      await expect(rows(supervisor).first()).toHaveText('so101-01policy running · 100 runs', { timeout: 15_000 });
      await expect(targets(supervisor)).toHaveCount(1);
      await page.waitForTimeout(3000);
      expect(await status(runner)).toMatchObject({ state: 'running', episode: { driver: 'policy' } });
      expect((await status(runner)).episode.corrections).toHaveLength(1);

      // The station is still the target, and a second press takes the arm of the running policy a second time.
      await expect(takeButtons(supervisor)).toHaveAccessibleName('Take over so101-01');
      await pressTakeOver();
      await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 20_000 });
      await expect.poll(async () => (await status(runner)).episode.corrections.length).toBe(2);
      await supervisor.locator('#mebtn').click();
      await expect(rows(supervisor).first()).toHaveText('so101-01human driving · 100 runs', { timeout: 15_000 });
      expect(await targetCount()).toBe(1);

      await page.locator('#lrun').click();
      await expect(page.locator('#lpill')).toHaveText('Stopped');
      await expect(rows(supervisor).first()).toHaveText('so101-01idle · 100 runs', { timeout: 15_000 });
      await expect(targets(supervisor)).toHaveCount(0);
      await expect(takeButtons(supervisor)).toHaveCount(0);
      expect(await targetCount()).toBe(0);
      await page.locator('#lok').click();
      await expect(page.locator('#lcount')).toHaveText('Saved as success · REPLAY · it is in Review', { timeout: 60_000 });
      expect(((await status(runner)).episode.corrections as { flagged: boolean }[]).map((c) => c.flagged)).toEqual([false, false]);
    } finally {
      await runner.stop();
      await supervisorContext.close();
    }
  });
});

test('Take over is reached with the arrow keys, moves the target from one station to the other, and is refused in words when the arm went idle meanwhile', TAG, async ({ page, appServer }) => {
  const second = await addStationByApi(page, 'so101-02');
  const first = (await stationIds(page))['so101-01'];
  // Two Run screens of other browsers report their arms; this page only reads the list. The stopped clock stops the list's own refresh.
  await reportArm(page, first, 'needs_help');
  await reportArm(page, second, 'policy_running');

  await open(page, '/#review');
  await page.locator('#mebtn').click();
  await expect(rows(page)).toHaveText(['so101-01needs help · 100 runs', 'so101-02policy running · 0 runs']);
  await expect(takeButtons(page)).toHaveCount(2);

  // My account, the first station, its Take over, the second station, its Take over, New station.
  await page.keyboard.press('Home');
  const walked: string[] = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('ArrowDown');
    walked.push(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.station ?? (document.activeElement as HTMLElement).dataset.take ?? document.activeElement!.id));
  }
  expect(walked).toEqual(['so101-01', 'so101-01', 'so101-02', 'so101-02', 'stadd']);

  // The second station is taken over with the keyboard: the page loads its Run screen and the list names it the target.
  await page.keyboard.press('ArrowUp');
  await expect(takeButtons(page).nth(1)).toBeFocused();
  await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  expect(new URL(page.url()).hash).toBe('#run');
  await page.locator('#mebtn').click();
  await expect(rows(page).nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(targets(page)).toHaveAttribute('data-target', 'so101-02');
  // The target can be taken again, so both arms a policy holds keep their button.
  await expect(takeButtons(page)).toHaveCount(2);
  await expect(takeButtons(page).first()).toHaveAccessibleName('Take over so101-01');

  // The first station's arm goes idle before the press arrives: the server refuses, the menu says why, and the target stays where it was.
  await reportArm(page, first, 'idle');
  await takeButtons(page).first().click();
  await expect(page.locator('#sterr')).toHaveText('so101-01 is idle, so there is nothing to take over.');
  await expect(page.locator('#sterr')).toHaveRole('alert');
  await expect(page.locator('#sterr')).toBeVisible();
  await expect(page.locator('#memenu')).toBeVisible();
  expect(await appServer!.query(`select name from station where takeover_target`)).toEqual([{ name: 'so101-02' }]);
});
