import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pdfText } from '../../lib/domain/report';
import { addStationByApi } from './arms';
import { realFiles, sendEpisode } from './episodes';
import { expect, open, saved, test } from './harness';
import { TARGET } from './target';

// Results v2 (SPEC B6, B13, B15, B16, B18): what Results shows beyond the prototype's two cards. Every number asserted here is
// also pinned by tests/unit/results-view.test.ts against the seed, and the library under it against scipy.
test.use({ viewport: { width: 1280, height: 900 } });
test.skip(TARGET !== 'app', 'the prototype has two cards and a bare percent');

const TAG = { tag: '@results' };
const tab = (page: Page, id: string) => page.locator(`#xtab-${id}`);
const panel = (page: Page) => page.locator('#xpanel');
/** The open panel as the lines a reader sees: a rate or a range as "label: numbers", a table row with " | " between cells. */
const lines = (page: Page) =>
  panel(page).evaluate((el) =>
    [...el.querySelectorAll('[data-block]')].flatMap((block) => {
      const text = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (block.matches('table')) return [text(block.querySelector('caption')), ...[...block.querySelectorAll('tr')].map((row) => [...row.children].map(text).join(' | '))];
      return block.matches('.xrow') ? [`${text(block.querySelector('.xlab'))}: ${text(block.querySelector('.xval'))}`] : [text(block)];
    }),
  );
/** Saves a run the way the Run screen does, on the day the frozen clock shows. */
const saveRun = (page: Page, model: string, outcome: string, segs: [string, number, number][]) =>
  page.request.post('/api/runs', { data: { id: randomUUID(), model, planner: '', outcome, frames: segs.reduce((n, s) => n + s[2], 0), segs, clock: '10:00', date: '2026-11-10' } });

test('the list gives each rate its count and its range, and lists model runs by day', TAG, async ({ page }) => {
  await open(page, '/#results');
  await expect(page.locator('.xpack .xrate b')).toHaveText(['78%', '85%', '50%', '70%']);
  await expect(page.locator('.xpack .xrate .xn')).toHaveText(['31/40', '17/20', '10/20', '14/20']);
  await expect(page.locator('#xrate0')).toHaveAttribute('title', '31 of 40 runs succeeded on their own · 95% range 62 to 88%');
  await expect(page.locator('#xrate0')).toHaveText('78%31/40, 95% range 62 to 88%');
  const bar = await page.locator('#xrate0 .xmini i').getAttribute('style');
  expect(Number(/left:\s?([\d.]+)%/.exec(bar!)![1])).toBeCloseTo(62.4966, 3);
  expect(Number(/width:\s?([\d.]+)%/.exec(bar!)![1])).toBeCloseTo(25.1874, 3);
  // The cell is the box the manifest masks, and the name next to it is whole.
  expect(await page.locator('#xrate1').boundingBox()).toMatchObject({ width: 38, height: 38 });
  expect(await page.locator('.xpack .pk b').nth(1).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // A batch run today with a lower rate than every other goes first: the list is by day, not by rate.
  await saveRun(page, 'smolvla_100', 'f', [['b', 0, 300]]);
  await page.goto('about:blank');
  await open(page, '/#results');
  await expect(page.locator('.xpack .pk b')).toHaveText(['smolvla_100', 'pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules', 'pi0.5 LoRA v1b', 'pi0.5 LoRA v1']);
  await expect(page.locator('.xpack .xrate b').first()).toHaveText('0%');
  await expect(page.locator('.xpack .xrate .xn').first()).toHaveText('0/1');
});

test('Outcomes shows the three outcomes and the intervention rate, each with its count and range', TAG, async ({ page }) => {
  await open(page, '/#results');
  expect(await page.locator('#xmore').boundingBox()).toMatchObject({ height: 520 });
  await expect(page.getByRole('tab')).toHaveText(['Outcomes', 'Progress', 'Rescues', 'Failures', 'Compare', 'A/B', 'Smoothness', 'Stations', 'Open in Rerun']);
  await expect(tab(page, 'outcomes')).toHaveAttribute('aria-selected', 'true');
  expect(await lines(page)).toEqual([
    'Autonomous success: 31 of 40 · 78% · 95% range 62 to 88%',
    'Completed with help: 0 of 40 · 0% · 95% range 0 to 9%',
    'Failed: 9 of 40 · 23% · 95% range 12 to 38%',
    'Intervention rate: 9 of 40 · 23% · 95% range 12 to 38% · runs with a takeover',
    "Not marked as one setup. If lighting or the object's start position changed between runs, the runs are not independent and every range here is too narrow.",
    'These ranges assume independent runs, a setup that does not drift and a number of runs decided before the batch started (research notes 1.4, the caveat of arXiv 2405.05439).',
  ]);
  // Every rate row draws its range.
  await expect(panel(page).locator('.xrow .ci .rng')).toHaveCount(4);

  // The setup box is the team's word, and the database keeps it.
  await page.locator('#xsetup').check();
  expect((await lines(page))[4]).toBe("Marked as one setup: lighting and the object's start position stayed the same for every run.");
  await saved(page);
  await page.goto('about:blank');
  await open(page, '/#results');
  await expect(page.locator('#xsetup')).toBeChecked();

  // The tabs are one Tab stop; the arrow keys move between them.
  await tab(page, 'outcomes').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'progress')).toBeFocused();
  await expect(tab(page, 'progress')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tab(page, 'viewer')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'outcomes')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#xexport')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel(page)).toBeFocused();
});

