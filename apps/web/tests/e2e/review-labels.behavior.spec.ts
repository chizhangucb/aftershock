import type { Page } from '@playwright/test';
import { realFiles, sendEpisode } from './episodes';
import { announcements, keepAnnouncements } from './announcements';
import { expect, open, saved, test } from './harness';
import type { AppServer } from './app-server';
import { TARGET } from './target';

// SPEC B7, B15, B16 and the rest of B3 on Review: proposed and confirmed labels, the four outcomes, bulk labeling, the suspect and
// flagged lists, quality, exclusion, and the recovery and correction split. None of it exists in the prototype.
test.skip(TARGET === 'prototype', 'SPEC B3, B7, B15 and B16 are improvements of the app; the prototype has no proposed labels, bulk actions or split');
test.use({ viewport: { width: 1280, height: 720 }, colorScheme: 'light' });

const tag = { tag: '@review' };
const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const chip = (page: Page, f: string) => page.locator(`#rlist .chip[data-f="${f}"]`);
/** The newest message of the live region. */
const live = (page: Page) => page.locator('#rlive span').last();
/** Loads Review again from the database. `open` on the address the page already has would only move within it. */
const reopen = async (page: Page) => {
  await saved(page);
  await page.goto('about:blank');
  await open(page, '/#review');
};
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
/** One run of the first pack as the database holds it. */
const stored = async (server: AppServer, index: number) =>
  (
    await server.query<{ outcome: string; source: string; confirmed: boolean; quality: number | null; excluded: boolean; labels: string; kinds: string }>(
      `select r.outcome, r.outcome_source as source, r.outcome_confirmed as confirmed, r.quality, r.excluded,
              (select string_agg(x.label || ' ' || x.start_frame || '-' || x.end_frame || ' ' || x.source || (case when x.confirmed then '' else '?' end), ', ' order by x.position) from subtask_segment x where x.run_id = r.id) as labels,
              (select string_agg(d.kind || ' ' || d.start_frame || '-' || d.end_frame, ', ' order by d.position) from drive_segment d where d.run_id = r.id) as kinds
       from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = ${index}`,
    )
  )[0];
/** A point of the lanes at a fraction of the run, on the vertical middle of one lane. */
const at = async (page: Page, fraction: number, lane: string) => {
  const lanes = (await page.locator('#lanes').boundingBox())!;
  const box = (await page.locator(lane).boundingBox())!;
  return { x: lanes.x + lanes.width * fraction, y: box.y + box.height / 2 };
};
const drag = async (page: Page, handle: string, fraction: number, lane: string) => {
  const from = (await page.locator(handle).boundingBox())!;
  const to = await at(page, fraction, lane);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
};

test('the filter chips are All, Autonomous, Helped and Failed with the counts of the server, then Suspect and Flagged', tag, async ({ page }) => {
  await open(page, '/#review');
  const packId = await page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).state.packs[0].id as string);
  const counts = async () => (await (await page.request.get(`/api/review/counts?pack=${packId}`)).json()).packs[0];
  expect(await counts()).toEqual({ packId, all: 40, autonomous: 31, helped: 0, failed: 9, aborted: 0 });
  const flagged = (await (await page.request.get(`/api/review/flags?pack=${packId}`)).json()).flagged.length as number;
  await expect(page.locator('#rlist .chip')).toHaveText(['All 40', 'Autonomous 31', 'Helped 0', 'Failed 9', 'Suspect 0', `Flagged ${flagged}`]);
  // One line, as the prototype's three chips were: the list under it starts where it did.
  expect((await page.locator('#rchips').boundingBox())!.height).toBe((await chip(page, 'all').boundingBox())!.height + 24);

  // At 250 px the line is wider than the list. A click or the keyboard brings a chip into view, and so does the wheel over the line.
  await expect(chip(page, 'flagged')).not.toBeInViewport();
  await chip(page, 'all').hover();
  await page.mouse.wheel(0, 400);
  await expect(chip(page, 'flagged')).toBeInViewport();
  await chip(page, 'autonomous').click();
  await expect(chip(page, 'autonomous')).toHaveAttribute('aria-pressed', 'true');
  await expect(live(page)).toHaveText('Autonomous: 31 runs');
  await expect(page.locator('#rlist .run')).toHaveCount(31);
  await expect(page.locator('#rlist .run .dot.f')).toHaveCount(0);
  await chip(page, 'failed').click();
  await expect(page.locator('#rlist .run .nm')).toHaveText(['#1', '#10', '#15', '#16', '#17', '#24', '#26', '#28', '#38']);

  // A person says run #1 succeeded. A human drove part of it, so it is completed with help, not autonomous.
  await page.keyboard.press('s');
  await saved(page);
  expect(await counts()).toMatchObject({ autonomous: 31, helped: 1, failed: 8 });
  await expect(page.locator('#rlist .chip:nth-child(-n+4)')).toHaveText(['All 40', 'Autonomous 31', 'Helped 1', 'Failed 8']);
  await chip(page, 'rescued').click();
  await expect(page.locator('#rlist .run .nm')).toHaveText(['#1']);
  await expect(row(page, 1).locator('.dot')).toHaveClass('dot s h');
  await expect(row(page, 1)).toHaveAccessibleName('#1 , completed with help, 08:37');
  await expect(page.locator('#rtags [data-tag="help"]')).toHaveText('with help');
  await expect(page.locator('#rok')).toHaveAttribute('aria-pressed', 'true');
});

