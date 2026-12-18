import type { Page } from '@playwright/test';
import { expect, open, test } from './harness';
import { TARGET } from './target';

test.use({ viewport: { width: 1280, height: 720 } });

const TAG = { tag: '@train' };
const packBox = (page: Page, key: string) => page.locator(`[data-pk="${key}"]`);
const packRow = (page: Page, key: string) => page.locator('.dpack').filter({ has: packBox(page, key) });
const summary = (page: Page, kind: string) => page.locator(`[data-open="${kind}"] > .mono`);

test('START FROM lists the five models and the heading labels the select', TAG, async ({ page }) => {
  await open(page, '/#train');
  await expect(page.locator('#v-train h2')).toHaveText(['Start from', 'Data', 'Training']);
  await expect(page.getByLabel('Start from')).toHaveId('tbase');
  await expect(page.locator('#tbase option')).toHaveText(['pi0.5 LoRA v2 (current)', 'pi0.5 LoRA v1b', 'pi0.5 · base', 'SmolVLA · base', 'Dream-1 · base']);
  await expect(page.locator('#tbase')).toHaveValue('0');
});

test('the two data cards show their summaries and expand to their packs', TAG, async ({ page }) => {
  await open(page, '/#train');
  await expect(page.locator('.dhead > b')).toHaveText(['Teleop demos', 'Recoveries DAgger']);
  await expect(page.locator('[data-open="rec"] .dtag')).toHaveText('DAgger');
  await expect(summary(page, 'teleop')).toHaveText('1 pack · 20 episodes');
  await expect(summary(page, 'rec')).toHaveText('1 pack · 9 rescues');
  await expect(page.locator('.dsrc.on')).toHaveCount(2);
  await expect(page.locator('.dbody')).toHaveCount(0);

  await page.locator('[data-open="teleop"]').click();
  await expect(page.locator('[data-open="teleop"]')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.dpack label')).toHaveText(['Leader arm demos · Oct 28', 'Leader arm demos · Oct 21 example']);
  await expect(page.locator('.dpack > .mono')).toHaveText(['20/20', '0/8']);
  await expect(packRow(page, 'teleop:1').locator('.tag')).toHaveText('example');
  await expect(packBox(page, 'teleop:0')).toBeChecked();
  await expect(packBox(page, 'teleop:1')).not.toBeChecked();

  await page.locator('[data-open="rec"]').click();
  await expect(page.locator('.dsrc').nth(1).locator('.dpack label')).toHaveText([
    'pi0.5 LoRA v2 · Oct 26',
    'pi0.5 LoRA v2 + Rules · Oct 26 example',
    'pi0.5 LoRA v1b · Oct 25 example',
    'pi0.5 LoRA v1 · Oct 24 example',
  ]);
  await expect(page.locator('.dsrc').nth(1).locator('.dpack > .mono')).toHaveText(['9/9', '0/3', '0/10', '0/6']);

  await page.locator('[data-open="teleop"]').click();
  await expect(page.locator('[data-open="teleop"]')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.dsrc').first().locator('.dbody')).toHaveCount(0);
});

test('a pack expands to single episodes and its checkbox goes mixed', TAG, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('[data-open="teleop"]').click();
  await page.locator('[data-open="teleop0"]').click();
  await expect(page.locator('[data-open="teleop0"]')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-open="teleop0"]')).toHaveAccessibleName('Show runs');
  await expect(page.locator('.druns label')).toHaveCount(20);
  await expect(page.locator('.druns label').first()).toHaveText('#01290 frames');
  await expect(page.locator('.druns label').nth(19)).toHaveText('#19510 frames');

  await page.locator('[data-run="teleop:0:0"]').uncheck();
  await expect(packRow(page, 'teleop:0').locator('> .mono')).toHaveText('19/20');
  await expect(packBox(page, 'teleop:0')).toHaveAttribute('data-mixed', '1');
  await expect(packBox(page, 'teleop:0')).toHaveJSProperty('indeterminate', true);
  await expect(packBox(page, 'teleop:0')).toHaveJSProperty('checked', false);
  await expect(summary(page, 'teleop')).toHaveText('1 pack · 19 episodes');
  await expect(page.locator('#tsum')).toHaveText('28 episodes · 13,439 frames · 10k steps');

  await packBox(page, 'teleop:0').click();
  await expect(packBox(page, 'teleop:0')).toBeChecked();
  await expect(packBox(page, 'teleop:0')).toHaveJSProperty('indeterminate', false);
  await expect(packBox(page, 'teleop:0')).not.toHaveAttribute('data-mixed');
  await expect(page.locator('[data-run="teleop:0:0"]')).toBeChecked();
  await expect(packRow(page, 'teleop:0').locator('> .mono')).toHaveText('20/20');

  await page.locator('[data-open="teleop1"]').click();
  await expect(page.locator('.druns').nth(1).locator('label')).toHaveText(['#0480 frames', '#1520 frames', '#2610 frames', '#3390 frames', '#4450 frames', '#5700 frames', '#6560 frames', '#7430 frames']);
  await page.locator('[data-run="teleop:1:5"]').check();
  await expect(summary(page, 'teleop')).toHaveText('2 packs · 21 episodes');
  await expect(packRow(page, 'teleop:1').locator('> .mono')).toHaveText('1/8');
  await expect(page.locator('#tsum')).toHaveText('30 episodes · 15,429 frames · 10k steps');

  await page.locator('[data-open="rec"]').click();
  await page.locator('[data-open="rec0"]').click();
  await expect(page.locator('.dsrc').nth(1).locator('.druns label')).toHaveText([
    '#1257 frames', '#10337 frames', '#15352 frames', '#16700 frames', '#17334 frames', '#24265 frames', '#26320 frames', '#28274 frames', '#38280 frames',
  ]);
  await page.locator('[data-run="rec:0:16"]').uncheck();
  await expect(summary(page, 'rec')).toHaveText('1 pack · 8 rescues');
  await expect(page.locator('#tsum')).toHaveText('29 episodes · 14,729 frames · 10k steps');
});

test('the Recipe line, the summary and the Train button follow the selection', TAG, async ({ page }) => {
  await open(page, '/#train');
  await expect(page.locator('#trec')).toHaveText('Recipe: Teleop + DAgger');
  await expect(page.locator('#tsum')).toHaveText('29 episodes · 14,729 frames · 10k steps');
  await expect(page.locator('#create')).toBeEnabled();
  await page.locator('[data-open="teleop"]').click();
  await page.locator('[data-open="rec"]').click();

  await packBox(page, 'teleop:0').uncheck();
  await expect(page.locator('#trec')).toHaveText('Recipe: DAgger');
  await expect(summary(page, 'teleop')).toHaveText('None picked');
  await expect(page.locator('.dsrc').first()).not.toHaveClass(/\bon\b/);
  await expect(page.locator('#tsum')).toHaveText('9 episodes · 3,119 frames · 10k steps');

  await packBox(page, 'rec:0').uncheck();
  await expect(page.locator('#trec')).toHaveText('Pick at least one run.');
  await expect(summary(page, 'rec')).toHaveText('None picked');
  await expect(page.locator('#tsum')).toHaveText('0 episodes · 0 frames · 10k steps');
  await expect(page.locator('#create')).toBeDisabled();
  await expect(page.locator('.dsrc.on')).toHaveCount(0);

  await packBox(page, 'teleop:0').check();
  await expect(page.locator('#trec')).toHaveText('Recipe: Teleop');
  await expect(page.locator('#tsum')).toHaveText('20 episodes · 11,610 frames · 10k steps');
  await expect(page.locator('#create')).toBeEnabled();

  await packBox(page, 'rec:3').check();
  await expect(page.locator('#trec')).toHaveText('Recipe: Teleop + DAgger');
  await expect(summary(page, 'rec')).toHaveText('1 pack · 6 rescues');
  await expect(page.locator('#tsum')).toHaveText('26 episodes · 13,236 frames · 10k steps');
});

test('the two method cards carry the warning of the chosen base model', TAG, async ({ page }) => {
  await open(page, '/#train');
  const full = page.locator('[data-m="full"]');
  const lora = page.locator('[data-m="lora"]');
  await expect(full.locator('b')).toHaveText('Full fine-tune');
  await expect(full.locator('small').first()).toHaveText('Updates every weight');
  await expect(lora.locator('b')).toHaveText('LoRA');
  await expect(lora.locator('small').first()).toHaveText("Trains a small adapter with the base model's weights frozen");
  await expect(lora).toHaveClass(/\bon\b/);
  await expect(full).not.toHaveClass(/\bon\b/);

  // SPEC B4: the app rents no cloud GPU, so its card says what the job needs and shows the rental as a button that is off (train-jobs.behavior.spec.ts).
  await expect(full.locator('.twarn')).toHaveText(TARGET === 'app' ? '⚠ Needs over 70 GB of GPU memory.' : '⚠ Needs over 70 GB of GPU memory. Two 5090s are not enough, so this rents a cloud GPU.');
  await expect(lora.locator('.twarn')).toHaveCount(0);

  // On the app the chosen card also gets the server's note when no runner can train that method, once the estimate has answered.
  // It is not a warning of the base model, and it lands at its own time, so the model's warnings are counted without it.
  const OWN = '.twarn:not([data-unsupported])';
  await page.locator('#tbase').selectOption({ label: 'SmolVLA · base' });
  await expect(page.locator(OWN)).toHaveCount(0);
  if (TARGET === 'app') await expect(lora.locator('[data-unsupported]')).toHaveText('⚠ This runner trains SmolVLA in full only. LoRA through lerobot-train is not wired up.');

  await page.locator('#tbase').selectOption({ label: 'Dream-1 · base' });
  await expect(full.locator(OWN)).toHaveText('⚠ Runs on Dream Labs · $200 a job');
  await expect(lora.locator(OWN)).toHaveText('⚠ Dream Labs offers full fine-tune only, so this needs the weights on your own GPUs.');

  await full.click();
  await expect(full).toHaveClass(/\bon\b/);
  await expect(lora).not.toHaveClass(/\bon\b/);
});

test('the model name follows base and method until it is typed over', TAG, async ({ page }) => {
  await open(page, '/#train');
  const name = page.getByLabel('New model name');
  await expect(name).toHaveId('tname');
  await expect(name).toHaveValue('pi0.5 LoRA v3');
  await page.locator('[data-m="full"]').click();
  await expect(name).toHaveValue('pi0.5 v1');
  await page.locator('#tbase').selectOption({ label: 'SmolVLA · base' });
  await expect(name).toHaveValue('SmolVLA v1');
  await page.locator('[data-m="lora"]').click();
  await expect(name).toHaveValue('SmolVLA LoRA v1');
  await page.locator('#tbase').selectOption({ label: 'Dream-1 · base' });
  await expect(name).toHaveValue('Dream-1 LoRA v1');

  await name.fill('tube-picker');
  await page.locator('#tbase').selectOption({ label: 'pi0.5 LoRA v1b' });
  await page.locator('[data-m="full"]').click();
  await expect(name).toHaveValue('tube-picker');
});

test('Train shows the green notice, adds the model and files a pending pack first in Results', TAG, async ({ page }) => {
  await open(page, '/#train');
  await expect(page.locator('#made .done')).toHaveCount(0);
  await page.locator('#create').click();
  await expect(page.locator('#made .done')).toHaveText('✓ Training pi0.5 LoRA v3Results ›');
  await expect(page.locator('#made .done .mono')).toHaveText('pi0.5 LoRA v3');
  await expect(page.locator('#made .done')).toHaveCSS('color', await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'var(--ok)';
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));

  await expect(page.locator('#tbase option')).toHaveText(['pi0.5 LoRA v3', 'pi0.5 LoRA v2 (current)', 'pi0.5 LoRA v1b', 'pi0.5 · base', 'SmolVLA · base', 'Dream-1 · base']);
  await expect(page.locator('#tbase')).toHaveValue('0');
  await expect(page.locator('#tname')).toHaveValue('pi0.5 LoRA v4');

  await page.locator('[data-open="rec"]').click();
  await expect(page.locator('.dpack')).toHaveCount(4);

  await page.getByRole('link', { name: 'Results ›' }).click();
  await expect(page).toHaveURL(/#results$/);
  await expect(page.locator('#v-results')).toBeVisible();
  await expect(page.locator('.xpack .pk b')).toHaveText(['pi0.5 LoRA v3', 'pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules', 'pi0.5 LoRA v1b', 'pi0.5 LoRA v1']);
  const pending = page.locator('.xpack').first();
  await expect(pending).toHaveClass(/\bon\b/);
  await expect(pending.locator('small')).toHaveText('Not run yet');
  await expect(pending.locator('.xrate')).toHaveCount(0);
  await expect(pending.locator('.dx')).toHaveCount(0);
  await expect(page.locator('#xstage .rhead')).toHaveText('Model runpi0.5 LoRA v3Not run yet');
  await expect(page.locator('#xstage .xcard')).toHaveText('Run a batch with this model to see its success rate.');

  await page.locator('#rbtn').click();
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'Base modelpi0.5 LoRA v2',
    'TrainingLoRA · 10k steps',
    'RecipeTeleop + DAgger',
    'PromptsTask + 4 subtasks',
    /^Leader arm demos · Oct 28\s*20 episodes$/,
    'Episodes #0–1911,610 fr',
    /^pi0\.5 LoRA v2 · Oct 26\s*9 rescues$/,
    'Runs #1, #10, #15–17, #24, #26, #28, #383,119 fr',
    'Total29 episodes · 14,729 frames',
  ]);
});