test('Progress shows partial credit and the funnel, and Rescues the times, the parts per subtask and the trend across rounds', TAG, async ({ page }) => {
  await open(page, '/#results');
  await tab(page, 'progress').click();
  expect((await lines(page)).slice(1)).toEqual([
    'Mean progress: 3.6 of 4 subtasks · 91% · 95% range 79 to 97% · 40 runs',
    'Funnel: runs that got to each subtask and finished it',
    'Subtask | Reached | Finished',
    'Reach | 40 of 40 · 100% · 95% range 91 to 100% | 40 of 40 · 100% · 95% range 91 to 100%',
    'Grasp | 40 of 40 · 100% · 95% range 91 to 100% | 39 of 40 · 98% · 95% range 87 to 100%',
    'Lift | 39 of 40 · 98% · 95% range 87 to 100% | 36 of 40 · 90% · 95% range 77 to 96%',
    'Hold | 36 of 40 · 90% · 95% range 77 to 96% | 31 of 40 · 78% · 95% range 62 to 88%',
  ]);
  await expect(panel(page).locator('tbody .sw')).toHaveClass(['sw t0', 'sw t1', 'sw t2', 'sw t3']);

  await tab(page, 'rescues').click();
  expect(await lines(page)).toEqual([
    'Rescue rate: 9 of 40 · 23% · 95% range 12 to 38% · runs with a takeover',
    'Time to first rescue: median 30.0 s · middle half 14.3 s to 30.0 s · range 9.5 s to 30.4 s · 9 rescued runs, 31 never rescued',
    'Completion time: median 13.2 s · middle half 10.4 s to 16.1 s · range 9.8 s to 28.8 s · 31 completed runs',
    'Recoveries and corrections by subtask',
    'Subtask | Recoveries | Corrections',
    'Reach | 0 | 0',
    'Grasp | 1 | 0',
    'Lift | 3 | 1',
    'Hold | 0 | 8',
    'Human time: 104.0 s of driving over 9 rescues · 3.4 s per autonomous success (31)',
    'Trend across rounds: this model has no earlier round with runs here, so there is no trend yet.',
  ]);

  // pi0.5 LoRA v1b trained on the recoveries of v1, so v1 is the round before it.
  await page.locator('[data-xp="2"]').click();
  await tab(page, 'rescues').click();
  expect((await lines(page)).slice(-5)).toEqual([
    'Round | Model run | Rescued',
    '1 | pi0.5 LoRA v1 · example | 6 of 20 · 30% · 95% range 15 to 52%',
    '2 | pi0.5 LoRA v1b · example | 10 of 20 · 50% · 95% range 30 to 70%',
    'Round 1 to round 2: +20 points · 95% range -10 to +45 points.',
    'No clear trend across rounds yet (trend test p = 0.20).',
  ]);
});

