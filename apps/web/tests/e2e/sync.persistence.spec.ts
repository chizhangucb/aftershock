import type { Page } from '@playwright/test';
import { chipsAre, advance, expect, open, saved, test } from './harness';

// Where the page and the database used to part ways: each test makes the change through the screens of the built app
// on a real seeded Postgres, then looks at it again after a reload.

test.use({ viewport: { width: 1280, height: 720 } });

async function reload(page: Page) {
  await saved(page);
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
}

async function nav(page: Page, route: string) {
  await page.locator(`nav a[href="#${route}"]`).click();
  await expect(page.locator(`#v-${route}`)).toBeVisible();
}

const blur = (page: Page) => page.locator('.stn h2').click();
const retype = async (page: Page, selector: string, text: string) => {
  await page.locator(selector).click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
};
const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const subtaskRow = (page: Page, r: number) => page.locator('#editp table').nth(0).locator('tbody tr').nth(r).locator('td');
const failureRow = (page: Page) => page.locator('#editp .fsec tbody tr td');
const taskTip = (page: Page, i: number) => page.locator('#ltask .sg').nth(i);

test('Review: a run failed with no takeover has no marker, takes a reason, and gets its marker from Fail', { tag: '@review' }, async ({ page }) => {
  await open(page, '/?edit#run');
  await page.locator('#lrun').click();
  await advance(page, 2000);
  await page.locator('#lrun').click();
  await page.locator('#lfail').click();
  await expect(page.locator('#lpill')).toHaveText('Ready');

  const unmarked = async (reason: RegExp) => {
    await nav(page, 'review');
    await row(page, 40).click();
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await expect(page.locator('#fmark')).toBeHidden();
    await expect(failureRow(page)).toHaveText(['?', '?', reason]);
  };
  await unmarked(/^Pick a reason/);
  await page.locator('#editp .fsec .rsel').click();
  await page.locator('#editp .fsec .dmenu').getByRole('menuitemradio').nth(1).click();
  await unmarked(/^No grasp/);
  await reload(page);
  await unmarked(/^No grasp/);

  const marked = async () => {
    await row(page, 40).click();
    await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'No grasp · 1.0 s');
    await expect(failureRow(page)).toHaveText(['1.0 s', 'lift', /^No grasp/]);
  };
  await page.locator('#rfail').click();
  await marked();
  await reload(page);
  await marked();
});

test('Run: a run ended at once is kept with zero frames, as a success or a failure', { tag: '@run' }, async ({ page }) => {
  await open(page, '/?edit#run');
  for (const outcome of ['#lok', '#lfail']) {
    await page.locator('#lrun').click();
    await page.locator('#lrun').click();
    await page.locator(outcome).click();
    await expect(page.locator('#lpill')).toHaveText('Ready');
  }
  await expect(page.locator('#lcount')).toHaveText('32/42 done');

  const kept = async () => {
    await nav(page, 'review');
    await chipsAre(page, [42, 9, 10], [42, 32, 0, 10]);
    await row(page, 40).click();
    await expect(row(page, 40).locator('.dot')).toHaveClass('dot s');
    await expect(subtaskRow(page, 1)).toHaveText([/^reach/, '0.0 s', '0.0 s', '0.0 s', '0 f', '×']);
    await expect(subtaskRow(page, 4)).toHaveText([/^hold/, '0.0 s', '0.0 s', '0.0 s', '0 f', '×']);
    await row(page, 41).click();
    await expect(row(page, 41).locator('.dot')).toHaveClass('dot f');
    await expect(failureRow(page)).toHaveText(['?', '?', /^Pick a reason/]);
  };
  await kept();
  await reload(page);
  await kept();

  // The zero-length rows are real rows: one of them takes another subtask and keeps it.
  await row(page, 40).click();
  await page.locator('#editp .tcell').nth(3).locator('.rsel').click();
  await page.locator('#editp .tcell').nth(3).locator('.dmenu').getByRole('menuitemradio').nth(0).click();
  await reload(page);
  await row(page, 40).click();
  await expect(page.locator('#editp .tcell .rsel')).toHaveText([/^reach\s*$/, /^grasp\s*$/, /^lift\s*$/, /^reach\s*$/]);
});

