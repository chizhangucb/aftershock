import type { Page } from '@playwright/test';
import { advance, expect, open, saved, test } from './harness';
import { POLL, logger } from './logger';
import { TARGET } from './target';

// SPEC B14 (allowed-differences is not needed: a closed select looks the same): the app's Model list ends with the way into an A/B session.
const AB_OPTION = TARGET === 'app' ? ['A/B session…'] : [];

// Every selector here exists on the prototype too, so the same file run with E2E_TARGET=prototype checks the expectations against the source.
// The two Watch tests that need the logger are the app's alone.

test.use({ viewport: { width: 1280, height: 720 } });

const TICK = 100;
const TAKEOVER_END = 2500;
const ARRIVAL_SHOWN = 1800;
const REGENERATE = 1200;

const texts = (page: Page, selector: string) => page.locator(selector).allTextContents();
const barWidths = (page: Page) => page.locator('#lbar i').evaluateAll((els) => els.map((el) => `${el.className} ${(el as HTMLElement).style.width}`));
async function nav(page: Page, route: string) {
  await page.locator(`nav a[href="#${route}"]`).click();
  // The hashchange lands after the click resolves; timers armed by the route must exist before the clock moves.
  await expect(page.locator(`#v-${route}`)).toBeVisible();
}

async function expectIdle(page: Page, count: string) {
  await expect(page.locator('#lpill')).toHaveText('Ready');
  await expect(page.locator('#lpill')).toHaveClass('pill');
  await expect(page.locator('#lclock')).toHaveText('0:00');
  await expect(page.locator('#lbar i')).toHaveCount(0);
  await expect(page.locator('#lcount')).toHaveText(count);
  await expect(page.locator('#lrun')).toHaveText('Run');
  await expect(page.locator('#lrun')).toBeEnabled();
  await expect(page.locator('#model')).toBeEnabled();
  await expect(page.locator('#lsub')).toBeHidden();
  for (const id of ['#ltake', '#lok', '#lfail']) await expect(page.locator(id)).toBeHidden();
}

async function expectEnded(page: Page) {
  await expect(page.locator('#ltake')).toBeHidden();
  await expect(page.locator('#lok')).toBeVisible();
  await expect(page.locator('#lok')).toHaveText('Success');
  await expect(page.locator('#lfail')).toBeVisible();
  await expect(page.locator('#lfail')).toHaveText('Fail');
  await expect(page.locator('#lrun')).toBeDisabled();
}

test.describe('task chip and success demo', { tag: '@run' }, () => {
  test('the chip toggles the Success demo picture-in-picture', async ({ page }) => {
    await open(page, '/#run');
    const chip = page.locator('#rtask');
    await expect(page.locator('#ltaskname')).toHaveText('Pick up the tube by the cap and lift it');
    await expect(chip).toHaveAttribute('title', 'Show the success demo next to the live view');
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect(chip.locator('img')).toHaveAttribute('src', 'img/demo_t0.jpg');
    await expect(page.locator('#lref')).toBeHidden();

    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#lref')).toBeVisible();
    await expect(page.locator('#lref span')).toHaveText('Success demo');
    await expect(page.locator('#lrefv')).toHaveAttribute('src', 'img/demo_t0.mp4');

    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#lref')).toBeHidden();

    await chip.click();
    await page.getByRole('button', { name: 'Hide demo' }).click();
    await expect(page.locator('#lref')).toBeHidden();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
  });

  test('the chip is disabled for a task without a demo', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#rtask').click();
    await nav(page, 'station');
    await page.locator('#tasks [data-u="1"]').click();
    await nav(page, 'run');
    await expect(page.locator('#ltaskname')).toHaveText('Put the tube back in the rack');
    await expect(page.locator('#rtask')).toBeDisabled();
    await expect(page.locator('#rtask img')).toBeHidden();
    await expect(page.locator('#lref')).toBeHidden();
    await expect(page.locator('#rtask')).toHaveAttribute('aria-pressed', 'false');

    await nav(page, 'station');
    await page.locator('#tasks [data-u="0"]').click();
    await nav(page, 'run');
    await expect(page.locator('#rtask')).toBeEnabled();
    await expect(page.locator('#rtask img')).toBeVisible();
  });
});