test('an outcome changed by hand is logged with who and when, and an aborted run is shown muted', tag, async ({ page, appServer }) => {
  await open(page, '/#review');
  await page.locator('#info').click();
  await expect(page.locator('#roverrides')).toHaveCount(0);
  await page.keyboard.press('s');
  await expect(page.locator('#roverrides li')).toHaveCount(1);
  await expect(page.locator('#roverrides li span').first()).toHaveText('failed to completed with help');
  await expect(page.locator('#roverrides li .mono')).toHaveText(/^gate-user · [A-Z][a-z]{2} \d+, \d\d:\d\d$/);
  await page.keyboard.press('f');
  await expect(page.locator('#roverrides li span:first-child')).toHaveText(['failed to completed with help', 'completed with help to failed']);
  await saved(page);
  expect(await appServer!.query(`select o.from_outcome as a, o.to_outcome as b, o.by from outcome_override o order by o.at`)).toEqual([
    { a: 'failed', b: 'completed_with_help', by: 'gate-user' },
    { a: 'completed_with_help', b: 'failed', by: 'gate-user' },
  ]);

  // Aborted is the fourth outcome. Nothing on Review sets it; the logger does, and so does the edit route.
  const runId = await page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).state.packs[0].runs[0].id as string);
  expect((await page.request.post(`/api/runs/${runId}/edits`, { data: { id: crypto.randomUUID(), edit: { type: 'set_outcome', outcome: 'aborted' } } })).status()).toBe(200);
  await reopen(page);
  await expect(row(page, 0).locator('.dot')).toHaveClass('dot u');
  await row(page, 0).click();
  await expect(page.locator('#rtags [data-tag="aborted"]')).toHaveText('aborted');
  await expect(page.locator('#rok')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#rfail')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#rlist .chip:nth-child(-n+4)')).toHaveText(['All 40', 'Autonomous 30', 'Helped 0', 'Failed 9']);
});

test('Helped lists the runs completed with help, and a filter with no runs says so', tag, async ({ page }) => {
  await open(page, '/#review');
  await chip(page, 'rescued').click();
  await expect(chip(page, 'rescued')).toHaveText('Helped 0');
  await expect(page.locator('#rlist .run')).toHaveCount(0);
  await expect(page.locator('#rempty')).toHaveText('No runs here.');
  await expect(live(page)).toHaveText('Helped: 0 runs');
  // The line fills the list under its header, which is what the manifest masks in this state.
  const [list, head, empty] = await Promise.all(['#rlist', '#rlist .lhead', '#rempty'].map(async (s) => (await page.locator(s).boundingBox())!));
  expect(empty.y).toBeCloseTo(head.y + head.height, 1);
  expect(empty.y + empty.height).toBeCloseTo(list.y + list.height, 1);
  await chip(page, 'all').click();
  await expect(page.locator('#rempty')).toHaveCount(0);
});