test('Compare leaves examples out until asked, then gives the difference, the probability, the exact test, the runs needed and a verdict', TAG, async ({ page }) => {
  await open(page, '/#results');
  await tab(page, 'compare').click();
  await expect(page.locator('#xcmp')).toBeDisabled();
  expect(await lines(page)).toEqual(['There is no other model run with runs to compare with yet. Example model runs are left out.']);

  await page.locator('#xexamples').check();
  await expect(page.locator('#xcmp optgroup')).toHaveCount(2);
  await expect(page.locator('#xcmp optgroup').first()).toHaveAttribute('label', 'Same model, other planner');
  await expect(page.locator('#xcmp option')).toHaveText(['pi0.5 LoRA v2 + Rules · Oct 26 · example', 'pi0.5 LoRA v1b · Oct 25 · example', 'pi0.5 LoRA v1 · Oct 24 · example']);
  expect(await lines(page)).toEqual([
    'A: pi0.5 LoRA v2 · Oct 26',
    'B: pi0.5 LoRA v2 + Rules · Oct 26 · example',
    'A · autonomous success: 31 of 40 · 78% · 95% range 62 to 88%',
    'B · autonomous success: 17 of 20 · 85% · 95% range 64 to 95%',
    'Difference, B minus A: +7 points · 95% range -16 to +25 points.',
    'Probability that B beats A: 72%, from these runs with no prior preference for either.',
    'Fisher exact test: p = 0.73. It is honest for one look at a number of runs fixed in advance.',
    'A planned test would need about 424 runs per model to tell a gap this size at 80 percent power: about 384 more for A and about 404 more for B.',
    'Evidence so far: the runs are 0.04 times as likely if the models differ as if they are the same. A winner is named at 20 times.',
    'Not enough runs to tell: the difference is not clear yet, and about 404 more runs per model would tell.',
    'We name a winner only when the runs so far are at least 20 times more likely if the models differ than if they are the same; you can check after every run and the chance of a false winner stays under 5 percent. Looking after every run is safe.',
    'Same model (pi0.5 LoRA v2), different planner (no planner against Rules): this comparison isolates the planner.',
    'At least one side is an example model run with generated runs, not runs of a robot.',
  ]);

  // Holding the planner fixed instead: another model with no planner.
  await page.locator('#xcmp').selectOption({ label: 'pi0.5 LoRA v1 · Oct 24 · example' });
  const other = await lines(page);
  expect(other[1]).toBe('B: pi0.5 LoRA v1 · Oct 24 · example');
  expect(other).toContain('Same planner (no planner), different model: this comparison isolates the model.');
  expect(other).toContain('Fisher exact test: p = 0.54. It is honest for one look at a number of runs fixed in advance.');
});

