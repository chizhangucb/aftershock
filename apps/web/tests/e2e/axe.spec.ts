import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { addStationByApi, reportArm, stationIds } from './arms';
import { realFiles, sendEpisode } from './episodes';
import { SCHEMES, expect, open, saved, test } from './harness';
import { keyHolder, startDriveRunner } from './runner';
import { STATES, type Screen } from './states';

// One state per screen, the plainest one.
const PAGES: Record<Screen, string> = {
  station: 'station drive',
  run: 'run idle',
  review: 'review list with run selected',
  train: 'train',
  results: 'results',
  account: 'account',
  gate: 'gate',
};

// T7 (SPEC B9, B10): no rule is exempt on any screen. The contrast findings the prototype palette left, the label of a filled
// button in dark, are fixed with the entries of allowed-differences.ts, so a serious or critical finding of any rule fails.
const PALETTE_RULES: string[] = [];


/** Review in the states that show text the plain one does not: the segment editor with the drawer, a filter, the open pack menu, the shortcut sheet. */
const REVIEW_STATES: Record<string, (page: Page, baseURL: string) => Promise<void>> = {
  'editor and drawer': async (page) => {
    await open(page, '/?edit#review');
    await page.locator('#info').click();
    await expect(page.locator('#drawer')).toBeVisible();
  },
  // T7 (SPEC B6): failure events, as sliders with the box that lists them in the editor, and as pictures outside it.
  'failure events in the editor': async (page) => {
    await open(page, '/?edit#review');
    for (const kind of ['drop', 'wrong_grasp', 'collision']) {
      await page.locator('#play').focus();
      await page.keyboard.press('Shift+ArrowRight');
      await page.locator(`[data-add-event="${kind}"]`).click();
    }
    await expect(page.locator('#lanes .emark[role="slider"]')).toHaveCount(3);
    await saved(page);
  },
  'failure events outside the editor': async (page) => {
    await open(page, '/?edit#review');
    await page.locator('[data-add-event="drop"]').click();
    await page.locator('#edit').click();
    await expect(page.locator('#lanes .emark[role="img"]')).toHaveCount(1);
    await saved(page);
  },
  'pack menu': async (page) => {
    await open(page, '/#review');
    await page.locator('#rlist .pack').click();
    await expect(page.locator('#rlist .pmenu').first()).toBeVisible();
  },
  // T4 labeling (SPEC B7, B15, B16): every state that shows a control or text the ones above do not.
  'a proposed run from the logger, in the editor with the drawer': async (page, baseURL) => {
    await open(page, '/#review');
    await sendEpisode(page, baseURL, realFiles());
    await open(page, '/?edit#review');
    await page.locator('#info').click();
    await expect(page.locator('#rconfirm')).toBeVisible();
    await expect(page.locator('#rsplit')).toBeVisible();
    await expect(page.locator('#editp .ptag').first()).toBeVisible();
  },
  'runs picked for a bulk action, after one': async (page) => {
    await open(page, '/#review');
    await page.locator('#rlist .run[data-e="3"]').click({ modifiers: ['ControlOrMeta'] });
    await page.locator('#rlist .run[data-e="6"]').click({ modifiers: ['Shift'] });
    await page.locator('#rbulk [data-bulk="q3"]').click();
    await expect(page.locator('#rbulkdone')).toBeVisible();
    await expect(page.locator('#rtags')).toHaveCount(0);
  },
  'a run completed with help, rated and excluded': async (page) => {
    await open(page, '/#review');
    await page.keyboard.press('s');
    await page.keyboard.press('4');
    await page.locator('#info').click();
    await page.locator('#rexcl').click();
    await expect(page.locator('#rtags .tag')).toHaveCount(3);
    await expect(page.locator('#roverrides li')).toHaveCount(1);
  },
  'a filter with no runs': async (page) => {
    await open(page, '/#review');
    await page.locator('#rlist [data-f="rescued"]').click();
    await expect(page.locator('#rempty')).toBeVisible();
  },
  'the flagged list': async (page, baseURL) => {
    await open(page, '/#review');
    await sendEpisode(page, baseURL, realFiles(), 3000);
    await page.goto('about:blank');
    await open(page, '/#review');
    await page.locator('#rlist [data-f="flagged"]').click();
    await expect(page.locator('#rlist .rflag')).toHaveCount(1);
  },
  'shortcut sheet': async (page) => {
    await open(page, '/#review');
    await page.keyboard.press('?');
    await expect(page.locator('#sheet')).toBeVisible();
  },
};