test.describe('model and planner selects', { tag: '@run' }, () => {
  test('the selects list the models and the planners that are set up', async ({ page }) => {
    await open(page, '/#run');
    expect(await texts(page, '#model option')).toEqual(['pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100', ...AB_OPTION]);
    await expect(page.locator('#model')).toHaveValue('pi0.5 LoRA v2');
    await expect(page.getByLabel('Model', { exact: true })).toHaveId('model');
    await expect(page.getByLabel('Planner', { exact: true })).toHaveId('planner');
    expect(await texts(page, '#planner option')).toEqual(['No planner', 'Planner: Rules', 'Planner: Gemini Flash', 'Planner: Claude Haiku · needs key', 'Planner: GPT mini · needs key']);
    expect(await page.locator('#planner option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).disabled))).toEqual([false, false, false, true, true]);
    await expect(page.locator('#planner')).toHaveValue('');
    await expect(page.locator('#planner')).toHaveAttribute('title', 'Picks the next subtask during a run');
    await expect(page.locator('#lmodel')).toBeHidden();
  });

  test('a model trained without subtask prompts disables the planner and clears it', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#planner').selectOption('Rules');
    await expect(page.locator('#planner')).toHaveValue('Rules');

    await page.locator('#model').selectOption('smolvla_100');
    await expect(page.locator('#planner')).toBeDisabled();
    await expect(page.locator('#planner')).toHaveValue('');
    await expect(page.locator('#planner')).toHaveAttribute('title', "This model trained without subtask prompts, so a planner can't steer it");

    await page.locator('#model').selectOption('pi0.5 LoRA v2');
    await expect(page.locator('#planner')).toBeEnabled();
    await expect(page.locator('#planner')).toHaveValue('');
    await expect(page.locator('#planner')).toHaveAttribute('title', 'Picks the next subtask during a run');
  });

  test('a newly trained model is first in the Model select and its run opens its own pack', async ({ page }) => {
    await open(page, '/#train');
    await page.locator('#create').click();
    await nav(page, 'run');
    expect(await texts(page, '#model option')).toEqual(['pi0.5 LoRA v3', 'pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100', ...AB_OPTION]);
    await expect(page.locator('#model')).toHaveValue('pi0.5 LoRA v2');
    await page.locator('#model').selectOption('pi0.5 LoRA v3');
    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 41 · pi0.5 LoRA v3');
    await advance(page, 10 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expectIdle(page, '1/1 done');
  });
});

test.describe('live run in Drive', { tag: '@run' }, () => {
  test('Run starts the policy, the clock and the live bar', async ({ page }) => {
    await open(page, '/#run');
    await expectIdle(page, '31/40 done');

    await page.locator('#lrun').click();
    await expect(page.locator('#lrun')).toHaveText('Stop');
    await expect(page.locator('#lpill')).toHaveText('Policy');
    await expect(page.locator('#lpill')).toHaveClass('pill b');
    await expect(page.locator('#lcount')).toHaveText('Run 41 · pi0.5 LoRA v2');
    await expect(page.locator('#ltake')).toBeVisible();
    await expect(page.locator('#ltake')).toHaveText('Take over');
    await expect(page.locator('#model')).toBeDisabled();
    await expect(page.locator('#planner')).toBeDisabled();
    await expect(page.locator('#lok')).toBeHidden();
    await expect(page.locator('#lfail')).toBeHidden();
    await expect(page.locator('#lclock')).toHaveText('0:00');

    await advance(page, 40 * TICK);
    await expect(page.locator('#lclock')).toHaveText('0:04');
    expect(await barWidths(page)).toEqual(['b 13.3333%']);
    await expect(page.locator('#lsub')).toBeHidden();
  });

  test('a run ends by itself after 40 s and waits for Success or Fail', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 399 * TICK);
    await expect(page.locator('#ltake')).toBeVisible();
    await advance(page, TICK);
    await expectEnded(page);
    await expect(page.locator('#lclock')).toHaveText('0:40');
    await expect(page.locator('#lpill')).toHaveText('Policy');
    expect(await barWidths(page)).toEqual(['b 100%']);
    await advance(page, 50 * TICK);
    await expect(page.locator('#lclock')).toHaveText('0:40');
  });

  test('Take over and Hand back switch the driver and color the bar', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 30 * TICK);

    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Human');
    await expect(page.locator('#lpill')).toHaveClass('pill e');
    await expect(page.locator('#ltake')).toHaveText('Hand back');
    await advance(page, 15 * TICK);
    expect(await barWidths(page)).toEqual(['b 10%', 'e 5%']);

    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Policy');
    await expect(page.locator('#lpill')).toHaveClass('pill b');
    await expect(page.locator('#ltake')).toHaveText('Take over');
    await advance(page, 9 * TICK);
    expect(await barWidths(page)).toEqual(['b 10%', 'e 5%', 'b 3%']);
    await expect(page.locator('#ltake')).toBeVisible();

    // The takeover timer is not cancelled by handing back: the run still ends 2.5 s after the takeover.
    await advance(page, TICK);
    await expectEnded(page);
    await expect(page.locator('#lpill')).toHaveText('Policy');
    await expect(page.locator('#lclock')).toHaveText('0:05');
  });

  test('a takeover ends the run 2.5 s later with the Human pill still up', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 20 * TICK);
    await page.locator('#ltake').click();
    await advance(page, TAKEOVER_END - TICK);
    await expect(page.locator('#ltake')).toBeVisible();
    await expect(page.locator('#lok')).toBeHidden();
    await advance(page, TICK);
    await expectEnded(page);
    await expect(page.locator('#lpill')).toHaveText('Human');
    await expect(page.locator('#lpill')).toHaveClass('pill e');
    await expect(page.locator('#lrun')).toHaveText('Stop');
    await expect(page.locator('#lcount')).toHaveText('Run 41 · pi0.5 LoRA v2');
    expect(await barWidths(page)).toEqual(['b 6.66667%', 'e 8.33333%']);
  });

  test('Stop ends the run and Success or Fail saves it into the open pack of the same model', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 20 * TICK);
    await page.locator('#lrun').click();
    await expectEnded(page);
    await expect(page.locator('#lclock')).toHaveText('0:02');
    await page.locator('#lok').click();
    await expectIdle(page, '32/41 done');

    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 42 · pi0.5 LoRA v2');
    await advance(page, 20 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lfail').click();
    await expectIdle(page, '32/42 done');
  });

  test('a run with a planner is saved into a new pack for that pair, and a plain run goes back to the real session', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#planner').selectOption('Rules');
    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 41 · pi0.5 LoRA v2 + Rules');
    await advance(page, 10 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expectIdle(page, '1/1 done');
    await expect(page.locator('#planner')).toHaveValue('Rules');
    await expect(page.locator('#planner')).toBeEnabled();

    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 2 · pi0.5 LoRA v2 + Rules');
    await advance(page, 10 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lfail').click();
    await expectIdle(page, '1/2 done');

    await page.locator('#planner').selectOption('');
    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 3 · pi0.5 LoRA v2');
    await advance(page, 10 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expectIdle(page, '32/41 done');
  });

  test('a model that has no pack yet gets one on its first run', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#model').selectOption('smolvla_100_dagger');
    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 41 · smolvla_100_dagger');
    await expect(page.locator('#planner')).toBeDisabled();
    await advance(page, 10 * TICK);
    await page.locator('#lrun').click();
    await page.locator('#lfail').click();
    await expectIdle(page, '0/1 done');
    await expect(page.locator('#model')).toHaveValue('smolvla_100_dagger');
    // As in the prototype, the pack made for that first run has unknown prompts ("?"), which no longer blocks a planner.
    await expect(page.locator('#planner')).toBeEnabled();
    await expect(page.locator('#planner')).toHaveAttribute('title', 'Picks the next subtask during a run');
  });

  test('leaving the screen stops the run', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 20 * TICK);
    await nav(page, 'review');
    await expect(page.locator('#v-run')).toBeHidden();
    await nav(page, 'run');
    await expectIdle(page, '31/40 done');
    await advance(page, 50 * TICK);
    await expect(page.locator('#lclock')).toHaveText('0:00');
  });
});