test('Failures names a run for each row, and it opens in Review at the failure marker', TAG, async ({ page }) => {
  await open(page, '/#results');
  await tab(page, 'failures').click();
  expect((await lines(page)).slice(1)).toEqual([
    'Failures by subtask and reason',
    'Subtask | Reason | Runs | Example',
    'Grasp | No grasp | 1 | #16 at 8.2 s',
    'Lift | Grasp slip | 3 | #1 at 12.9 s',
    'Hold | Dropped after lift | 5 | #10 at 28.7 s',
  ]);
  await panel(page).getByRole('link', { name: '#16 at 8.2 s' }).click();
  await expect(page).toHaveURL(/#review\/[0-9a-f-]{36}\?t=8\.2$/);
  await expect(page.locator('#v-review')).toBeVisible();
  await expect(page.locator('#rname')).toHaveText('Run #16');
  await expect(page.locator('#rt')).toHaveText('8.2 s');
});

test('a model run with two counted runs says there are not enough, counts the helped run apart and leaves the aborted one out', TAG, async ({ page }) => {
  await open(page, '/#results');
  await saveRun(page, 'smolvla_100', 's', [['b', 0, 300]]);
  await saveRun(page, 'smolvla_100', 's', [['b', 0, 100], ['e', 100, 50], ['b', 150, 150]]);
  await saveRun(page, 'smolvla_100', 'aborted', [['b', 0, 90]]);
  await page.goto('about:blank');
  await open(page, '/#results');
  await page.locator('.xpack', { hasText: 'smolvla_100' }).locator('.xhead').click();
  await expect(page.locator('#xstage .rhead')).toHaveText('Model runsmolvla_100Today');
  const card = page.locator('#xstage > .xcard').first();
  await expect(card.locator('.xbig')).toHaveText('50%1 of 2 runs');
  await expect(card.locator('.xnote')).toHaveText('95% range 9 to 91% · 1 rescued · 1 more completed with help · 1 aborted, left out');
  await expect(page.locator('.xpack.on .xrate .xn')).toHaveText('1/2');
  expect((await lines(page)).slice(0, 6)).toEqual([
    'Autonomous success: 1 of 2 · 50% · 95% range 9 to 91%',
    'Completed with help: 1 of 2 · 50% · 95% range 9 to 91%',
    'Failed: 0 of 2 · 0% · 95% range 0 to 66%',
    'Intervention rate: 1 of 2 · 50% · 95% range 9 to 91% · runs with a takeover',
    '1 aborted run left out of every rate.',
    'Not enough runs to say much: with 2 runs every range here is wide.',
  ]);
  await tab(page, 'compare').click();
  const compared = await lines(page);
  expect(compared.slice(0, 4)).toEqual(['A: smolvla_100 · Today', 'B: pi0.5 LoRA v2 · Oct 26', 'A · autonomous success: 1 of 2 · 50% · 95% range 9 to 91%', 'B · autonomous success: 31 of 40 · 78% · 95% range 62 to 88%']);
  expect(compared.find((l) => l.startsWith('Not enough runs to tell'))).toBe('Not enough runs to tell: the difference is not clear yet, and about 45 more runs per model would tell.');
  expect(compared.at(-1)).toBe('1 aborted run left out.');
  await tab(page, 'failures').click();
  expect(await lines(page)).toEqual(['No failures.']);
});

test('a model not run yet has no box and no rate, and a batch of aborted runs has no rate either', TAG, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('#create').click();
  await saved(page);
  await page.locator('nav a', { hasText: 'Results' }).click();
  await expect(page.locator('.xpack').first().locator('small')).toHaveText('Not run yet');
  await expect(page.locator('.xpack').first().locator('.xrate')).toHaveCount(0);
  await page.locator('.xpack').first().locator('.xhead').click();
  await expect(page.locator('#xstage > .xcard')).toHaveText(['Run a batch with this model to see its success rate.']);
  await expect(page.locator('#xmore')).toHaveCount(0);

  await saveRun(page, 'smolvla_100_dagger', 'aborted', [['b', 0, 90]]);
  await page.goto('about:blank');
  await open(page, '/#results');
  const row = page.locator('.xpack', { hasText: 'smolvla_100_dagger' });
  await expect(row.locator('.xrate')).toHaveCount(0);
  await row.locator('.xhead').click();
  await expect(page.locator('#xstage > .xcard').first()).toHaveText('Every run of this model run was aborted, so there is no success rate.');
  expect((await lines(page))[0]).toBe('The only run was aborted, so there is no rate to show.');
  await tab(page, 'progress').click();
  expect((await lines(page))[1]).toBe('No run of this model run has subtask labels yet.');
  await tab(page, 'ab').click();
  expect(await lines(page)).toEqual(['No A/B session includes this model and planner. Start one on Run: pick "A/B session" in the Model list.']);
});