test.describe('Station: renaming a subtask renames run labels by name, and only for the task in use', { tag: '@station' }, () => {
  const labels = async (page: Page, first: string, second: string) => {
    await nav(page, 'review');
    await expect(taskTip(page, 0)).toHaveAttribute('data-tip', `${first} · 0.0 s to 5.0 s`);
    await expect(taskTip(page, 1)).toHaveAttribute('data-tip', `${second} · 5.0 s to 9.6 s`);
  };

  test('labels made under a task that is no longer in use follow the task in use', async ({ page }) => {
    await open(page, '/#station');
    await page.locator('[data-u="1"]').click();
    await retype(page, '[data-s="1.1"]', 'clamp');
    await blur(page);
    await retype(page, '[data-s="0.0"]', 'approach');
    await blur(page);
    await labels(page, 'Reach', 'Clamp');
    await reload(page);
    await labels(page, 'Reach', 'Clamp');
    await nav(page, 'station');
    await expect(page.locator('#tasks > li').nth(0).locator('.subs [data-s]')).toHaveText(['approach', 'grasp', 'lift', 'hold']);
    await expect(page.locator('#tasks > li').nth(1).locator('.subs [data-s]')).toHaveText(['reach', 'clamp', 'carry', 'place']);
  });

  test("a name typed through another subtask's name takes that subtask's labels with it", async ({ page }) => {
    await open(page, '/#station');
    await retype(page, '[data-s="0.1"]', 'reachy');
    await blur(page);
    await labels(page, 'Reachy', 'Reachy');
    await reload(page);
    await labels(page, 'Reachy', 'Reachy');
    await nav(page, 'station');
    await expect(page.locator('#tasks > li').nth(0).locator('.subs [data-s]')).toHaveText(['reach', 'reachy', 'lift', 'hold']);
  });
});

test('changes still waiting for the server when the page reloads reach the database', { tag: '@run' }, async ({ page, appServer }) => {
  await open(page, '/#run');
  await page.locator('#critsum').click();
  await expect(page.locator('#cok li')).toHaveCount(3);
  // Forty presses and the reload in one task: the first request is on its way and the rest are queued behind it.
  // The old page lives until the new one answers, long enough to send a few of them one by one, never all forty.
  await Promise.all([
    page.waitForEvent('load'),
    page.evaluate(() => {
      for (let i = 0; i < 40; i++) document.querySelector<HTMLElement>('[data-add="cok"]')!.click();
      location.reload();
    }).catch(() => {}),
  ]);
  const stored = () => appServer!.query<{ n: number }>(`select count(*)::int as n from criterion where "group" = 'cok'`).then((rows) => rows[0].n);
  await expect.poll(stored).toBe(43);
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await page.locator('#critsum').click();
  await expect(page.locator('#cok li')).toHaveCount(43);
  // Nothing was applied twice.
  expect(await stored()).toBe(43);
});

test('the company, the station and the hardware cards on screen are the ones the database holds', { tag: '@station' }, async ({ page, appServer }) => {
  await appServer!.query(`update company set name = 'Tube Works'`);
  await appServer!.query(`update station set name = 'bench-07', rules = 'none'`);
  await appServer!.query(`update hardware set title = 'Overhead camera', model = 'Brio 4K', drive_detail = 'camera 5 · 1280×720' where position = 2`);
  await appServer!.query(`delete from hardware where position = 4`);

  await open(page, '/#station');
  await expect(page.locator('.stn h2')).toHaveText('bench-07');
  await expect(page.locator('.hwi b')).toHaveText(['Robot arm', 'Leader arm', 'Overhead camera', 'Side camera']);
  await page.locator('.hwi').nth(2).click();
  await expect(page.locator('.hwi').nth(2).locator('span')).toHaveText(['Brio 4K', 'camera 5 · 1280×720']);
  await open(page, '/#account');
  await expect(page.locator('#v-account dd').nth(0)).toHaveText('Tube Works');
  await expect(page.locator('#v-account dd').nth(1)).toHaveText('bench-07');
  await open(page, '/#run');
  await page.locator('#plan > summary').click();
  await expect(page.locator('#plan')).toContainText('write planner rules for bench-07');
});

test('a change made while the server is down stays on the page and is saved once the server is back', { tag: '@station' }, async ({ page, appServer }) => {
  await open(page, '/#station');
  await appServer!.stop();
  try {
    const failed = page.waitForEvent('requestfailed');
    await retype(page, '#tasks > li:nth-child(2) [data-i]', 'Rack the tube');
    await blur(page);
    await failed;
    // Every retry while the server is down fails too; the page must not leave.
    for (let i = 0; i < 5; i++) await advance(page, 30_000);
    await expect(page.locator('#tasks [data-i]')).toHaveText(['Pick up the tube by the cap and lift it', 'Rack the tube']);
    expect(await page.evaluate(() => document.documentElement.dataset.sync)).toBe('saving');
    // The page says so, on whatever screen it is: the change is here and not yet on the server.
    await expect(page.locator('#offline')).toHaveText('Not saved yet. The server is not answering. Your changes stay on this page and are sent as soon as it answers.');
    await expect(page.locator('#offline')).toHaveRole('status');
    await page.goto('/#review');
    await expect(page.locator('#offline')).toBeVisible();
    await page.goto('/#station');
  } finally {
    await appServer!.start();
  }
  await expect
    .poll(async () => {
      await advance(page, 30_000);
      return page.evaluate(() => document.documentElement.dataset.sync);
    })
    .toBe('saved');
  await expect(page.locator('#offline')).toHaveCount(0);
  await reload(page);
  await expect(page.locator('#tasks [data-i]')).toHaveText(['Pick up the tube by the cap and lift it', 'Rack the tube']);
  expect(await appServer!.query(`select name from task order by position`)).toEqual([{ name: 'Pick up the tube by the cap and lift it' }, { name: 'Rack the tube' }]);
});