test.describe('subtask pill', { tag: '@run' }, () => {
  test('shows the planner subtask from the first tick and walks the subtasks', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#planner').selectOption('Rules');
    await page.locator('#lrun').click();
    await expect(page.locator('#lsub')).toBeHidden();

    await advance(page, TICK);
    await expect(page.locator('#lsub')).toBeVisible();
    await expect(page.locator('#lsub')).toHaveText('reachRules');
    await expect(page.locator('#lsub small')).toHaveText('Rules');
    await expect(page.locator('#lsub i')).toHaveClass('sw t0');

    await advance(page, 86 * TICK);
    await expect(page.locator('#lsub')).toHaveText('graspRules');
    await expect(page.locator('#lsub i')).toHaveClass('sw t1');
    await advance(page, 87 * TICK);
    await expect(page.locator('#lsub')).toHaveText('liftRules');
    await expect(page.locator('#lsub i')).toHaveClass('sw t2');
    await advance(page, 87 * TICK);
    await expect(page.locator('#lsub')).toHaveText('holdRules');
    await expect(page.locator('#lsub i')).toHaveClass('sw t3');

    await page.locator('#lrun').click();
    await expectEnded(page);
    await expect(page.locator('#lsub')).toBeVisible();
    await expect(page.locator('#lsub')).toHaveText('holdRules');
    await page.locator('#lok').click();
    await expect(page.locator('#lsub')).toBeHidden();
  });

  test('names an LLM planner', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#planner').selectOption('Gemini Flash');
    await page.locator('#lrun').click();
    await expect(page.locator('#lcount')).toHaveText('Run 41 · pi0.5 LoRA v2 + Gemini Flash');
    await advance(page, TICK);
    await expect(page.locator('#lsub')).toHaveText('reachGemini Flash');
    await expect(page.locator('#lsub small')).toHaveText('Gemini Flash');
  });

  test('stays hidden without a planner', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#lrun').click();
    await advance(page, 100 * TICK);
    await expect(page.locator('#lsub')).toBeHidden();
    await page.locator('#lrun').click();
    await expect(page.locator('#lsub')).toBeHidden();
  });
});

