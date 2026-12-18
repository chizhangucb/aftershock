import type { Page } from '@playwright/test';
import { abSchedule } from '@aftershock/stats';
import type { ApiAbSession } from '../../lib/contract';
import { advance, expect, open, saved, test } from './harness';
import { keyHolder, startDriveRunner } from './runner';
import { TARGET } from './target';

// SPEC B14: an A/B session on Run and its paired result on Results. The server is the real one. The first tests run the
// built-in demo of the Run screen; the last one drives the real `aftershock-runner drive --replay`.
test.use({ viewport: { width: 1280, height: 800 } });
test.skip(TARGET !== 'app', 'the prototype has no A/B mode');

const TAG = { tag: '@run' };
const A = 'smolvla_100_dagger';
const B = 'smolvla_100';
const sessions = async (page: Page) => ((await (await page.request.get('/api/ab/sessions')).json()) as { sessions: ApiAbSession[] }).sessions;

async function setUp(page: Page, pairs: string, seed: string) {
  await page.locator('#model').selectOption('__ab');
  await expect(page.locator('#abdialog')).toBeVisible();
  await page.locator('#abamodel').selectOption(A);
  await page.locator('#abbmodel').selectOption(B);
  await page.locator('#abpairs').fill(pairs);
  await page.locator('#abseed').fill(seed);
  await page.locator('#abeval').fill('Chi');
  await page.locator('#ablight').fill('window blind down');
}

/** One run of the built-in demo: a second of the policy, then Stop and the mark. */
async function demoRun(page: Page, mark: '#lok' | '#lfail') {
  await page.locator('#lrun').click();
  await advance(page, 1000);
  await page.locator('#lrun').click();
  await page.locator(mark).click();
  await saved(page);
}

test('the dialog refuses two equal sides and a missing evaluator, and a session ended early keeps the pair it has', TAG, async ({ page }) => {
  await open(page, '/#run');
  await expect(page.locator('#model option').last()).toHaveText('A/B session…');
  await page.locator('#model').selectOption('__ab');
  await expect(page.locator('#abstart')).toBeDisabled();
  await page.locator('#abeval').fill('Chi');
  await expect(page.locator('#abstart')).toBeEnabled();
  await page.locator('#abbmodel').selectOption(await page.locator('#abamodel').inputValue());
  await expect(page.locator('#absame')).toHaveText('A and B are the same model and planner, so there is nothing to compare.');
  await expect(page.locator('#abstart')).toBeDisabled();
  await page.locator('#abpairs').fill('0');
  await page.locator('#abbmodel').selectOption(B);
  await expect(page.locator('#abstart')).toBeDisabled();

  await setUp(page, '2', '11');
  await page.locator('#abstart').click();
  await expect(page.locator('#abdialog')).toBeHidden();
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 1 of 2 · run 1 of 2');
  await demoRun(page, '#lok');
  await demoRun(page, '#lok');
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 2 of 2 · run 1 of 2');
  await page.locator('#abend').click();
  await expect(page.locator('#abdone')).toContainText('A/B session finished: 2 pairs.');
  await expect(page.locator('#model')).toBeVisible();
  const [ended] = await sessions(page);
  expect([ended.ended, ended.slots.filter((x) => x.runId).length]).toEqual([true, 2]);
});