// The runner loads the recording when Run is pressed; on a busy machine that takes longer than the default five seconds.
const RUN_STARTS = { timeout: 30_000 };
const SMOLVLA = '3';
/** Train with runs that have files picked, on SmolVLA with a full fine-tune: a job a runner can take. */
async function trainable(page: Page, baseURL: string) {
  const holder = await keyHolder(page, baseURL);
  await holder.episode({ frames: 120, drivers: [['human', 0, 120]] });
  await open(page, '/#train');
  await page.locator('[data-open="rec"]').click();
  await page.locator('.dpack', { hasText: 'queue test model' }).locator('input').check();
  await page.locator('#tbase').selectOption(SMOLVLA);
  await page.locator('[data-m="full"]').click();
  await saved(page);
  return holder;
}
async function train(page: Page, name: string) {
  await page.locator('#tbase').selectOption({ label: 'SmolVLA · base' });
  await page.locator('#tname').fill(name);
  await page.locator('#create').click();
  await saved(page);
  await expect(page.locator(`#made .jcard[data-model="${name}"] .jbody[data-job]`)).toBeVisible();
}

/**
 * T5 (SPEC B4, B5, B8): Train and Run in the states that show what the plain ones do not. Each returns when the page is in
 * the state, and may hand back what to do when the check is over.
 * Everything T5 added is held to Review's rule: nothing is exempt. What these screens kept from the prototype still has its
 * palette, so a contrast finding on an element outside the added ones is recorded as on the plain states, not failed.
 */