test.describe('Watch mode', { tag: '@run' }, () => {
  test('hides the controls that move the arm and names the software that runs it', async ({ page }) => {
    await open(page, '/?log#run');
    for (const id of ['#model', '#planner', '#lrun', '#plan', '#ltake', '#lok', '#lfail', '#cstepgrp']) await expect(page.locator(id)).toBeHidden();
    await expect(page.locator('#lmodel')).toBeVisible();
    await expect(page.locator('#lmodel')).toHaveText('pi0.5 LoRA v2 + Rules · from your software');
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
    await expect(page.locator('#lpill')).toHaveClass('pill');
    await expect(page.locator('#lcount')).toHaveText('40 runs logged');
    await expect(page.locator('#lclock')).toHaveText('0:00');
    await expect(page.locator('#critsum')).toHaveText('Success criteria');
  });

  test('nothing is simulated or saved while no run arrives', async ({ page, appServer }) => {
    test.skip(TARGET === 'prototype', 'allowed difference of SPEC B1: the prototype plays a simulated stream; the app shows only what the logger sends');
    const stored = async () => (await appServer!.query<{ n: number }>('select count(*)::int as n from run'))[0].n;
    const before = await stored();
    await open(page, '/?log#run');
    await advance(page, 60_000);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
    await expect(page.locator('#lpill')).toHaveClass('pill');
    await expect(page.locator('#lcount')).toHaveText('40 runs logged');
    await expect(page.locator('#lclock')).toHaveText('0:00');
    await expect(page.locator('#lbar i')).toHaveCount(0);
    await expect(page.locator('#lsub')).toBeHidden();

    await nav(page, 'review');
    await expect(page.locator('[data-f="all"]')).toHaveText('All 40');
    await advance(page, 60_000);
    await nav(page, 'run');
    await advance(page, 60_000);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
    await expect(page.locator('#lcount')).toHaveText('40 runs logged');
    await saved(page);
    expect(await stored()).toBe(before);
  });

  test('a run the logger sends is shown as logged and counted, then Run waits for the next', async ({ page, baseURL, appServer }) => {
    test.skip(TARGET === 'prototype', 'allowed difference of SPEC B1: the prototype has no logger to receive a run from');
    const stored = async () => (await appServer!.query<{ n: number }>('select count(*)::int as n from run'))[0].n;
    const before = await stored();
    await open(page, '/?log#run');
    const log = await logger(page, baseURL!);

    expect((await log.episode()).status).toBe(200);
    await advance(page, POLL);
    await expect(page.locator('#lpill')).toHaveText('Logged · success');
    await expect(page.locator('#lpill')).toHaveClass('pill');
    await expect(page.locator('#lcount')).toHaveText('41 runs logged');
    await expect(page.locator('#lclock')).toHaveText('0:00');
    await expect(page.locator('#lbar i')).toHaveCount(0);
    for (const id of ['#ltake', '#lok', '#lfail']) await expect(page.locator(id)).toBeHidden();
    await advance(page, ARRIVAL_SHOWN - TICK);
    await expect(page.locator('#lpill')).toHaveText('Logged · success');
    await advance(page, TICK);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');

    expect((await log.episode({ outcome: 'failure', drivers: [['policy', 0, 400], ['human', 400, 284]] })).status).toBe(200);
    await advance(page, POLL);
    await expect(page.locator('#lpill')).toHaveText('Logged · failed, rescued');
    await expect(page.locator('#lcount')).toHaveText('42 runs logged');
    await advance(page, ARRIVAL_SHOWN);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');

    await advance(page, 60_000);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
    await expect(page.locator('#lcount')).toHaveText('42 runs logged');
    await saved(page);
    expect(await stored(), 'the two runs the logger sent and none from the page').toBe(before + 2);
  });
});

