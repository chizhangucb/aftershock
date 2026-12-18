import type { Page } from '@playwright/test';
import { announcements, keepAnnouncements } from './announcements';
import type { AppServer } from './app-server';
import { expect, open, saved, test } from './harness';
import { TARGET } from './target';

// SPEC B6: failure events (drop, wrong grasp, collision) placeable on the timeline. A run can hold any number of them, whatever
// its outcome; Review shows each as a mark above the lanes, and the Failures tab of Results counts them by kind.
test.skip(TARGET === 'prototype', 'SPEC B6 is an improvement of the app; the prototype has one failure marker per failed run');
test.use({ viewport: { width: 1280, height: 720 }, colorScheme: 'light' });

const tag = { tag: '@review' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const marks = (page: Page) => page.locator('#lanes .emark');
/** The rows of the events box as a reader sees them, without the delete button. */
const listed = (page: Page) => page.locator('#revents tbody tr[data-event]').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].slice(0, 3).map((td) => td.textContent!.trim()).join(' | ')));
/** The events of one run of the first pack as the database holds them. */
const stored = async (server: AppServer, index: number) =>
  (await server.query<{ kind: string; frame: number }>(`select e.kind, e.frame from failure_event e join run r on r.id = e.run_id join pack p on p.id = r.pack_id where p.position = 0 and r.index = ${index} order by e.frame, e.kind`)).map((e) => `${e.kind} ${e.frame}`);
/** Where each mark sits along the lanes, as the frame its place stands for in a run of `frames` frames. */
const placed = (page: Page, frames: number) =>
  page.evaluate((n) => {
    const lanes = document.getElementById('lanes')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('#lanes .emark')].map((el) => {
      const box = el.getBoundingClientRect();
      return `${el.dataset.kind} ${Math.round(((box.left + box.width / 2 - lanes.left) / lanes.width) * n)}`;
    });
  }, frames);
const seekSeconds = async (page: Page, seconds: number) => {
  for (let i = 0; i < seconds; i++) await page.keyboard.press('Shift+ArrowRight');
};

test('failure events are placed at the play-head, shown as marks above the lanes, moved by dragging and with the arrow keys, and deleted', tag, async ({ page, appServer }) => {
  await open(page, '/?edit#review');
  // Run #1: 685 frames, failed, with its one failure marker. The box under the editor has no event yet and is 86 px tall.
  await expect(page.locator('#revents thead th').first()).toHaveText('Failure events');
  await expect(page.locator('#revents [data-add-event]')).toHaveText(['+ Drop', '+ Wrong grasp', '+ Collision']);
  expect(await listed(page)).toEqual([]);
  await expect(marks(page)).toHaveCount(0);
  expect((await page.locator('#revents').boundingBox())!.height).toBe(86);
  const rsplit = (await page.locator('#rsplit').boundingBox())!;
  expect((await page.locator('#revents').boundingBox())!.y).toBe(rsplit.y + rsplit.height + 14);

  await keepAnnouncements(page);
  await page.locator('#play').focus();
  await seekSeconds(page, 4);
  await expect(page.locator('#rframe')).toHaveText('f 120');
  await page.locator('[data-add-event="drop"]').click();
  await expect.poll(() => announcements(page)).toContain('Drop event placed at 4.0 s');
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['drop 120']);

  // Two more on one frame: a run holds as many events as happened.
  await page.locator('#play').focus();
  await seekSeconds(page, 6);
  await expect(page.locator('#rframe')).toHaveText('f 300');
  await page.locator('[data-add-event="collision"]').click();
  await page.locator('[data-add-event="wrong_grasp"]').click();
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['drop 120', 'wrong_grasp 300', 'collision 300']);
  expect(await listed(page)).toEqual(['Drop | 4.0 s | reach', 'Wrong grasp | 10.0 s | lift', 'Collision | 10.0 s | lift']);
  expect(await placed(page, 685)).toEqual(['drop 120', 'wrong_grasp 300', 'collision 300']);
  expect((await page.locator('#revents').boundingBox())!.height).toBe(86 + 3 * 24);

  // The marks sit above the lanes, apart from the one failure marker, which is still there with its own reason.
  const lane = (await page.locator('#ldrive').boundingBox())!;
  for (const box of await marks(page).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().bottom))) expect(box).toBeLessThanOrEqual(lane.y);
  await expect(page.locator('#fmark')).toBeVisible();
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · 12.9 s');
  await expect(marks(page).first()).toHaveAttribute('data-tip', 'Drop · 4.0 s');
  await marks(page).first().hover();
  await expect(page.locator('#tip')).toHaveText('Drop · 4.0 s');
  // Each kind has its own shape, so the three read apart without their colour.
  expect(await marks(page).evaluateAll((els) => els.map((el) => [getComputedStyle(el).transform !== 'none', getComputedStyle(el).borderRadius]))).toEqual([[true, '0px'], [false, '0px'], [false, '50%']]);

  // Dragged to 16.7 s, the drop is the last event and falls under "hold".
  const from = (await marks(page).first().boundingBox())!;
  const lanes = (await page.locator('#lanes').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(lanes.x + (lanes.width * 500) / 685, from.y + from.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await listed(page)).toEqual(['Wrong grasp | 10.0 s | lift', 'Collision | 10.0 s | lift', 'Drop | 16.7 s | hold']);
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['wrong_grasp 300', 'collision 300', 'drop 500']);

  // In the editor a mark is a slider: the arrow keys move it by a frame, or by a second with Shift, and the video stays where it is.
  const collision = page.locator('#lanes .emark[data-kind="collision"]');
  await expect(collision).toHaveRole('slider');
  await expect(collision).toHaveAccessibleName('Collision event');
  await collision.focus();
  await page.keyboard.press('ArrowRight');
  await expect(collision).toHaveAttribute('aria-valuenow', '301');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(collision).toHaveAttribute('aria-valuenow', '271');
  await expect(collision).toHaveAttribute('aria-valuetext', '9.0 seconds');
  await expect(collision).toBeFocused();
  await expect(page.locator('#rframe')).toHaveText('f 300');
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['collision 271', 'wrong_grasp 300', 'drop 500']);

  // Undo takes back the last move only.
  await page.locator('#play').focus();
  await page.keyboard.press(`${mod}+z`);
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['wrong_grasp 300', 'collision 301', 'drop 500']);
  expect(await listed(page)).toEqual(['Wrong grasp | 10.0 s | lift', 'Collision | 10.0 s | lift', 'Drop | 16.7 s | hold']);

  await keepAnnouncements(page);
  await page.getByRole('button', { name: 'Delete Wrong grasp at 10.0 s' }).click();
  await expect.poll(() => announcements(page)).toContain('Wrong grasp event deleted');
  await saved(page);
  expect(await stored(appServer!, 1)).toEqual(['collision 301', 'drop 500']);
  expect((await page.locator('#revents').boundingBox())!.height).toBe(86 + 2 * 24);

  // Nothing else of the run changed: it is failed, with its marker and its labels as they were.
  expect(await appServer!.query(`select r.outcome, f.frame from run r join pack p on p.id = r.pack_id join failure f on f.run_id = r.id where p.position = 0 and r.index = 1`)).toEqual([{ outcome: 'failed', frame: 388 }]);

  // Outside the editor the marks stay, as pictures with their kind and time, and the box is gone.
  await page.locator('#play').focus();
  await page.keyboard.press('e');
  await expect(page.locator('#revents')).toHaveCount(0);
  await expect(marks(page)).toHaveCount(2);
  await expect(marks(page).first()).toHaveRole('img');
  await expect(marks(page).first()).toHaveAccessibleName('Collision, 10.0 seconds');
  await expect(marks(page).nth(1)).toHaveAccessibleName('Drop, 16.7 seconds');

  // They are in the database, so a reload shows them again.
  await page.goto('about:blank');
  await open(page, '/#review');
  expect(await placed(page, 685)).toEqual(['collision 301', 'drop 500']);
});