test('a typed name is trimmed, a blank one falls back, and full fine-tune is recorded', TAG, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('#tname').fill('  tube-picker ');
  await page.locator('[data-m="full"]').click();
  await page.locator('[data-open="rec"]').click();
  await page.locator('[data-pk="rec:0"]').uncheck();
  await page.locator('#create').click();
  await expect(page.locator('#made .done .mono')).toHaveText('tube-picker');
  await expect(page.locator('#tbase option').first()).toHaveText('tube-picker');
  await expect(page.locator('#tname')).toHaveValue('pi0.5 v2');

  await page.locator('#tname').fill('   ');
  await page.locator('#create').click();
  // The app keeps a card for every job, newest first. The prototype shows the last notice only.
  await expect(page.locator('#made .done .mono')).toHaveText(TARGET === 'app' ? ['pi0.5 v2', 'tube-picker'] : ['pi0.5 v2']);

  await page.locator('nav a[href="#results"]').click();
  await expect(page.locator('.xpack .pk b')).toHaveText(['tube-picker', 'pi0.5 v2', 'pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules', 'pi0.5 LoRA v1b', 'pi0.5 LoRA v1']);
  await expect(page.locator('.xpack').nth(1)).toHaveClass(/\bon\b/);
  await page.locator('[data-xp="4"]').click();
  await page.locator('#rbtn').click();
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'Base modelpi0.5 LoRA v2',
    'TrainingFull fine-tune · 10k steps',
    'RecipeTeleop',
    'PromptsTask + 4 subtasks',
    /^Leader arm demos · Oct 28\s*20 episodes$/,
    'Episodes #0–1911,610 fr',
    'Total20 episodes · 11,610 frames',
  ]);
});