test.describe('criteria', { tag: '@run' }, () => {
  const rows = (page: Page, group: string) => page.locator(`#${group} li`).evaluateAll((lis) => lis.map((li) => [li.querySelector('b')!.textContent, li.querySelector('span')!.textContent]));

  test('Intervene criteria lists the seed rows in two groups', async ({ page }) => {
    await open(page, '/#run');
    await expect(page.locator('#critsum')).toHaveText('Intervene criteria');
    await expect(page.locator('#cstep')).toBeHidden();
    await page.locator('#critsum').click();
    expect(await texts(page, '.crit:not(#plan) .cgrp h4')).toEqual(['Step in when', 'Success when']);
    expect(await rows(page, 'cstep')).toEqual([
      ['Stuck', 'The arm stops making progress, for example hovering over the tube without closing, for 10 s.'],
      ['Too long', 'The pick is still not done after about 30 s.'],
    ]);
    expect(await rows(page, 'cok')).toEqual([
      ['Grip', 'The gripper closes on the tube body, about a third of the way down from the cap.'],
      ['Lift', 'The tube comes up off the table, about 3.5 cm.'],
      ['Hold', 'It stays up for 2 s without slipping.'],
    ]);
    expect(await texts(page, '.crit:not(#plan) .add')).toEqual(['+ Add', '+ Add']);
    await page.locator('#critsum').click();
    await expect(page.locator('#cstep')).toBeHidden();
  });

  test('rows are edited in place and + Add appends a row with its sentence selected', async ({ page }) => {
    await open(page, '/#run');
    await page.locator('#critsum').click();

    const name = page.locator('#cstep li').first().locator('b');
    await name.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' fast');
    await expect(name).toHaveText('Stuck fast');

    const sentence = page.locator('#cstep li').nth(1).locator('span');
    await sentence.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('The pick takes over a minute.');
    await expect(sentence).toHaveText('The pick takes over a minute.');

    await page.locator('[data-add="cstep"]').click();
    expect(await rows(page, 'cstep')).toEqual([
      ['Stuck fast', 'The arm stops making progress, for example hovering over the tube without closing, for 10 s.'],
      ['Too long', 'The pick takes over a minute.'],
      ['New', 'Describe it in plain words'],
    ]);
    const added = page.locator('#cstep li').last().locator('span');
    await expect(added).toBeFocused();
    expect(await page.evaluate(() => getSelection()!.toString())).toBe('Describe it in plain words');
    await page.keyboard.type('The tube tips over.');
    await expect(added).toHaveText('The tube tips over.');

    await page.locator('[data-add="cok"]').click();
    await expect(page.locator('#cok li')).toHaveCount(4);
    await expect(page.locator('#cok li').last().locator('span')).toBeFocused();
    expect(await rows(page, 'cstep')).toEqual([
      ['Stuck fast', 'The arm stops making progress, for example hovering over the tube without closing, for 10 s.'],
      ['Too long', 'The pick takes over a minute.'],
      ['New', 'The tube tips over.'],
    ]);

    await nav(page, 'review');
    await nav(page, 'run');
    await expect(page.locator('#cstep li').last().locator('span')).toHaveText('The tube tips over.');
  });

  test('Watch shows Success criteria without the Step in when group', async ({ page }) => {
    await open(page, '/?log#run');
    await page.locator('#critsum').click();
    await expect(page.locator('#cstepgrp')).toBeHidden();
    await expect(page.locator('#cok')).toBeVisible();
    expect((await rows(page, 'cok')).map((r) => r[0])).toEqual(['Grip', 'Lift', 'Hold']);
    await page.locator('[data-add="cok"]').click();
    expect((await rows(page, 'cok')).at(-1)).toEqual(['New', 'Describe it in plain words']);
    await expect(page.locator('#cok li').last().locator('span')).toBeFocused();
  });
});