test('an A/B session follows the seeded order on Run, names no model until a pair is marked, and Results shows the pairs and the paired result', TAG, async ({ page }) => {
  await open(page, '/#run');
  await expect.poll(() => page.locator('#lvid').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
  await setUp(page, '2', '7');
  await page.locator('#abstart').click();
  await expect(page.locator('#abline')).toBeVisible();

  const drawn = abSchedule({ seed: 7, pairs: 2 });
  const order = drawn.ok ? drawn.value.order : [];
  const [made] = await sessions(page);
  expect(made.order).toEqual(order);
  expect(made).toMatchObject({ evaluator: 'Chi', lightingNote: 'window blind down', seed: 7, pairs: 2, day: '2026-11-10', ended: false });
  const name = (pair: number, position: number) => (order[pair][position] === 'A' ? A : B);

  // Blind: the selects are gone and nothing in the toolbar or the count line names a model.
  await expect(page.locator('#model')).toBeHidden();
  await expect(page.locator('#planner')).toBeHidden();
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 1 of 2 · run 1 of 2');
  await expect(page.locator('#absum')).toHaveText(`Chi · window blind down · criteria version ${made.criteriaVersion} · seed 7`);
  await page.locator('#lrun').click();
  await advance(page, 1000);
  await expect(page.locator('#lcount')).toHaveText('A/B · pair 1 of 2 · run 1 of 2');
  await expect(page.locator('#v-run .tool, #v-run .row')).not.toContainText(['smolvla', 'smolvla']);
  await page.locator('#lrun').click();
  await page.locator('#lok').click();
  await saved(page);

  // Before the second run of the pair, the photo of the first run's start lies over the camera, and still no name shows.
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 1 of 2 · run 2 of 2');
  await expect(page.locator('#abphoto')).toBeVisible();
  await expect(page.locator('#abphotonote')).toHaveText('Reset the scene to match this photo of the first run');
  expect(await page.locator('#abphoto').evaluate((img: HTMLImageElement) => img.decode().then(() => [img.naturalWidth, img.naturalHeight]))).toEqual([640, 360]);
  await expect(page.locator('#absum')).not.toContainText('Pair 1');
  await demoRun(page, '#lfail');

  // Both runs of pair 1 are marked: now the screen says which was which.
  await expect(page.locator('#absum')).toContainText(`Pair 1: first ${name(0, 0)}, Success · second ${name(0, 1)}, Fail`);
  await expect(page.locator('#abphoto')).toHaveCount(0);
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 2 of 2 · run 1 of 2');
  await demoRun(page, '#lok');
  await demoRun(page, '#lok');
  await expect(page.locator('#abdone')).toContainText('A/B session finished: 2 pairs.');
  await expect(page.locator('#absum')).toContainText(`Pair 2: first ${name(1, 0)}, Success · second ${name(1, 1)}, Success`);

  // The pairing is recorded on the runs: each slot holds the run of the model it was drawn for.
  const [done] = await sessions(page);
  expect(done.ended).toBe(true);
  expect(done.slots.map((x) => [x.pair, x.position, x.arm, x.outcome])).toEqual([
    [0, 0, order[0][0], 'autonomous_success'], [0, 1, order[0][1], 'failed'], [1, 0, order[1][0], 'autonomous_success'], [1, 1, order[1][1], 'autonomous_success'],
  ]);
  expect(done.slots.map((x) => x.hasPhoto)).toEqual([true, true, true, true]);
  expect(new Set(done.slots.map((x) => x.runId)).size).toBe(4);

  await page.locator('#abdone a').click();
  await page.locator('.xpack', { hasText: B }).first().locator('.xhead').click();
  await page.locator('#xtab-ab').click();
  const text = (await page.locator('#xpanel [data-block]').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
  const firstOk = order[0][0];
  expect(text.slice(1, 4)).toEqual([
    `A: ${A} · B: ${B}`,
    `Nov 10, 2026 · evaluator Chi · lighting: window blind down · criteria version ${made.criteriaVersion} · seed 7 · ended`,
    `Run order: ${order.map((o) => (o === 'AB' ? 'A then B' : 'B then A')).join(', ')}.`,
  ]);
  await expect(page.locator('#xpanel tbody tr')).toHaveCount(2);
  await expect(page.locator('#xpanel tbody tr').first().locator('td')).toHaveText(['1', order[0] === 'AB' ? 'A then B' : 'B then A', firstOk === 'A' ? 'Autonomous success (#0)' : 'Failed (#0)', firstOk === 'B' ? 'Autonomous success (#0)' : 'Failed (#0)']);
  expect(text).toContain(`2 pairs: both succeeded 1, only A ${firstOk === 'A' ? 1 : 0}, only B ${firstOk === 'B' ? 1 : 0}, neither 0.`);
  expect(text).toContain('Exact McNemar test on the 1 pair where one model succeeded and the other did not: p = 1.00.');
  expect(text).toContain('Not enough pairs to tell: the difference is not clear yet.');
});

test('the A/B controls are reached with Tab and are at least 24 px', TAG, async ({ page }) => {
  await open(page, '/#run');
  await setUp(page, '1', '5');
  for (const target of await page.locator('#abdialog select, #abdialog input, #abdialog button').all()) {
    const box = (await target.boundingBox())!;
    expect(Math.min(box.width, box.height), await target.evaluate((el) => el.id || 'close')).toBeGreaterThanOrEqual(24);
  }
  await page.locator('#abdialog').getByRole('button', { name: 'Close' }).focus();
  const reached: string[] = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Tab');
    reached.push(await page.evaluate(() => document.activeElement!.id));
  }
  // The two planner lists are off: neither model trained with subtask prompts.
  expect(reached).toEqual(['abamodel', 'abbmodel', 'abpairs', 'abseed', 'abeval', 'ablight', 'abstart']);
  await page.keyboard.press('Enter');
  await expect(page.locator('#abline b')).toHaveText('A/B · pair 1 of 1 · run 1 of 2');
  expect((await page.locator('#abend').boundingBox())!.height).toBeGreaterThanOrEqual(24);
});

// The runner is polled on real timers.
test.describe('with a runner', () => {
  test.use({ frozen: false });

  test('with a replay runner the session files the runner\'s runs into their pair, keeps a photo from its camera and labels the result REPLAY', TAG, async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    const holder = await keyHolder(page, baseURL!);
    const runner = await startDriveRunner(baseURL!, holder.key);
    try {
      await open(page, '/#run');
      await page.locator('#rconn').click();
      await page.locator('#raddr').fill(runner.address);
      await page.locator('#rtoken').fill(runner.token);
      await page.locator('#rconnect').click();
      await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
      await expect(page.locator('#rconn')).toHaveText('REPLAY runner connected');
      await setUp(page, '1', '3');
      await page.locator('#abstart').click();
      for (const [position, mark] of [[1, '#lok'], [2, '#lfail']] as const) {
        await expect(page.locator('#abline b')).toHaveText(`A/B · pair 1 of 1 · run ${position} of 2`);
        await page.locator('#lrun').click();
        // A run the runner refuses says why on the picture; the reason is what a failure here should show.
        // The runner loads the recording when Run is pressed, which takes a while on a busy machine.
        await expect.poll(async () => ((await page.locator('#lerror').count()) ? page.locator('#lerror').textContent() : page.locator('#lpill').textContent()), { timeout: 30_000 }).toBe('Policy');
        await expect(page.locator('#lcount')).toHaveText(`A/B · pair 1 of 1 · run ${position} of 2 · REPLAY`);
        // The photo is the camera's picture once the run has frames; a second of the recording is plenty.
        await expect(page.locator('#lclock')).not.toHaveText('0:00', { timeout: 15_000 });
        await page.locator('#lrun').click();
        await page.locator(mark).click();
        if (position === 1) await expect(page.locator('#abphoto')).toBeVisible({ timeout: 60_000 });
      }
      await expect(page.locator('#abdone')).toBeVisible({ timeout: 60_000 });
      const [done] = await sessions(page);
      expect(done.slots.map((x) => [x.outcome, x.replay, x.hasPhoto])).toEqual([['autonomous_success', true, true], ['failed', true, true]]);
      await page.locator('#abdone a').click();
      await page.locator('.xpack', { hasText: B }).first().locator('.xhead').click();
      await page.locator('#xtab-ab').click();
      await expect(page.locator('#xpanel')).toContainText("REPLAY: this comparison is built on recordings played back by a runner, not on rollouts. These outcomes were marked by a person and are not the models' performance.");
    } finally {
      await runner.stop();
    }
  });
});