test('Open in Rerun gives the viewer command with a copy button, and Smoothness measures the runs that have stored joint positions', TAG, async ({ page, baseURL, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, '/#results');
  await sendEpisode(page, baseURL!, realFiles());
  await page.goto('about:blank');
  await open(page, '/#results');

  await tab(page, 'viewer').click();
  // A run that did not come from a Hub dataset has no repo id to offer, so the command waits for one.
  await expect(page.locator('#xvnote')).toContainText('This run did not come from a Hub dataset.');
  await expect(page.locator('#xvneed')).toHaveText('The command needs a repo id like owner/name and a whole episode number.');
  await expect(page.locator('#xvrerun')).toHaveCount(0);
  await page.locator('#xvrepo').fill('chadlab/tube-pick');
  await page.locator('#xvrun').selectOption('7');
  await page.locator('#xvrepo').fill('chadlab/tube-pick');
  await expect(page.locator('#xvep')).toHaveValue('7');
  await expect(page.locator('#xvrerun')).toHaveText('lerobot-dataset-viz --repo-id chadlab/tube-pick --episode-index 7');
  await expect(page.locator('#xvfox')).toHaveText('lerobot-dataset-viz --repo-id chadlab/tube-pick --episode-index 7 --display-mode foxglove');
  await page.locator('[data-copy="xvfox"]').click();
  await expect(page.locator('[data-copy="xvfox"]')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('lerobot-dataset-viz --repo-id chadlab/tube-pick --episode-index 7 --display-mode foxglove');

  await tab(page, 'smooth').click();
  await expect(panel(page).locator('table')).toBeVisible({ timeout: 15_000 });
  const smooth = await lines(page);
  expect(smooth[1]).toMatch(/^Median -\d+\.\d\d · middle half -\d+\.\d\d to -\d+\.\d\d · range -\d+\.\d\d to -\d+\.\d\d · 1 run measured, 40 without stored joint positions\.$/);
  expect(smooth.slice(2, 4)).toEqual(['Smoothness per run', 'Run | Log dimensionless jerk']);
  expect(smooth[4]).toMatch(/^#40 \| -\d+\.\d\d$/);
});

test('the exported report is one PDF page that holds what the screen shows, number for number', TAG, async ({ page }) => {
  await open(page, '/#results');
  await tab(page, 'compare').click();
  await page.locator('#xexamples').check();
  const shown: string[] = [];
  for (const id of ['outcomes', 'progress', 'rescues', 'failures', 'compare', 'ab']) {
    await tab(page, id).click();
    shown.push(...(await lines(page)));
  }
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#xexport').click()]);
  expect(download.suggestedFilename()).toBe('aftershock-report-pi0-5-lora-v2.pdf');
  const bytes = readFileSync(await download.path());
  expect(bytes.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
  expect(bytes.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  const printed = pdfText(new Uint8Array(bytes));
  const text = printed.join(' ');

  expect(printed.slice(0, 3)).toEqual(['AfterShock report', 'Model run: pi0.5 LoRA v2 · Oct 26', 'Task: Pick up the tube by the cap and lift it']);
  // The criteria as Run shows them, and the headline card.
  for (const line of ['Success when', 'Grip: The gripper closes on the tube body, about a third of the way down from the cap.', 'Step in when', 'Too long: The pick is still not done after about 30 s.']) expect(text).toContain(line);
  expect(text).toContain('Autonomous success: 78% · 31 of 40 runs · 95% range 62 to 88% · 9 rescued');
  // Every line of every tab is in the file, in the order of the tabs.
  let at = 0;
  for (const line of shown) {
    const found = text.indexOf(line, at);
    expect(found, line).toBeGreaterThanOrEqual(0);
    at = found + line.length;
  }
  expect(shown).toContain('Fisher exact test: p = 0.73. It is honest for one look at a number of runs fixed in advance.');
  // Each failure row has a link to its example run in Review.
  expect(bytes.toString('latin1').match(/\/S \/URI \/URI \(http:\/\/127\.0\.0\.1:\d+\/#review\/[0-9a-f-]{36}\?t=[\d.]+\)/g)).toHaveLength(3);
  expect(text).toContain('Open #16 at 8.2 s');
});

test('the new Results controls are reached with Tab and are at least 24 px', TAG, async ({ page }) => {
  await open(page, '/#results');
  for (const id of ['compare', 'viewer']) {
    await tab(page, id).click();
    // A checkbox is pressed through its label, which is the target.
    for (const target of await page.locator('#xmore button, #xmore select, #xmore input:not([type="checkbox"]), #xmore label.xcheck').all()) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.width, box.height), await target.evaluate((el) => el.id || el.textContent)).toBeGreaterThanOrEqual(24);
    }
  }
  await tab(page, 'failures').click();
  for (const link of await panel(page).getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await tab(page, 'compare').click();
  await tab(page, 'compare').focus();
  const reached: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    reached.push(await page.evaluate(() => document.activeElement!.id));
  }
  // With no other model run to pick, the select is off: the export, the panel, then the examples box.
  expect(reached).toEqual(['xexport', 'xpanel', 'xexamples']);
});

test('on a phone the tab row scrolls by itself: the box and its panel stay in place, and every tab is reached and readable', TAG, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/#results');
  await page.locator('[data-xp="0"]').click();
  const place = () =>
    page.evaluate(() => {
      const more = document.getElementById('xmore')!;
      const panel = document.getElementById('xpanel')!;
      const [m, p] = [more.getBoundingClientRect(), panel.getBoundingClientRect()];
      return { boxScroll: more.scrollLeft, panelLeft: Math.round(p.left - m.left), panelFits: p.width <= m.width, textFits: panel.scrollWidth <= panel.clientWidth + 1 };
    });
  for (const tab of ['outcomes', 'progress', 'rescues', 'failures', 'compare', 'ab', 'smooth', 'stations', 'viewer']) {
    await page.locator(`#xtab-${tab}`).click();
    await expect(page.locator(`#xpanel[data-tab="${tab}"]`)).toBeVisible();
    expect(await place(), tab).toEqual({ boxScroll: 0, panelLeft: 1, panelFits: true, textFits: true });
    await expect(page.locator(`#xtab-${tab}`)).toBeInViewport({ ratio: 0.95 });
  }
  expect((await page.locator('#xmore').boundingBox())!.height).toBe(520);
});

test('Stations pools one model and planner over the stations of the company and splits it by station, each rate with its count and range', TAG, async ({ page }) => {
  await open(page, '/#results');
  await tab(page, 'stations').click();
  await expect(panel(page).locator('table')).toBeVisible();
  expect(await lines(page)).toEqual([
    'Every saved run of pi0.5 LoRA v2 on each station of the company, all of its batches together. Example model runs are left out.',
    'By station',
    'Station | Autonomous success | Intervention rate',
    'so101-01 · this station | 31 of 40 · 78% · 95% range 62 to 88% | 9 of 40 · 23% · 95% range 12 to 38%',
    'Only so101-01 has runs of this model and planner, so there is nothing to split or pool yet.',
  ]);

  // A second station runs the same model three times: two successes and a failure a person took over.
  const second = await addStationByApi(page, 'so101-02');
  const gate = (await page.context().cookies()).filter((c) => c.name !== 'as_station').map((c) => `${c.name}=${c.value}`).join('; ');
  for (const [outcome, segs] of [['s', [['b', 0, 300]]], ['s', [['b', 0, 300]]], ['f', [['b', 0, 200], ['e', 200, 100]]]] as [string, [string, number, number][]][]) {
    const made = await page.request.post('/api/runs', {
      headers: { cookie: `${gate}; as_station=${second}` },
      data: { id: randomUUID(), model: 'pi0.5 LoRA v2', planner: '', outcome, frames: 300, segs, clock: '10:00', date: '2026-11-10' },
    });
    expect(made.status()).toBe(201);
  }
  // The tab reads the stations again each time it opens.
  await tab(page, 'outcomes').click();
  await tab(page, 'stations').click();
  await expect(panel(page).locator('.xrow')).toHaveCount(2);
  expect(await lines(page)).toEqual([
    'Every saved run of pi0.5 LoRA v2 on each station of the company, all of its batches together. Example model runs are left out.',
    'All stations · autonomous success: 33 of 43 · 77% · 95% range 62 to 87%',
    'All stations · intervention rate: 10 of 43 · 23% · 95% range 13 to 38% · runs with a takeover',
    'By station',
    'Station | Autonomous success | Intervention rate',
    'so101-01 · this station | 31 of 40 · 78% · 95% range 62 to 88% | 9 of 40 · 23% · 95% range 12 to 38%',
    'so101-02 | 2 of 3 · 67% · 95% range 21 to 94% | 1 of 3 · 33% · 95% range 6 to 79%',
    'All stations | 33 of 43 · 77% · 95% range 62 to 87% | 10 of 43 · 23% · 95% range 13 to 38%',
    'Stations differ in arm, cameras and lighting. The range for all stations treats their runs as one setup, so it is too narrow if the stations differ.',
  ]);
  await expect(panel(page).locator('.xrow .ci .rng')).toHaveCount(2);

  // An example model run holds generated runs and is not counted across stations.
  await page.locator('[data-xp="1"]').click();
  await tab(page, 'stations').click();
  expect(await lines(page)).toEqual(['This is an example model run with generated runs. Examples are not counted across stations.']);

  // On the second station the same numbers read from its side.
  expect((await page.request.post('/api/stations/current', { data: { station: second } })).status()).toBe(200);
  await page.goto('about:blank');
  await open(page, '/#results');
  await expect(page.locator('.xpack .pk b')).toHaveText(['pi0.5 LoRA v2']);
  await tab(page, 'stations').click();
  await expect(panel(page).locator('.xrow')).toHaveCount(2);
  expect((await lines(page)).slice(5, 8)).toEqual([
    'so101-01 | 31 of 40 · 78% · 95% range 62 to 88% | 9 of 40 · 23% · 95% range 12 to 38%',
    'so101-02 · this station | 2 of 3 · 67% · 95% range 21 to 94% | 1 of 3 · 33% · 95% range 6 to 79%',
    'All stations | 33 of 43 · 77% · 95% range 62 to 87% | 10 of 43 · 23% · 95% range 13 to 38%',
  ]);

  // The exported report carries the same card.
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#xexport').click()]);
  const report = pdfText(new Uint8Array(readFileSync(await download.path()))).join(' ');
  expect(report).toContain('so101-02 · this station | 2 of 3 · 67% · 95% range 21 to 94% | 1 of 3 · 33% · 95% range 6 to 79%');
  expect(report).toContain('All stations | 33 of 43 · 77% · 95% range 62 to 87% | 10 of 43 · 23% · 95% range 13 to 38%');
});

test('when the stations cannot be read, the Stations tab says so in words', TAG, async ({ page }) => {
  await open(page, '/#results');
  await page.route('**/api/results/stations', (route) => route.abort('connectionfailed'));
  await tab(page, 'stations').click();
  await expect(panel(page).locator('[data-block="line"]')).toHaveText(['The runs of the stations could not be read. Open this tab again to try once more.']);
  await page.unroute('**/api/results/stations');
  await tab(page, 'outcomes').click();
  await tab(page, 'stations').click();
  await expect(panel(page).locator('table tbody tr')).toHaveCount(1);
});