test.describe('planner panel', { tag: '@run' }, () => {
  // The prototype's counts are fixed numbers. The app's are the real agreement between the rules and the labelled runs (SPEC B7,
  // allowed-differences.ts): in the seed nobody has moved a boundary, so the rules agree with all 40.
  const AGREE = TARGET === 'app' ? ['40/40 runs', '40/40 runs', '40/40 runs', '40/40 runs'] : ['38/40 runs', '37/40 runs', '39/40 runs', '40/40 runs'];
  const AGENT_LINES = [
    'reachends when the gripper is open and within 2 cm of the cap',
    'graspends when the gripper holds at 22 to 28% for 0.3 s',
    'liftends when the wrist is 5 cm above where it grasped',
    'holdends when 2 s pass with the gripper still at 22 to 28%',
  ].map((line, i) => line + AGREE[i]);
  const openPanel = async (page: Page) => {
    await open(page, '/#run');
    await page.locator('#plan > summary').click();
  };

  test('describes the planner and lists the LLMs with their state', async ({ page }) => {
    await open(page, '/#run');
    await expect(page.locator('#plan > summary')).toHaveText('Planner');
    await expect(page.locator('#pllm')).toBeHidden();
    await page.locator('#plan > summary').click();
    await expect(page.locator('#plan .pdesc')).toHaveText(
      'A planner sits on top of the VLA model. During a run it picks the next subtask and tells the VLA what to do now, for example "grasp" after "reach", while the VLA moves the arm. It works with VLA models trained on subtask prompts.',
    );
    expect(await texts(page, '#plan .cgrp h4')).toEqual(['LLM', 'Rules']);
    expect(await texts(page, '#plan .psub')).toEqual([
      'Looks at the cameras about once a second and picks the subtask from the subtask descriptions in Station.',
      'A script that checks the gripper and joints every frame. Fast, free, no model calls.',
    ]);
    expect(await texts(page, '#pllm li b')).toEqual(['Gemini Flash', 'Claude Haiku', 'GPT mini']);
    await expect(page.locator('#pllm li').first().locator('.pst')).toHaveText('Connected~$1/h est.');
    await expect(page.locator('#pllm li').first().locator('.pst small')).toHaveText('~$1/h est.');
    expect(await texts(page, '#pllm li .pbtn')).toEqual(['Add API key', 'Add API key']);
  });

  test('Add API key swaps to a password field and Save connects the LLM', async ({ page }) => {
    await openPanel(page);
    const haiku = page.locator('#pllm li').nth(1);
    const mini = page.locator('#pllm li').nth(2);

    await haiku.getByRole('button', { name: 'Add API key' }).click();
    const field = page.locator('#pkin');
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toHaveAttribute('placeholder', 'Paste Claude Haiku API key');
    await expect(field).toHaveAttribute('autocomplete', 'off');
    await expect(haiku.getByRole('button', { name: 'Save' })).toBeVisible();

    await haiku.getByRole('button', { name: 'Save' }).click();
    await expect(field).toBeVisible();
    await field.fill('   ');
    await haiku.getByRole('button', { name: 'Save' }).click();
    await expect(field).toBeVisible();

    await field.fill('not-a-real-key');
    await haiku.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#pkin')).toHaveCount(0);
    await expect(haiku.locator('.pst')).toHaveText('Connected~$3/h est.');
    expect(await texts(page, '#planner option')).toEqual(['No planner', 'Planner: Rules', 'Planner: Gemini Flash', 'Planner: Claude Haiku', 'Planner: GPT mini · needs key']);
    await page.locator('#planner').selectOption('Claude Haiku');
    await expect(page.locator('#planner')).toHaveValue('Claude Haiku');

    await mini.getByRole('button', { name: 'Add API key' }).click();
    await expect(page.locator('#pkin')).toHaveAttribute('placeholder', 'Paste GPT mini API key');
    await expect(page.locator('#pkin')).toHaveValue('');
    await page.locator('#pkin').press('Enter');
    await expect(page.locator('#pkin')).toBeVisible();
    await page.locator('#pkin').fill('not-a-real-key');
    await page.locator('#pkin').press('Enter');
    await expect(mini.locator('.pst')).toHaveText('Connected~$1/h est.');
    await expect(page.locator('#pllm .pbtn')).toHaveCount(0);
    await expect(page.locator('#planner')).toHaveValue('Claude Haiku');
  });

  test('asking for another key moves the field to that LLM', async ({ page }) => {
    await openPanel(page);
    await page.locator('[data-pk="1"]').click();
    await page.locator('#pkin').fill('not-a-real-key');
    await page.locator('[data-pk="2"]').click();
    await expect(page.locator('#pkin')).toHaveCount(1);
    await expect(page.locator('#pkin')).toHaveAttribute('placeholder', 'Paste GPT mini API key');
    await expect(page.locator('#pkin')).toHaveValue('');
    await expect(page.locator('#pkin')).toBeFocused();
    await expect(page.locator('#pllm li').nth(1).locator('.pbtn')).toHaveText('Add API key');
  });

  test('Rules lists one line per subtask with how many labeled runs agree', async ({ page }) => {
    await openPanel(page);
    expect(await texts(page, '#prules .prl li')).toEqual(AGENT_LINES);
    expect(await texts(page, '#prules .prl li small')).toEqual(AGREE);
    expect(await page.locator('#prules .prl li small').evaluateAll((els) => els.map((el) => el.getAttribute('title')))).toEqual(
      Array(4).fill('Labeled runs where this rule switches within 0.3 s of the label'),
    );
    expect(await page.locator('#prules .prl li i').evaluateAll((els) => els.map((el) => el.className))).toEqual(['sw t0', 'sw t1', 'sw t2', 'sw t3']);
    await expect(page.locator('#prules .prow .muted')).toHaveText('Written by the agent from your subtasks and 40 labeled runs');
    expect(await texts(page, '#prules .pbtn')).toEqual(['Regenerate', 'Import script']);
  });

  test('Regenerate writes the rules again for 1.2 s', async ({ page }) => {
    await openPanel(page);
    await page.getByRole('button', { name: 'Regenerate' }).click();
    await expect(page.locator('#prules')).toHaveText('Writing rules from 40 labeled runs…');
    await expect(page.locator('#prules .prl')).toHaveCount(0);
    await expect(page.locator('#prules .pbtn')).toHaveCount(0);
    await advance(page, REGENERATE - TICK);
    await expect(page.locator('#prules')).toHaveText('Writing rules from 40 labeled runs…');
    await advance(page, TICK);
    expect(await texts(page, '#prules .prl li')).toEqual(AGENT_LINES);
    expect(await texts(page, '#prules .pbtn')).toEqual(['Regenerate', 'Import script']);
  });

  test('Import script swaps to the imported file with Replace and Generate instead', async ({ page }) => {
    await openPanel(page);
    await page.getByRole('button', { name: 'Import script' }).click();
    await expect(page.locator('#prules .prl')).toHaveCount(0);
    await expect(page.locator('#prules .mono')).toHaveText('planner_rules.py');
    await expect(page.locator('#prules .muted')).toHaveText('imported · next_subtask(state, subtask)');
    expect(await texts(page, '#prules .pbtn')).toEqual(['Replace', 'Generate instead']);
    expect(await texts(page, '#planner option')).toContain('Planner: Rules');

    await page.getByRole('button', { name: 'Replace' }).click();
    await expect(page.locator('#prules .mono')).toHaveText('planner_rules.py');
    expect(await texts(page, '#prules .pbtn')).toEqual(['Replace', 'Generate instead']);

    await page.getByRole('button', { name: 'Generate instead' }).click();
    await expect(page.locator('#prules')).toHaveText('Writing rules from 40 labeled runs…');
    await advance(page, REGENERATE);
    expect(await texts(page, '#prules .prl li')).toEqual(AGENT_LINES);
    await expect(page.locator('#prules .prow .muted')).toHaveText('Written by the agent from your subtasks and 40 labeled runs');
  });
});