const T5_ADDED = '#made, #topts, #tcloud, #tcloudnote, [data-unsupported], .dthumb, #rdialog, #rconn, #lreplay, #lsync, #lnotes, #lmjpeg, #lpause, #labort, #lopen';
const T5_STATES: Record<string, { screen: 'train' | 'run'; drive: (page: Page, baseURL: string) => Promise<void | (() => Promise<void>)> }> = {
  'a job that cannot start, with the estimate and the options open': {
    screen: 'train',
    drive: async (page) => {
      await open(page, '/#train');
      await page.locator('#create').click();
      await expect(page.locator('#tjob')).toHaveAttribute('data-phase', 'blocked');
      await page.locator('#topts summary').click();
      await expect(page.locator('[data-est="blocked"]')).toBeVisible();
      await page.locator('[data-open="teleop"]').click();
    },
  },
  'jobs done, failed with their log, training, and waiting for a runner': {
    screen: 'train',
    drive: async (page, baseURL) => {
      const holder = await trainable(page, baseURL);
      const runner = await holder.register('lab-gpu');
      await train(page, 'done one');
      const done = (await holder.claim(runner))!;
      await holder.event(done, 1, { state: 'preparing' });
      await holder.event(done, 2, { state: 'training', step: 0, total_steps: 60, loss: 0.9 });
      await holder.event(done, 3, { state: 'training', step: 30, total_steps: 60, loss: 0.6 });
      await holder.event(done, 4, { state: 'done', step: 60, loss: 0.5, val_action_error: 7.65, checkpoint: { uri: '/home/lab/checkpoint', size_bytes: 906_000_000 } });
      await train(page, 'failed one');
      const failed = (await holder.claim(runner))!;
      await holder.event(failed, 1, { state: 'failed', reason: 'lerobot-train stopped with exit code 1.', log_lines: ['Traceback (most recent call last):', 'RuntimeError: CUDA out of memory'] });
      await train(page, 'training one');
      const training = (await holder.claim(runner))!;
      await holder.event(training, 1, { state: 'preparing', dataset: { episodes: 1, frames: 120, heldout_episodes: 0, heldout_frames: 0, excluded_runs: 0 } });
      await holder.event(training, 2, { state: 'training', step: 0, total_steps: 60, loss: 0.9 });
      await holder.event(training, 3, { state: 'training', step: 20, total_steps: 60, loss: 0.7, eta_s: 200 });
      await train(page, 'waiting one');
      await expect(page.locator('.jbody[data-phase="done"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('.jbody[data-phase="failed"] .jlog')).toBeVisible();
      await expect(page.locator('.jbody[data-phase="training"] .jloss')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.jbody[data-phase="queued"]')).toHaveCount(1);
    },
  },
  'the runner dialog with no runner': {
    screen: 'run',
    drive: async (page) => {
      await open(page, '/#run');
      await page.locator('#rconn').click();
      await page.locator('#rtoken').fill('not-a-token');
      await page.locator('#rconnect').click();
      await expect(page.locator('#rerror')).toBeVisible();
    },
  },
  'a replay runner linked, a person driving after a flagged jump, then stopped': {
    screen: 'run',
    drive: async (page, baseURL) => {
      const holder = await keyHolder(page, baseURL);
      const runner = await startDriveRunner(baseURL, holder.key);
      try {
        await open(page, '/#run');
        await page.locator('#rconn').click();
        await page.locator('#raddr').fill(runner.address);
        await page.locator('#rtoken').fill(runner.token);
        await page.locator('#rconnect').click();
        await page.locator('#rjump').fill('0.001');
        await page.locator('#rjumpset').click();
        await expect(page.locator('#rjumpset')).toBeDisabled();
        await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
        await page.locator('#lrun').click();
        await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
        await page.locator('#ltake').click();
        await expect(page.locator('#ljump')).toBeVisible({ timeout: 15_000 });
        await page.locator('#lrun').click();
        await expect(page.locator('#labort')).toBeVisible();
      } catch (error) {
        await runner.stop();
        throw error;
      }
      return runner.stop;
    },
  },
  'the runner dialog with a replay runner linked': {
    screen: 'run',
    drive: async (page, baseURL) => {
      const holder = await keyHolder(page, baseURL);
      const runner = await startDriveRunner(baseURL, holder.key);
      try {
        await open(page, '/#run');
        await page.locator('#rconn').click();
        await page.locator('#raddr').fill(runner.address);
        await page.locator('#rtoken').fill(runner.token);
        await page.locator('#rconnect').click();
        await expect(page.locator('#rdisconnect')).toBeVisible();
      } catch (error) {
        await runner.stop();
        throw error;
      }
      return runner.stop;
    },
  },
};

/**
 * T6 (SPEC B6, B11, B13, B14, B15, B16, B18): Results with each tab open, and Run with an A/B session. Everything T6 added is
 * held to Review's rule; a contrast finding on what these screens kept from the prototype is recorded as on the plain states.
 */
const T6_ADDED = '#xmore, .xrate, #modenote, #runnote, #runnote-b, #abdialog, #abline, #absum, #abphoto, #abphotonote';
const resultsTab = (tab: string, before?: (page: Page) => Promise<void>) => async (page: Page) => {
  await open(page, '/#results');
  await before?.(page);
  await page.locator(`#xtab-${tab}`).click();
  await expect(page.locator(`#xpanel[data-tab="${tab}"]`)).toBeVisible();
};
const abSetUp = async (page: Page) => {
  await open(page, '/#run');
  await page.locator('#model').selectOption('__ab');
  await page.locator('#abamodel').selectOption('smolvla_100_dagger');
  await page.locator('#abbmodel').selectOption('smolvla_100');
  await page.locator('#abpairs').fill('1');
  await page.locator('#abeval').fill('Chi');
};
const T6_STATES: Record<string, { screen: 'results' | 'run' | 'station'; drive: (page: Page) => Promise<void> }> = {
  'the Outcomes tab': { screen: 'results', drive: resultsTab('outcomes') },
  'the Progress tab': { screen: 'results', drive: resultsTab('progress') },
  'the Rescues tab with a trend across rounds': { screen: 'results', drive: resultsTab('rescues', (page) => page.locator('[data-xp="2"]').click()) },
  'the Failures tab': { screen: 'results', drive: resultsTab('failures') },
  'the Compare tab with an example picked': {
    screen: 'results',
    drive: async (page) => {
      await resultsTab('compare')(page);
      await page.locator('#xexamples').check();
      await expect(page.locator('#xpanel .xrow')).toHaveCount(2);
    },
  },
  'the A/B tab with no session': { screen: 'results', drive: resultsTab('ab') },
  'the Smoothness tab': { screen: 'results', drive: resultsTab('smooth') },
  'the Stations tab': { screen: 'results', drive: resultsTab('stations') },
  'the Open in Rerun tab with a command': {
    screen: 'results',
    drive: async (page) => {
      await resultsTab('viewer')(page);
      await page.locator('#xvrepo').fill('chadlab/tube-pick');
      await expect(page.locator('#xvrerun')).toBeVisible();
    },
  },
  'the Watch mode line on Station': { screen: 'station', drive: (page) => open(page, '/?log#station') },
  'the Watch mode line on Run': { screen: 'run', drive: (page) => open(page, '/?log#run') },
  'the A/B dialog with two equal sides': {
    screen: 'run',
    drive: async (page) => {
      await abSetUp(page);
      await page.locator('#abbmodel').selectOption('smolvla_100_dagger');
      await expect(page.locator('#absame')).toBeVisible();
    },
  },
  'an A/B session after its first run, with the photo over the camera, and after its last': {
    screen: 'run',
    drive: async (page) => {
      await abSetUp(page);
      await page.locator('#abstart').click();
      await expect(page.locator('#abline')).toBeVisible();
      await expect.poll(() => page.locator('#lvid').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
      await page.locator('#lrun').click();
      await page.locator('#lrun').click();
      await page.locator('#lok').click();
      await expect(page.locator('#abphoto')).toBeVisible({ timeout: 15_000 });
    },
  },
  'an A/B session that has finished, with its pair named': {
    screen: 'run',
    drive: async (page) => {
      await abSetUp(page);
      await page.locator('#abstart').click();
      for (const mark of ['#lok', '#lfail']) {
        await expect(page.locator('#lrun')).toBeEnabled({ timeout: 15_000 });
        await page.locator('#lrun').click();
        await page.locator('#lrun').click();
        await page.locator(mark).click();
      }
      await expect(page.locator('#abdone')).toBeVisible({ timeout: 15_000 });
    },
  },
};

/** T7 (SPEC B9, B10, B12): what T7 added, and every screen again at phone width. Nothing is exempt. */
const addStation = async (page: Page) => {
  await open(page, '/#review');
  await page.locator('#mebtn').click();
  await page.locator('#stadd').click();
  await page.locator('#stname').fill('so101-02');
  await Promise.all([page.waitForEvent('load'), page.locator('#stsave').click()]);
  await expect(page.locator('#v-station h2')).toHaveText('so101-02');
};
const T7_STATES: Record<string, (page: Page) => Promise<void>> = {
  'the wordmark menu with the stations, the new station field and a refused name': async (page) => {
    await open(page, '/#review');
    await page.locator('#mebtn').click();
    await expect(page.locator('#stlist button')).toHaveCount(1);
    await page.locator('#stadd').click();
    await page.locator('#stname').fill('so101-01');
    await page.locator('#stsave').click();
    await expect(page.locator('#sterr')).toBeVisible();
  },
  'the wordmark menu with an arm that needs help, its Take over, and the Take over target with its own': async (page) => {
    await open(page, '/#review');
    const second = await addStationByApi(page, 'so101-02');
    await reportArm(page, (await stationIds(page))['so101-01'], 'needs_help');
    // Taken over and handed back: the target, with a policy that can be taken over again.
    await reportArm(page, second, 'human_driving');
    await reportArm(page, second, 'policy_running');
    await page.locator('#mebtn').click();
    await expect(page.locator('#stlist [data-take]')).toHaveCount(2);
    await expect(page.locator('#stlist [data-target]')).toHaveCount(1);
  },
  'a new station: Station with nothing set up': addStation,
  'a new station: Review with no runs': async (page) => {
    await addStation(page);
    await page.goto('/#review');
    await expect(page.locator('#rnone')).toBeVisible();
  },
  'a new station: Results with no model runs': async (page) => {
    await addStation(page);
    await page.goto('/#results');
    await expect(page.locator('#xnone')).toBeVisible();
  },
  'a new station: Run and Train with nothing to pick': async (page) => {
    await addStation(page);
    await page.goto('/#train');
    await page.locator('[data-open="rec"]').click();
  },
  'Review on a phone with runs picked by touch': async (page) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/#review');
    await page.locator('#rpick').click();
    await page.locator('#rlist .run[data-e="3"]').click();
    await expect(page.locator('#rbulk')).toBeVisible();
  },
  'Train on Dream-1, whose cards warn': async (page) => {
    await open(page, '/#train');
    await page.locator('#tbase').selectOption({ label: 'Dream-1 · base' });
    await expect(page.locator('#tmeth .twarn').first()).toBeVisible();
  },
  ...Object.fromEntries(
    (['station', 'run', 'review', 'train', 'results', 'account'] as const).map((screen) => [
      `${screen} at phone width`,
      async (page: Page) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await open(page, (screen === 'review' ? '/?detail' : '/') + '#' + screen);
        if (screen === 'results') await page.locator('[data-xp="0"]').click();
        await expect(page.locator(`#v-${screen} > *`).filter({ visible: true }).first()).toBeVisible();
      },
    ]),
  ),
};

// axe-core waits on real timers, so these pages keep a running clock.
test.use({ frozen: false, viewport: { width: 1280, height: 720 } });

for (const colorScheme of SCHEMES) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme });

    for (const [screen, stateName] of Object.entries(PAGES)) {
      test(`axe ${screen} ${colorScheme}`, { tag: '@' + screen }, async ({ page }) => {
        const state = STATES.find((s) => s.name === stateName)!;
        if (screen === 'gate') await state.drive(page);
        else {
          await open(page, '/#' + screen);
          // An empty container has nothing to violate; a screen that is not built yet fails here.
          await expect(page.locator(`#v-${screen} > *`).first(), `${screen} screen has content`).toBeVisible();
        }
        const { violations } = await new AxeBuilder({ page }).analyze();
        const describe = (v: (typeof violations)[number]) => `${v.id} (${v.impact}): ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any.map((c) => c.message).join(' ')}`).join(' | ')}`;
        const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        for (const v of serious.filter((v) => PALETTE_RULES.includes(v.id))) test.info().annotations.push({ type: 'prototype palette', description: describe(v) });
        expect(serious.filter((v) => !PALETTE_RULES.includes(v.id)).map(describe)).toEqual([]);
      });
    }

    for (const [name, { screen, drive }] of Object.entries(T5_STATES)) {
      test(`axe ${screen}, ${name} ${colorScheme}`, { tag: '@' + screen }, async ({ page, baseURL }) => {
        test.setTimeout(120_000);
        const after = await drive(page, baseURL!);
        try {
          const { violations } = await new AxeBuilder({ page }).analyze();
          const findings: { text: string; palette: boolean }[] = [];
          for (const v of violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) {
            for (const node of v.nodes) {
              const added = await page.locator(node.target.join(' ')).evaluate((el, selector) => el.closest(selector) !== null, T5_ADDED);
              findings.push({ text: `${v.id} (${v.impact}): ${node.target.join(' ')} ${node.any.map((c) => c.message).join(' ')}`, palette: PALETTE_RULES.includes(v.id) && !added });
            }
          }
          for (const f of findings.filter((x) => x.palette)) test.info().annotations.push({ type: 'prototype palette', description: f.text });
          expect(findings.filter((x) => !x.palette).map((x) => x.text)).toEqual([]);
        } finally {
          await after?.();
        }
      });
    }

    for (const [name, { screen, drive }] of Object.entries(T6_STATES)) {
      test(`axe ${screen}, ${name} ${colorScheme}`, { tag: '@' + screen }, async ({ page }) => {
        await drive(page);
        const { violations } = await new AxeBuilder({ page }).analyze();
        const findings: { text: string; palette: boolean }[] = [];
        for (const v of violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) {
          for (const node of v.nodes) {
            const added = await page.locator(node.target.join(' ')).evaluate((el, selector) => el.closest(selector) !== null, T6_ADDED);
            findings.push({ text: `${v.id} (${v.impact}): ${node.target.join(' ')} ${node.any.map((c) => c.message).join(' ')}`, palette: PALETTE_RULES.includes(v.id) && !added });
          }
        }
        for (const f of findings.filter((x) => x.palette)) test.info().annotations.push({ type: 'prototype palette', description: f.text });
        expect(findings.filter((x) => !x.palette).map((x) => x.text)).toEqual([]);
      });
    }

    for (const [name, drive] of Object.entries(T7_STATES)) {
      test(`axe ${name} ${colorScheme}`, { tag: '@t7' }, async ({ page }) => {
        await drive(page);
        const { violations } = await new AxeBuilder({ page }).analyze();
        const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(serious.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any.map((c) => c.message).join(' ')}`).join(' | ')}`)).toEqual([]);
      });
    }

    for (const [name, drive] of Object.entries(REVIEW_STATES)) {
      test(`axe review, ${name} ${colorScheme}`, { tag: '@review' }, async ({ page, baseURL }) => {
        await drive(page, baseURL!);
        const { violations } = await new AxeBuilder({ page }).analyze();
        const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(serious.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any.map((c) => c.message).join(' ')}`).join(' | ')}`)).toEqual([]);
      });
    }
  });
}