test('the control row says Saving while a change is on its way and Saved once the server has it', tag, async ({ page }) => {
  await open(page, '/#review');
  const state = page.locator('#rsaved');
  await expect(state).toHaveText('Saved');
  const before = (await page.locator('#rok').boundingBox())!;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/runs/*/edits', async (route) => {
    await held;
    await route.continue();
  });
  await page.keyboard.press('s');
  await expect(state).toHaveText('Saving…');
  await expect(state).toHaveAttribute('data-state', 'saving');
  release();
  await expect(state).toHaveText('Saved');
  // It sits in the gap of the row: Success is where it was, and the state ends before it.
  const box = (await state.boundingBox())!;
  const after = (await page.locator('#rok').boundingBox())!;
  expect(after).toEqual(before);
  expect(box.x + box.width).toBeLessThanOrEqual(after.x);
  expect([box.width, box.height]).toEqual([64, 24]);
});

test('the drive lane marks where a rescue turns from recovery into correction, and the tooltips name both parts', tag, async ({ page }) => {
  await open(page, '/#review');
  // Run #1: a human took over at 14.3 s; the subtask moves on to hold at 15.1 s, which is where the first pass puts the split.
  const split = (await page.locator('#lsplit').boundingBox())!;
  const hold = (await page.locator('#ltask .sg').nth(3).boundingBox())!;
  expect(split.x + 1).toBeCloseTo(hold.x, 1);
  expect(split.width).toBe(2);
  const tip = page.locator('#tip');
  let p = await at(page, 0.64, '#ldrive');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toHaveText('Recovery · 14.3 s to 15.1 s');
  p = await at(page, 0.8, '#ldrive');
  await page.mouse.move(p.x, p.y);
  await expect(tip).toHaveText('Correction · 15.1 s to 22.8 s');
  await expect(page.locator('#ldrive .sg').nth(1)).toHaveAccessibleName('Rescue, 14.3 to 22.8 seconds: recovery to 15.1, then correction');
  // A run nobody rescued has no line.
  await row(page, 0).click();
  await expect(page.locator('#lsplit')).toHaveCount(0);
});

test('the editor lists Recovery and Correction of each rescue, and the split moves by dragging and by the arrow keys', tag, async ({ page, appServer }) => {
  await open(page, '/?edit#review');
  const parts = () => page.locator('#rsplit tbody tr').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent!.trim()).join(' | ')));
  expect(await parts()).toEqual(['Recovery | 14.3 s | 15.1 s | 0.8 s | 24 f', 'Correction | 15.1 s | 22.8 s | 7.8 s | 233 f']);
  expect((await page.locator('#rsplit').boundingBox())!.height).toBe(110);
  expect((await stored(appServer!, 1)).kinds).toBe('policy 0-428, recovery 428-452, correction 452-685');

  const handle = page.locator('.handle.split');
  await expect(handle).toHaveRole('slider');
  await expect(handle).toHaveAccessibleName('Where recovery ends and correction starts');
  await drag(page, '.handle.split', 480 / 685, '#ldrive');
  expect(await parts()).toEqual(['Recovery | 14.3 s | 16.0 s | 1.7 s | 52 f', 'Correction | 16.0 s | 22.8 s | 6.8 s | 205 f']);
  await saved(page);
  expect((await stored(appServer!, 1)).kinds).toBe('policy 0-428, recovery 428-480, correction 480-685');
  // The subtasks did not move with it.
  expect((await stored(appServer!, 1)).labels).toBe('reach 0-151 auto, grasp 151-288 auto, lift 288-452 auto, hold 452-685 auto');

  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '481');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '451');
  await expect(handle).toHaveAttribute('aria-valuetext', '15.0 seconds');
  await saved(page);
  expect((await stored(appServer!, 1)).kinds).toBe('policy 0-428, recovery 428-451, correction 451-685');
  // The arrows moved the split, not the video.
  await expect(page.locator('#rframe')).toHaveText('f 0');

  await page.locator('#rname').blur();
  await page.locator('#play').focus();
  await page.keyboard.press(`${mod}+z`);
  await saved(page);
  expect((await stored(appServer!, 1)).kinds).toBe('policy 0-428, recovery 428-481, correction 481-685');
  await expect(page.locator('#ldrive .sg').nth(1).locator('.part').first()).toHaveAttribute('data-tip', 'Recovery · 14.3 s to 16.0 s');
});

test('quality is set with the keys 1 to 5 and in the details drawer, and a run is excluded from packs in one click', tag, async ({ page, appServer }) => {
  await open(page, '/#review');
  await keepAnnouncements(page);
  await page.keyboard.press('4');
  await expect.poll(() => announcements(page)).toContain('Quality 4 of 5');
  await expect(page.locator('#rtags [data-tag="quality"]')).toHaveText('quality 4');
  await saved(page);
  expect((await stored(appServer!, 1)).quality).toBe(4);

  await page.locator('#info').click();
  const radios = page.locator('#rquality [role="radio"]');
  await expect(radios).toHaveText(['1', '2', '3', '4', '5']);
  await expect(radios.nth(3)).toHaveAttribute('aria-checked', 'true');
  await radios.nth(1).click();
  await saved(page);
  expect((await stored(appServer!, 1)).quality).toBe(2);
  await keepAnnouncements(page);
  await page.keyboard.press('0');
  await expect.poll(() => announcements(page)).toContain('Quality cleared');
  await expect(page.locator('#rtags [data-tag="quality"]')).toHaveCount(0);
  await saved(page);
  expect((await stored(appServer!, 1)).quality).toBeNull();
  expect((await page.locator('#rquality').boundingBox())!.height).toBe(88);

  const exclude = page.locator('#rexcl');
  await expect(exclude).toHaveText('Exclude from packs');
  await exclude.click();
  await expect(exclude).toHaveText('Excluded from packs');
  await expect(exclude).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 1)).toHaveClass('run on excl');
  await expect(page.locator('#rtags [data-tag="excluded"]')).toHaveText('excluded');
  await saved(page);
  expect((await stored(appServer!, 1)).excluded).toBe(true);
  await page.reload();
  await expect(row(page, 1)).toHaveClass('run on excl');
});

test('the Rules card shows the agreement the server counted, and it follows a moved boundary', tag, async ({ page }) => {
  const cells = () => page.locator('#prules .prl li small');
  await open(page, '/#run');
  await page.locator('#plan > summary').click();
  // The seeded session is labelled and nobody has moved a boundary: the rules agree with every one of the 40 runs.
  await expect(cells()).toHaveText(['40/40 runs', '40/40 runs', '40/40 runs', '40/40 runs']);
  expect((await (await page.request.get('/api/review/agreement')).json()).agreement).toEqual(['reach', 'grasp', 'lift', 'hold'].map((subtask) => ({ subtask, agree: 40, total: 40 })));

  // On run #1 a person moves the end of grasp from 9.6 s to 11.0 s, which is more than 0.3 s from where the rules ended it.
  await open(page, '/?edit#review');
  await expect(chip(page, 'suspect')).toHaveText('Suspect 0');
  await drag(page, '.handle[data-lane="task"][data-i="2"]', 330 / 685, '#ltask');
  await saved(page);
  await expect(chip(page, 'suspect')).toHaveText('Suspect 1');
  await chip(page, 'suspect').click();
  await expect(page.locator('#rlist .run .nm')).toHaveText(['#1']);
  await expect(live(page)).toHaveText('Suspect: 1 run');

  await page.goto('/#run');
  await expect(cells()).toHaveText(['40/40 runs', '39/40 runs', '40/40 runs', '40/40 runs']);
  // Undone, the rules agree again.
  await page.goto('/#review');
  await page.keyboard.press(`${mod}+z`);
  await saved(page);
  await expect(chip(page, 'suspect')).toHaveText('Suspect 0');
  await page.goto('/#run');
  await expect(cells()).toHaveText(['40/40 runs', '40/40 runs', '40/40 runs', '40/40 runs']);
});

test('a run from the logger is marked proposed on the lanes and in the editor until C or Confirm, and an edit confirms what it touches', tag, async ({ page, baseURL, appServer }) => {
  await open(page, '/#review');
  const { index } = await sendEpisode(page, baseURL!, realFiles());
  // Review opens on the most recent unlabelled run.
  await open(page, '/?edit#review');
  await expect(page.locator('#rname')).toHaveText(`Run #${index}`);
  await expect(row(page, index)).toHaveAccessibleName(`#${index} , failed, proposed, 09:10`);
  await expect(page.locator('#rtags [data-tag="proposed"]')).toHaveText('proposed');
  await expect(page.locator('#ltask .sg.prop')).toHaveCount(4);
  await expect(page.locator('#ltask .sg').first()).toHaveAttribute('data-tip', 'Reach · proposed · 0.0 s to 5.0 s');
  await expect(page.locator('#ltask .sg').first()).toHaveAccessibleName('Reach, proposed, 0.0 to 5.0 seconds');
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · proposed · 12.0 s');
  await expect(page.locator('#editp .ptag')).toHaveText(['proposed', 'proposed', 'proposed', 'proposed', 'proposed']);
  expect((await stored(appServer!, index)).labels).toBe('reach 0-150 auto?, grasp 150-287 auto?, lift 287-451 auto?, hold 451-684 auto?');

  // Moving the end of reach makes reach and grasp a person's labels; lift and hold stay proposals.
  await drag(page, '.handle[data-lane="task"][data-i="1"]', 120 / 684, '#ltask');
  await saved(page);
  await expect(page.locator('#ltask .sg.prop')).toHaveCount(2);
  await expect(page.locator('#editp .ptag')).toHaveCount(3);
  expect((await stored(appServer!, index)).labels).toBe('reach 0-120 human, grasp 120-287 human, lift 287-451 auto?, hold 451-684 auto?');

  await page.locator('#play').focus();
  await keepAnnouncements(page);
  await page.keyboard.press('c');
  await expect.poll(() => announcements(page)).toContain('Labels confirmed');
  await expect(page.locator('#ltask .sg.prop')).toHaveCount(0);
  await expect(page.locator('#rconfirm')).toHaveCount(0);
  await expect(page.locator('#rtags')).toHaveCount(0);
  await saved(page);
  expect(await stored(appServer!, index)).toMatchObject({ source: 'auto', confirmed: true, labels: 'reach 0-120 human, grasp 120-287 human, lift 287-451 auto, hold 451-684 auto' });

  // Undo brings the proposals back, and the button does what the key did.
  await page.keyboard.press(`${mod}+z`);
  await expect(page.locator('#ltask .sg.prop')).toHaveCount(2);
  await page.locator('#rconfirm').click();
  await expect(page.locator('#rconfirm')).toHaveCount(0);
  await saved(page);
  expect((await stored(appServer!, index)).confirmed).toBe(true);
});

test('Review opens on the most recent unlabelled run, and U or Next unlabelled goes through the ones left', tag, async ({ page, baseURL }) => {
  // With every run labelled it opens as before, on the first failed run.
  await open(page, '/#review');
  await expect(page.locator('#rname')).toHaveText('Run #1');
  await expect(page.locator('#rnext')).toHaveCount(0);

  const first = await sendEpisode(page, baseURL!, realFiles());
  const second = await sendEpisode(page, baseURL!, realFiles());
  await reopen(page);
  await expect(page.locator('#rname')).toHaveText(`Run #${second.index}`);
  await expect(page.locator('#rnext')).toHaveText('Next unlabelled');
  await page.keyboard.press('u');
  await expect(page.locator('#rname')).toHaveText(`Run #${first.index}`);
  await expect(row(page, first.index)).toHaveClass('run on');
  // From the oldest it goes round to the newest again.
  await page.locator('#rnext').click();
  await expect(page.locator('#rname')).toHaveText(`Run #${second.index}`);
  await page.keyboard.press('c');
  await expect(page.locator('#rnext')).toHaveText('Next unlabelled');
  await page.keyboard.press('u');
  await expect(page.locator('#rname')).toHaveText(`Run #${first.index}`);
  // It is the last one: there is nowhere to go from it, and once it is confirmed nothing is left.
  await expect(page.locator('#rnext')).toHaveCount(0);
  await page.keyboard.press('u');
  await expect(live(page)).toHaveText('No other unlabelled run');
  await page.keyboard.press('c');
  await reopen(page);
  await expect(page.locator('#rname')).toHaveText('Run #1');
});

test('runs are picked with click, Shift-click, Ctrl or Cmd-click and the keyboard, and a bulk action changes them all and can be undone', tag, async ({ page, appServer }) => {
  await open(page, '/#review');
  await row(page, 3).click();
  await expect(page.locator('#rbulk')).toHaveCount(0);
  await row(page, 6).click({ modifiers: ['Shift'] });
  await expect(page.locator('#rlist .run.sel')).toHaveCount(4);
  await expect(page.locator('#rbulkn')).toHaveText('4 selected');
  await row(page, 8).click({ modifiers: ['ControlOrMeta'] });
  await row(page, 4).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#rlist .run.sel .nm')).toHaveText(['#3', '#5', '#6', '#8']);
  await expect(row(page, 5)).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 4)).toHaveAttribute('aria-pressed', 'false');
  // The open run stayed open through all of it.
  await expect(page.locator('#rname')).toHaveText('Run #3');
  await page.keyboard.press('Escape');
  await expect(page.locator('#rbulk')).toHaveCount(0);

  // By keyboard: X takes the open run, Shift with the down arrow grows the selection.
  await row(page, 10).click();
  await page.keyboard.press('x');
  await expect(page.locator('#rbulkn')).toHaveText('1 selected');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(row(page, 12)).toBeFocused();
  await expect(page.locator('#rlist .run.sel .nm')).toHaveText(['#10', '#11', '#12']);

  const outcomes = async () => Promise.all([10, 11, 12].map(async (e) => (await stored(appServer!, e)).outcome));
  expect(await outcomes()).toEqual(['failed', 'autonomous_success', 'autonomous_success']);
  await page.locator('#rbulk [data-bulk="f"]').click();
  // #10 had failed already, by the first pass; now a person says so, which is a change too and is undone with the rest.
  await expect(page.locator('#rbulkdone')).toHaveText('3 runs changedUndo');
  await expect(live(page)).toHaveText('3 runs changed');
  await expect(row(page, 11).locator('.dot')).toHaveClass('dot f');
  expect(await outcomes()).toEqual(['failed', 'failed', 'failed']);
  await page.locator('#rbulkundo').click();
  await expect(row(page, 11).locator('.dot')).toHaveClass('dot s');
  await saved(page);
  expect(await outcomes()).toEqual(['failed', 'autonomous_success', 'autonomous_success']);
  await expect(page.locator('#rbulkdone')).toHaveCount(0);

  // Success is resolved run by run: #10 was rescued, so it is completed with help.
  await page.locator('#rbulk [data-bulk="s"]').click();
  await expect(row(page, 10).locator('.dot')).toHaveClass('dot s h');
  await saved(page);
  expect(await outcomes()).toEqual(['completed_with_help', 'autonomous_success', 'autonomous_success']);

  await page.locator('#rbulk [data-bulk="q3"]').click();
  await saved(page);
  await expect(page.locator('#rbulkdone')).toHaveText('3 runs changedUndo');
  expect((await Promise.all([10, 11, 12].map((e) => stored(appServer!, e)))).map((r) => r.quality)).toEqual([3, 3, 3]);
  await page.locator('#rbulk [data-bulk="exclude"]').click();
  await expect(page.locator('#rlist .run.excl')).toHaveCount(3);
  await saved(page);
  expect((await Promise.all([10, 11, 12].map((e) => stored(appServer!, e)))).map((r) => r.excluded)).toEqual([true, true, true]);
  await expect(page.locator('#rbulk [data-bulk="exclude"]')).toHaveCount(0);
  await page.locator('#rbulkundo').click();
  await expect(page.locator('#rlist .run.excl')).toHaveCount(0);
  await saved(page);
  expect((await Promise.all([10, 11, 12].map((e) => stored(appServer!, e)))).map((r) => [r.excluded, r.quality])).toEqual([[false, 3], [false, 3], [false, 3]]);
  await page.locator('#rbulk [data-bulk="clear"]').click();
  await expect(page.locator('#rlist .run.sel')).toHaveCount(0);
});

test('bulk Confirm labels every picked proposal at once', tag, async ({ page, baseURL, appServer }) => {
  await open(page, '/#review');
  const a = await sendEpisode(page, baseURL!, realFiles());
  const b = await sendEpisode(page, baseURL!, realFiles());
  await reopen(page);
  await row(page, a.index).click({ modifiers: ['ControlOrMeta'] });
  await row(page, b.index).click({ modifiers: ['ControlOrMeta'] });
  await page.locator('#rbulk [data-bulk="confirm"]').click();
  await expect(page.locator('#rbulkdone')).toHaveText('2 runs changedUndo');
  await expect(page.locator('#rconfirm')).toHaveCount(0);
  expect((await Promise.all([a.index, b.index].map((e) => stored(appServer!, e)))).map((r) => r.confirmed)).toEqual([true, true]);
});

test('the open run lends its boundaries, or one segment name, to every run in the picked range', tag, async ({ page, appServer }) => {
  await open(page, '/?edit#review');
  await drag(page, '.handle[data-lane="task"][data-i="2"]', 330 / 685, '#ltask');
  await saved(page);
  expect((await stored(appServer!, 1)).labels).toBe('reach 0-151 auto, grasp 151-330 human, lift 330-452 human, hold 452-685 auto');
  const before = (await stored(appServer!, 3)).labels;

  await row(page, 2).click({ modifiers: ['ControlOrMeta'] });
  await row(page, 4).click({ modifiers: ['Shift'] });
  await expect(page.locator('#rlist .run.sel .nm')).toHaveText(['#2', '#3', '#4']);
  const lend = page.locator('#rbulk [data-bulk="boundaries"]');
  await expect(lend).toHaveText('Boundaries of #1 to #2 to #4');
  await lend.click();
  await expect(page.locator('#rbulkdone')).toHaveText('3 runs changedUndo');
  // Each run takes the cuts at the same share of its own length: run #3 is 388 frames long.
  const frames = (await appServer!.query<{ frames: number }>(`select r.frames from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = 3`))[0].frames;
  const cut = (f: number) => Math.round((f * frames) / 685);
  expect((await stored(appServer!, 3)).labels).toBe(`reach 0-${cut(151)} human, grasp ${cut(151)}-${cut(330)} human, lift ${cut(330)}-${cut(452)} human, hold ${cut(452)}-${frames} human`);
  await page.locator('#rbulkundo').click();
  await saved(page);
  expect((await stored(appServer!, 3)).labels).toBe(before);

  // One name: the open run's second segment becomes "hold", and the range takes that name on its second segment.
  await page.locator('#editp [data-dd="1"]').click();
  await page.locator('#editp [data-k="1"][data-v="hold"]').click();
  // The focus stays on the dropdown the pick came from.
  await expect(page.locator('#editp [data-dd="1"]')).toBeFocused();
  await page.locator('#rbseg').selectOption({ label: '2 · hold' });
  await page.locator('#rbulk [data-bulk="relabel"]').click();
  await expect(page.locator('#rbulkdone')).toHaveText('3 runs changedUndo');
  expect((await stored(appServer!, 3)).labels).toMatch(/^reach 0-\d+ auto, hold \d+-\d+ human, lift /);
  expect((await stored(appServer!, 5)).labels).toMatch(/^reach 0-\d+ auto, grasp /);
});

test('the flagged episodes are listed with why, one click excludes one from packs, and Train stops counting it', tag, async ({ page, baseURL, appServer }) => {
  await open(page, '/#review');
  const packId = await page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).state.packs[0].id as string);
  const flags = async () => (await (await page.request.get(`/api/review/flags?pack=${packId}`)).json()).flagged as { index: number; flags: string[] }[];
  // The seeded runs are 7 to 23 seconds long and none stands out.
  expect(await flags()).toEqual([]);
  await expect(chip(page, 'flagged')).toHaveText('Flagged 0');
  // An episode of 100 seconds arrives from the logger.
  const { index } = await sendEpisode(page, baseURL!, realFiles(), 3000);
  expect((await flags()).map((f) => [f.index, f.flags])).toEqual([[index, ['outlier_length']]]);
  await page.request.post('/api/train/selection', { data: { id: crypto.randomUUID(), kind: 'rec', source: packId, run: index, on: true } });
  await reopen(page);

  await expect(chip(page, 'flagged')).toHaveText('Flagged 1');
  await chip(page, 'flagged').click();
  await expect(page.locator('#rlist .run .nm')).toHaveText([`#${index}`]);
  await expect(page.locator('#rlist .rflag .muted')).toHaveText(['outlier length']);
  // Train counts the run while it is in the packs.
  const episodes = async () => {
    await page.evaluate(() => (location.hash = '#train'));
    const text = (await page.locator('#tsum').textContent())!;
    await page.evaluate(() => (location.hash = '#review'));
    return Number(/^(\d+) episodes/.exec(text)![1]);
  };
  const counted = await episodes();
  const picked = async () => (await appServer!.query<{ n: number }>(`select count(*)::int as n from run r join pack p on p.id = r.pack_id where p.position = 0 and r.train_selected and not r.excluded`))[0].n;
  const before = await picked();

  const exclude = page.locator(`#rlist [data-excl="${index}"]`);
  await expect(exclude).toHaveAccessibleName(`Exclude run ${index} from packs`);
  await exclude.click();
  await expect(exclude).toHaveText('Excluded');
  await expect(exclude).toHaveAttribute('aria-pressed', 'true');
  await saved(page);
  expect((await stored(appServer!, index)).excluded).toBe(true);
  expect(await picked()).toBe(before - 1);
  const run = (await (await page.request.get('/api/bootstrap')).json()).state.packs[0].runs[index];
  expect([run.tr, run.review.excluded]).toEqual([false, true]);
  expect(await episodes()).toBe(counted - 1);
});

test('the joint charts carry the names the dataset gives its joints', tag, async ({ page, baseURL }) => {
  await open(page, '/#review');
  const names = ['shoulder_pan.pos', 'shoulder_lift.pos', 'elbow_flex.pos', 'wrist_flex.pos', 'wrist_roll.pos', 'gripper.pos'];
  const { index } = await sendEpisode(page, baseURL!, realFiles(), undefined, names);
  await reopen(page);
  await expect(page.locator('#rname')).toHaveText(`Run #${index}`);
  await expect(page.locator('#chart-state .cjoint')).toHaveText(names);
  await page.locator('#chart-state .cjoint').nth(5).click();
  await expect(page.locator('#chart-action figcaption b')).toHaveText('Action · gripper.pos');
});

test('every new control on Review is reached by Tab, is at least 24 by 24 px, and says what it is', tag, async ({ page, baseURL }) => {
  await open(page, '/#review');
  await sendEpisode(page, baseURL!, realFiles());
  await open(page, '/?edit#review');
  await page.locator('#info').click();
  await row(page, 3).click({ modifiers: ['ControlOrMeta'] });
  await row(page, 5).click({ modifiers: ['Shift'] });
  const controls = page.locator('#rchips button, #rbulk button, #rbulk select, #rconfirm, #rnext, #rquality button, .handle.split');
  const facts = await controls.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { name: el.getAttribute('aria-label') || el.textContent!.trim(), w: Math.round(box.width), h: Math.round(box.height), tab: (el as HTMLElement).tabIndex };
    }),
  );
  expect(facts.length).toBeGreaterThan(25);
  expect(facts.filter((f) => f.w < 24 || f.h < 24)).toEqual([]);
  expect(facts.filter((f) => f.tab !== 0 || !f.name)).toEqual([]);
});

test('on a phone Select picks runs by touch, and the bulk row sets their quality and outcome; a desktop has no Select chip', tag, async ({ page, appServer }) => {
  await open(page, '/#review');
  await expect(page.locator('#rpick')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const pick = page.locator('#rpick');
  await expect(pick).toBeVisible();
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  // It is the first thing in the row, before All, and a 24 px target.
  const [pickBox, allBox] = [(await pick.boundingBox())!, (await chip(page, 'all').boundingBox())!];
  expect(pickBox.x).toBeLessThan(allBox.x);
  expect(Math.min(pickBox.width, pickBox.height)).toBeGreaterThanOrEqual(24);

  // Without Select a tap opens the run, as before.
  await row(page, 2).click();
  await expect(page.locator('#v-review')).toHaveClass(/detail/);
  await page.locator('#back').click();

  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await row(page, 3).click();
  await row(page, 5).click();
  await row(page, 6).click();
  await row(page, 6).click();
  await expect(page.locator('#v-review')).not.toHaveClass(/detail/);
  await expect(page.locator('#rbulkn')).toHaveText('2 selected');
  await expect(page.locator('#rlist .run.sel .nm')).toHaveText(['#3', '#5']);
  for (const control of await page.locator('#rbulk button').all()) {
    const box = (await control.boundingBox())!;
    expect(Math.min(box.width, box.height), await control.textContent() ?? '').toBeGreaterThanOrEqual(24);
  }

  await page.locator('#rbulk [data-bulk="q4"]').click();
  await expect(page.locator('#rbulkdone')).toContainText('2 runs changed');
  await saved(page);
  expect((await Promise.all([3, 4, 5].map((e) => stored(appServer!, e)))).map((r) => r.quality)).toEqual([4, null, 4]);

  // The picks stay after a bulk action, so the next one applies to the same runs.
  await expect(page.locator('#rbulkn')).toHaveText('2 selected');
  await page.locator('#rbulk [data-bulk="f"]').click();
  await saved(page);
  expect((await Promise.all([3, 4, 5].map((e) => stored(appServer!, e)))).map((r) => r.outcome)).toEqual(['failed', 'autonomous_success', 'failed']);

  // Turning Select off drops the picks, and a tap opens a run again.
  await row(page, 7).click();
  await pick.click();
  await expect(page.locator('#rbulk')).toHaveCount(0);
  await row(page, 7).click();
  await expect(page.locator('#v-review')).toHaveClass(/detail/);
});
