import type { Page } from '@playwright/test';
import { advance, expect, open, saved, test } from './harness';
import { TARGET } from './target';

// SPEC B12: more than one station in a company, picked in the wordmark menu, each with its own tasks, hardware and runs.
test.skip(TARGET === 'prototype', 'SPEC B12 is an improvement of the app; the prototype has one station');
test.use({ viewport: { width: 1280, height: 800 } });

const TAG = { tag: '@header' };
const menu = (page: Page) => page.locator('#memenu');
const stations = (page: Page) => page.locator('#stlist button');

/** Adds a station through the menu and waits for the page it loads. */
async function addStation(page: Page, name: string) {
  await page.locator('#mebtn').click();
  await expect(stations(page)).toHaveCount(1);
  await page.locator('#stadd').click();
  await page.locator('#stname').fill(name);
  await Promise.all([page.waitForEvent('load'), page.locator('#stsave').click()]);
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await expect(page.locator('#v-station h2')).toHaveText(name);
}
async function pickStation(page: Page, name: string) {
  await page.locator('#mebtn').click();
  await Promise.all([page.waitForEvent('load'), page.locator(`#stlist [data-station="${name}"]`).click()]);
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await expect(page.locator('#v-station h2')).toHaveText(name);
}

test('the wordmark menu lists the stations with what each is doing, and My account stays its first item', TAG, async ({ page }) => {
  await open(page, '/#review');
  await page.locator('#mebtn').click();
  await expect(menu(page).getByRole('menuitem').first()).toHaveText('My account');
  await expect(stations(page)).toHaveText(['so101-01idle · 100 runs']);
  await expect(stations(page).first()).toHaveAttribute('aria-checked', 'true');
  await expect(stations(page).first()).toHaveRole('menuitemradio');
  // The arrow keys walk every item, and Escape closes the menu and gives the focus back.
  await expect(menu(page).getByRole('menuitem', { name: 'My account' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(stations(page).first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#stadd')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).getByRole('menuitem', { name: 'My account' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#mebtn')).toBeFocused();
  for (const item of ['#stadd', '#stlist button']) {
    await page.locator('#mebtn').click();
    const box = (await page.locator(item).first().boundingBox())!;
    expect(Math.min(box.width, box.height), item).toBeGreaterThanOrEqual(24);
    await page.keyboard.press('Escape');
  }
});

test('a new station starts empty on every screen and says so, and a run made on it stays on it', TAG, async ({ page, appServer }) => {
  await open(page, '/#review');
  await addStation(page, 'so101-02');

  // Station: nothing has connected, the cameras are not set up, and there is one task to rename.
  await expect(page.locator('#stconn')).toHaveText('no run or logger episode yet');
  await expect(page.locator('.hwi span:not(.more):not(.noimg)')).toHaveText(['SO-101', 'SO-101', 'not set up', 'not set up', 'not set up']);
  await page.locator('.hwi').nth(2).click();
  await expect(page.locator('.hwi .more').nth(2)).toHaveText('Nothing detected yet. Open Setup and pick Auto detect.');
  await expect(page.locator('header .ds')).toHaveText('Current task: Describe the task in plain words · SO-101');

  await page.goto('/#review');
  await expect(page.locator('#rnone')).toHaveText('No runs on this station yetStart a run on Run, or log episodes from your own software in Watch mode on Station. Every run lands here to review.');
  await page.goto('/#results');
  await expect(page.locator('#xnone')).toContainText('No model runs on this station yet');
  await page.goto('/#train');
  await expect(page.locator('[data-open="teleop"]')).toContainText('None picked');
  await expect(page.locator('[data-open="rec"]')).toContainText('None picked');
  await expect(page.locator('#create')).toBeDisabled();
  await page.goto('/#account');
  await expect(page.locator('#acstations')).toHaveText('so101-01, so101-02');

  // One run on the new station.
  await page.goto('/#run');
  await expect(page.locator('#lcount')).toHaveText('0/0 done');
  await page.locator('#lrun').click();
  await advance(page, 3000);
  await page.locator('#lrun').click();
  await page.locator('#lok').click();
  await saved(page);
  // The status follows at once, with no reload: the station has a run now.
  await page.goto('/#station');
  await expect(page.locator('#stconn')).toHaveText('connected');
  await page.goto('/#review');
  await expect(page.locator('#rlist .run')).toHaveCount(1);
  await page.goto('/#results');
  await expect(page.locator('#xlist .xhead')).toHaveCount(1);
  const runs = () => appServer!.query<{ name: string; n: number }>(`select s.name, count(r.id)::int as n from station s left join pack p on p.station_id = s.id left join run r on r.pack_id = p.id group by 1 order by 1`);
  expect(await runs()).toEqual([{ name: 'so101-01', n: 100 }, { name: 'so101-02', n: 1 }]);

  // Back on the first station nothing has changed, and the menu shows both.
  await pickStation(page, 'so101-01');
  await expect(page.locator('#stconn')).toHaveText('connected');
  await page.goto('/#review');
  await expect(page.locator('#rlist .chip').first()).toContainText('All 40');
  await page.locator('#mebtn').click();
  await expect(stations(page)).toHaveText(['so101-01idle · 100 runs', 'so101-02idle · 1 run']);
  await expect(stations(page).nth(0)).toHaveAttribute('aria-checked', 'true');
});

test('a station name that is taken or cannot be a name is refused in words, and nothing is added', TAG, async ({ page, appServer }) => {
  await open(page, '/#review');
  await page.locator('#mebtn').click();
  await page.locator('#stadd').click();
  await expect(page.locator('#stsave')).toBeDisabled();
  const refused = async (name: string, sentence: string) => {
    await page.locator('#stname').fill(name);
    await page.locator('#stsave').click();
    await expect(page.locator('#sterr')).toHaveText(sentence);
    await expect(page.locator('#sterr')).toHaveRole('alert');
  };
  await refused('so101-01', 'A station named so101-01 already exists. Pick another name.');
  await refused('two words', 'A station name is 1 to 40 letters, digits, dots, dashes or underscores, and starts with a letter or digit.');
  expect(await appServer!.query(`select name from station`)).toEqual([{ name: 'so101-01' }]);
});

test('when the server does not answer, the menu says the station list did not load and My account still works', TAG, async ({ page }) => {
  await open(page, '/#review');
  await page.route('**/api/stations', (route) => route.abort('connectionfailed'));
  await page.locator('#mebtn').click();
  await expect(page.locator('#sterr')).toHaveText('The station list did not load. Close the menu and open it again.');
  await menu(page).getByRole('menuitem', { name: 'My account' }).click();
  await expect(page.locator('#v-account h2')).toBeVisible();
});