test('a run that did not fail holds events too, and the Failures tab of Results counts every event by kind and opens a run at one', tag, async ({ page, appServer }) => {
  await open(page, '/?edit#review');
  await page.locator('#play').focus();
  await seekSeconds(page, 10);
  await page.locator('[data-add-event="collision"]').click();
  await page.locator('[data-add-event="drop"]').click();

  // Run #0 succeeded on its own: it has no failure marker, and takes a drop that the policy picked up again.
  await page.locator('#rlist .run[data-e="0"]').click();
  await expect(page.locator('#rok')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#fmark')).toBeHidden();
  await expect(marks(page)).toHaveCount(0);
  await page.locator('#play').focus();
  await seekSeconds(page, 2);
  await page.locator('[data-add-event="drop"]').click();
  await expect(marks(page)).toHaveCount(1);
  await saved(page);
  expect(await stored(appServer!, 0)).toEqual(['drop 60']);
  expect(await stored(appServer!, 1)).toEqual(['drop 300', 'collision 300']);
  expect(await appServer!.query(`select r.outcome from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = 0`)).toEqual([{ outcome: 'autonomous_success' }]);
  await expect(page.locator('#fmark')).toBeHidden();

  await page.goto('/#results');
  await page.locator('#xtab-failures').click();
  const table = page.locator('#xpanel table').nth(1);
  await expect(page.locator('#xpanel [data-block="line"]').nth(1)).toHaveText('3 failure events placed on the timelines of 2 runs in Review. A run can hold several, and a run that did not fail can hold one.');
  await expect(table.locator('caption')).toHaveText('Failure events by kind');
  expect(await table.locator('tr').evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent!.trim()).join(' | ')))).toEqual([
    'Event | Events | Runs | Example',
    'Drop | 2 | 2 | #0 at 2.0 s',
    'Collision | 1 | 1 | #1 at 10.0 s',
  ]);
  // The table of failed runs above it is as it was: nine failed, by subtask and reason.
  await expect(page.locator('#xpanel table').first().locator('caption')).toHaveText('Failures by subtask and reason');
  await expect(page.locator('#xpanel [data-block="line"]').first()).toContainText('9 failed.');

  await table.getByRole('link', { name: '#1 at 10.0 s' }).click();
  await expect(page.locator('#v-review')).toBeVisible();
  await expect(page.locator('#rframe')).toHaveText('f 300');
  await expect(page.locator('#rlist .run.on')).toHaveAttribute('data-e', '1');
  await expect(marks(page)).toHaveCount(2);
});
