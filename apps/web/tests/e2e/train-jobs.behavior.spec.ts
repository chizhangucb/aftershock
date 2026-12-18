import type { Page } from '@playwright/test';
import { expect, open, saved, test } from './harness';
import { keyHolder, type KeyHolder } from './runner';
import { TARGET } from './target';

// SPEC B4 and B8 on the Train screen. The server is the real one; the test speaks the runner's side of the training protocol
// over HTTP with an API key, as `aftershock-runner train` does, so each state on the card is a state the queue really was in.
test.use({ viewport: { width: 1280, height: 720 }, frozen: false });
test.skip(TARGET !== 'app', 'the prototype has no training queue');

const TAG = { tag: '@train' };
const card = (page: Page) => page.locator('#tjob');
const SMOLVLA = '3';
const DEMO = { frames: 120, drivers: [['human', 0, 120]] as [string, number, number][] };
const RESCUE = { frames: 200, drivers: [['policy', 0, 50], ['human', 50, 40], ['policy', 90, 110]] as [string, number, number][] };

/** Two runs with stored files, then Train open on SmolVLA with a full fine-tune: a job a runner can take. */
async function ready(page: Page, baseURL: string): Promise<KeyHolder> {
  const holder = await keyHolder(page, baseURL);
  await holder.episode(DEMO);
  await holder.episode(RESCUE);
  // A page that is already on Train would only change its hash; it has to load again to hold the new runs.
  await page.goto('about:blank');
  await open(page, '/#train');
  // A run that arrives from a logger is not picked for training until someone ticks it.
  await page.locator('[data-open="rec"]').click();
  await page.locator('.dpack', { hasText: 'queue test model' }).locator('input').check();
  await page.locator('[data-open="rec"]').click();
  await page.locator('#tbase').selectOption(SMOLVLA);
  await page.locator('[data-m="full"]').click();
  await saved(page);
  return holder;
}

async function pressTrain(page: Page) {
  await page.locator('#create').click();
  await saved(page);
}

test('the cloud GPU rental is a button that is off, and the Full fine-tune card keeps its size', TAG, async ({ page }) => {
  await open(page, '/#train');
  const full = page.locator('[data-m="full"]');
  await expect(full.locator('.twarn')).toHaveText('⚠ Needs over 70 GB of GPU memory.');
  await expect(page.locator('#tcloud')).toHaveText('Rent a cloud GPU: off');
  await expect(page.locator('#tcloud')).toBeDisabled();
  await expect(page.locator('#tcloud')).toHaveAttribute('title', /AfterShock rents nothing/);
  await expect(page.locator('#v-train')).not.toContainText('rents a cloud GPU');
  // The button lies inside the warning's box, and the two cards are as tall as each other, as in the prototype.
  const [note, button, fullBox, loraBox] = await Promise.all(['#tcloudnote', '#tcloud', '[data-m="full"]', '[data-m="lora"]'].map(async (s) => (await page.locator(s).boundingBox())!));
  expect(button.y).toBeGreaterThanOrEqual(note.y);
  expect(button.y + button.height).toBeLessThanOrEqual(note.y + note.height + 0.5);
  expect(fullBox.height).toBe(loraBox.height);
  // Another base model has no rental to offer, so no button.
  await page.locator('#tbase').selectOption(SMOLVLA);
  await expect(page.locator('#tcloud')).toHaveCount(0);
});

test('a job that waits says why in a box of a fixed height, with the command that starts a runner', TAG, async ({ page, baseURL }) => {
  // The seed's runs have no files and its trained models no checkpoint: the job cannot start, and the card says which.
  await open(page, '/#train');
  await pressTrain(page);
  await expect(page.locator('#made .done')).toHaveText('✓ Training pi0.5 LoRA v3Results ›');
  await expect(card(page)).toHaveAttribute('data-phase', 'blocked');
  await expect(card(page).locator('.jpill')).toHaveText('Cannot start');
  await expect(card(page)).toContainText('The model "pi0.5 LoRA v2" has no checkpoint to start from, so no runner can take this job.');
  expect((await card(page).boundingBox())!.height).toBe(140);

  const holder = await ready(page, baseURL!);
  await page.locator('#tname').fill('waits');
  await pressTrain(page);
  await expect(card(page)).toHaveAttribute('data-phase', 'waiting');
  await expect(card(page).locator('.jpill')).toHaveText('Waiting for a runner');
  await expect(card(page)).toContainText('No runner is connected. Start one on the machine that will train, with the API key from My account:');
  await expect(card(page).locator('.jcmd')).toHaveText(`AFTERSHOCK_URL=${baseURL} AFTERSHOCK_API_KEY=<your API key> aftershock-runner train`);
  await expect(card(page)).not.toContainText(holder.key);
  for (const [width, height] of [[1280, 140], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 844 });
    const box = await card(page).evaluate((el) => ({ height: el.getBoundingClientRect().height, inner: el.scrollHeight, client: el.clientHeight }));
    expect(box.height, `height at ${width}`).toBe(height);
    expect(box.inner, `nothing is cut off at ${width}`).toBeLessThanOrEqual(box.client);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // A runner that asks for work is seen; the card then says the job is next.
  const runner = await holder.register('lab-gpu');
  await expect(card(page)).toHaveAttribute('data-phase', 'queued', { timeout: 10_000 });
  await expect(card(page)).toContainText('Runner "lab-gpu" on gpu-box is connected and takes the job the next time it asks');
  expect(runner).toBeTruthy();
});

test('the estimate row opens to each number with its reason and to the data options, and the count follows the options', TAG, async ({ page, baseURL }) => {
  await open(page, '/#train');
  const row = page.locator('#topts');
  await expect(row.locator('summary b')).toHaveText('Estimate and options');
  // pi0.5 with LoRA: the published memory, and no time, because no job has measured one.
  await expect(page.locator('#testsum')).toHaveText('GPU 24 to 40 GB · time not measured yet');
  expect((await row.boundingBox())!.height).toBe(44);
  await row.locator('summary').click();
  await expect(page.locator('[data-est="memory"]')).toHaveText('GPU memory24 to 40 GBpi0.5 with LoRA needs about 24 to 40 GB of GPU memory. Source: the openpi README memory table.');
  await expect(page.locator('[data-est="time"] dd')).toHaveText('No finished job with this backend, base family, method and batch size 8 has reported its pace yet, so there is no measured time to go by.');
  await expect(page.locator('[data-est="data"]')).toContainText('0 runs · 0 frames');
  await expect(page.locator('[data-est="data"]')).toContainText('29 picked runs and demo episodes have no stored files and cannot train.');
  await expect(page.locator('[data-est="blocked"] dd')).toHaveText('The model "pi0.5 LoRA v2" has no checkpoint to start from, so no runner can take this job. Start from a base model, or from a model a runner trained.');

  // A full fine-tune of SmolVLA on two runs with files, one of them a rescue of 40 human frames after 50 policy frames.
  await ready(page, baseURL!);
  await page.locator('#topts summary').click();
  await expect(page.locator('#testsum')).toHaveText('GPU 10 to 16 GB · time not measured yet');
  await expect(page.locator('[data-est="data"] b')).toHaveText('2 runs · 320 frames');
  await expect(page.locator('[data-est="kept"] b')).toHaveText('2 runs · 320 frames');
  await expect(page.locator('[data-est="kept"]')).toContainText('The options leave out no frame.');
  await expect(page.locator('[data-est="blocked"]')).toHaveCount(0);

  // One second before the takeover at 30 fps is 30 policy-driven frames of the rescue; the demo keeps every frame.
  await page.locator('[data-opt="trimBeforeTakeoverS"]').fill('1');
  await expect(page.locator('[data-est="kept"] b')).toHaveText('2 runs · 290 frames');
  await expect(page.locator('[data-est="kept"]')).toContainText('The options leave out 30 frames.');
  // The first pass put the first 34 frames of the rescue down as recovery; leaving recovery out drops them too.
  await page.locator('[data-opt="includeRecovery"]').uncheck();
  await expect(page.locator('[data-est="kept"] b')).toHaveText('2 runs · 256 frames');
  await page.locator('[data-opt="steps"]').fill('60');
  await page.locator('[data-opt="batchSize"]').fill('4');
  await page.locator('[data-opt="rescueWeight"]').fill('3');
  await expect(page.locator('#tsum')).toContainText('· 60 steps');
  await expect(page.locator('[data-est="time"] dd')).toContainText('batch size 4');

  // The job is started with exactly these options, and its card keeps them as the receipt.
  await page.locator('#tname').fill('with options');
  await pressTrain(page);
  const [job] = ((await (await page.request.get('/api/train/jobs')).json()) as { jobs: { model: string; steps: number; batchSize: number; options: object }[] }).jobs.filter((j) => j.model === 'with options');
  expect(job).toMatchObject({ steps: 60, batchSize: 4, options: { trim_before_takeover_s: 1, rescue_weight: 3, include_recovery: false, exclude_flagged_corrections: true } });
  // The recovery choice is the station's setting and is still off after a reload.
  await page.reload();
  await page.locator('#topts summary').click();
  await expect(page.locator('[data-opt="includeRecovery"]')).not.toBeChecked();
});

test('no estimate is asked about a selection that was emptied while its save was on its way', TAG, async ({ page }) => {
  await open(page, '/#train');
  await page.locator('[data-open="teleop"]').click();
  await page.locator('[data-open="rec"]').click();
  await expect(page.locator('#testsum')).not.toHaveText('');
  const answers: number[] = [];
  page.on('response', (response) => response.url().endsWith('/api/train/estimate') && answers.push(response.status()));
  // A slow save: the estimate waits for it, and the last pack is unticked before it has answered.
  await page.route('**/api/train/selection', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.locator('[data-pk="teleop:0"]').uncheck();
  await page.locator('[data-pk="rec:0"]').uncheck();
  await expect(page.locator('#trec')).toHaveText('Pick at least one run.');
  await expect(page.locator('#testsum')).toHaveText('Pick at least one run');
  await saved(page);
  // Questions go out one at a time, so once the next one is answered a question about the empty selection would have been too.
  await page.locator('[data-pk="teleop:0"]').check();
  await expect.poll(() => answers.at(-1)).toBe(200);
  // The server has nothing to estimate for an empty selection and says so with 422; the page must not ask.
  expect(answers.filter((status) => status >= 400)).toEqual([]);
});

test('a job goes from queued through preparing and training to done on its card, with the loss curve, the validation number and the lineage', TAG, async ({ page, baseURL }) => {
  const holder = await ready(page, baseURL!);
  await page.locator('#tname').fill('pick r1');
  await pressTrain(page);
  await expect(card(page)).toHaveAttribute('data-phase', 'waiting');

  const runner = await holder.register('lab-gpu');
  const job = (await holder.claim(runner))!;
  await expect(card(page)).toHaveAttribute('data-phase', 'claimed', { timeout: 10_000 });
  await expect(card(page)).toContainText('Runner "lab-gpu" on gpu-box took the job and has not reported yet.');

  await holder.event(job, 1, { state: 'preparing', dataset: { episodes: 1, frames: 200, heldout_episodes: 1, heldout_frames: 120, excluded_runs: 0 } });
  await expect(card(page)).toHaveAttribute('data-phase', 'preparing', { timeout: 10_000 });
  await expect(card(page).locator('.jpill')).toHaveText('Preparing data');
  await expect(card(page)).toContainText('Training data: 1 episode, 200 frames. Held out for validation: 1 episode, 120 frames.');

  await holder.event(job, 2, { state: 'training', step: 0, total_steps: 60, loss: 0.9 });
  await holder.event(job, 3, { state: 'training', step: 20, total_steps: 60, loss: 0.62, eta_s: 240 });
  await holder.event(job, 4, { state: 'training', step: 40, total_steps: 60, loss: 0.51, eta_s: 120 });
  await expect(card(page)).toHaveAttribute('data-phase', 'training', { timeout: 10_000 });
  await expect(card(page)).toContainText('Step 40 of 10,000 · loss 0.510 · about 2 min left', { timeout: 10_000 });
  await expect(card(page).getByRole('progressbar', { name: 'Training steps' })).toHaveAttribute('aria-valuenow', '40');
  await expect(card(page).locator('.jloss svg')).toHaveAccessibleName('Loss from 0.900 to 0.510 over 3 reports');
  await expect(card(page).locator('[data-act="cancel"]')).toBeVisible();

  await holder.event(job, 5, { state: 'done', step: 60, loss: 0.5, val_action_error: 7.6528, checkpoint: { uri: '/home/lab/.aftershock/runner/work/job/output/checkpoints/last/pretrained_model', size_bytes: 906_000_000 } });
  await expect(card(page)).toHaveAttribute('data-phase', 'done', { timeout: 10_000 });
  await expect(page.locator('#made .done').first()).toHaveText('✓ Trained pick r1Results ›');
  await expect(card(page)).toContainText('Checkpoint: /home/lab/.aftershock/runner/work/job/output/checkpoints/last/pretrained_model (906.0 MB), on the machine that trained it.');
  await expect(card(page)).toContainText("Validation action error 7.65: the mean absolute difference between the model's action and the recorded one, one step at a time, on held-out demo frames. It does not say whether a rollout succeeds.");
  await expect(card(page)).toContainText('Round 1, trained from SmolVLA.');
  await expect(card(page)).toContainText('Demos: Leader arm demos (20 episodes), queue test model (1 episode).');
  await expect(card(page)).toContainText('Recoveries: 9 runs collected on pi0.5 LoRA v2, 2026-10-26; 1 run collected on queue test model, 2026-11-12.');
  await expect(card(page)).toContainText('Receipt: 10k steps, batch 8, lerobot · held out 10% of demos · trim 0 s before each takeover · rescue frames weigh 1 · recovery included · flagged corrections left out');
  await expect(card(page).locator('[data-act]')).toHaveCount(0);

  // The model is in Run's list and has its Not run yet entry in Results, where the receipt carries the lineage.
  await page.locator('nav a[href="#run"]').click();
  await expect(page.locator('#model option').first()).toHaveText('pick r1');
  await page.locator('nav a[href="#results"]').click();
  await expect(page.locator('#xstage .rhead')).toContainText('pick r1');
  await expect(page.locator('#xstage .rhead')).toContainText('Not run yet');
  await page.locator('#rbtn').click();
  await expect(page.locator('#rlineage')).toContainText('Round 1, trained from SmolVLA.');
  await expect(page.locator('#rlineage')).toContainText('Validation action error 7.65');

  // Started from, the trained model says where its checkpoint is.
  await page.locator('nav a[href="#train"]').click();
  await page.locator('#tbase').selectOption({ label: 'pick r1' });
  await page.locator('#topts summary').click();
  await expect(page.locator('[data-est="base"] dd')).toHaveText('The checkpoint of pick r1 is a folder on the machine that trained it, "lab-gpu". A job that starts from it can only run on that machine.');
});

test('a failed job shows the reason and the log lines, takes its model away, and can be queued again', TAG, async ({ page, baseURL }) => {
  const holder = await ready(page, baseURL!);
  await page.locator('#tname').fill('breaks');
  await pressTrain(page);
  const runner = await holder.register();
  const job = (await holder.claim(runner))!;
  await holder.event(job, 1, { state: 'preparing', log_lines: ['Downloading 2 runs.', 'Building the dataset.'] });
  await holder.event(job, 2, { state: 'failed', reason: 'lerobot-train stopped with exit code 1.', log_lines: ['Traceback (most recent call last):', 'RuntimeError: CUDA out of memory'] });

  await expect(card(page)).toHaveAttribute('data-phase', 'failed', { timeout: 10_000 });
  await expect(page.locator('#made .done').first()).toHaveText('✗ Not trained breaksResults ›');
  await expect(card(page)).toContainText('lerobot-train stopped with exit code 1.');
  await expect(card(page)).toContainText('No model was made.');
  await expect(card(page).locator('.jlogs summary')).toHaveText('Last 4 log lines');
  await expect(card(page).locator('.jlog')).toHaveText('Downloading 2 runs.\nBuilding the dataset.\nTraceback (most recent call last):\nRuntimeError: CUDA out of memory');
  // A failed job never leaves a model: it is gone from Start from and from Run without a reload.
  await expect(page.locator('#tbase option', { hasText: 'breaks' })).toHaveCount(0);
  await page.locator('nav a[href="#run"]').click();
  await expect(page.locator('#model option', { hasText: 'breaks' })).toHaveCount(0);

  await page.locator('nav a[href="#train"]').click();
  await card(page).locator('[data-act="requeue"]').click();
  await expect(card(page)).toHaveAttribute('data-phase', 'queued', { timeout: 10_000 });
  await expect(page.locator('#made .done').first()).toHaveText('✓ Training breaksResults ›');
  await expect(page.locator('#tbase option', { hasText: 'breaks' })).toHaveCount(1);
});

test('a job whose runner stops reporting goes back to the queue and its card says re-queued', TAG, async ({ page, baseURL, appServer }) => {
  const holder = await ready(page, baseURL!);
  await page.locator('#tname').fill('lapses');
  await pressTrain(page);
  const job = (await holder.claim(await holder.register('lab-gpu')))!;
  await holder.event(job, 1, { state: 'preparing' });
  await holder.event(job, 2, { state: 'training', step: 5, total_steps: 60, loss: 0.8 });
  await expect(card(page)).toHaveAttribute('data-phase', 'training', { timeout: 10_000 });
  // 120 s without a report, done here by moving the lease into the past; the page's next read of the queue settles it.
  await appServer!.query(`update train_job set lease_expires_at = now() - interval '1 second' where id = '${job.id}'`);
  await expect(card(page)).toHaveAttribute('data-phase', 'queued', { timeout: 10_000 });
  await expect(card(page)).toContainText('Re-queued once: the runner stopped reporting for 2 minutes, so the job went back to the queue.');
  // The next claim trains it from the start.
  const again = (await holder.claim(await holder.register('second-gpu')))!;
  expect(again.id).toBe(job.id);
  await holder.event(again, 1, { state: 'preparing' });
  await expect(card(page)).toHaveAttribute('data-phase', 'preparing', { timeout: 10_000 });
  await expect(card(page)).toContainText('Runner "second-gpu" on gpu-box is downloading the runs and building the dataset.');
  await expect(card(page)).toContainText('Re-queued once');
});

test('Cancel fails a waiting job at once, and reaches a job a runner holds at its next report', TAG, async ({ page, baseURL }) => {
  const holder = await ready(page, baseURL!);
  await page.locator('#tname').fill('held');
  await pressTrain(page);
  const job = (await holder.claim(await holder.register('lab-gpu')))!;
  await holder.event(job, 1, { state: 'preparing' });
  await expect(card(page)).toHaveAttribute('data-phase', 'preparing', { timeout: 10_000 });
  await card(page).locator('[data-act="cancel"]').click();
  await expect(card(page)).toHaveAttribute('data-phase', 'cancelling');
  await expect(card(page)).toContainText('Cancel sent. Runner "lab-gpu" on gpu-box stops the job the next time it reports, within 30 seconds.');
  expect((await holder.event(job, 2, { state: 'training', step: 1, total_steps: 60 })).body).toEqual({ ok: true, cancel: true });
  await holder.event(job, 3, { state: 'failed', reason: 'The job was cancelled from AfterShock.' });
  await expect(card(page)).toHaveAttribute('data-phase', 'cancelled', { timeout: 10_000 });
  await expect(card(page)).toContainText('The job was cancelled from AfterShock.');
  await expect(card(page).locator('.jlogs')).toHaveCount(0);

  // As in the prototype, Start from moves to the newest model after Train; that model is gone now.
  await page.locator('#tbase').selectOption({ label: 'SmolVLA · base' });
  await page.locator('#tname').fill('never taken');
  await pressTrain(page);
  await expect(card(page)).toHaveAttribute('data-phase', 'queued');
  await card(page).locator('[data-act="cancel"]').click();
  await expect(card(page)).toHaveAttribute('data-phase', 'cancelled');
  await expect(page.locator('#made .jcard')).toHaveCount(2);
});

test('a run with stored video shows a still next to its number', TAG, async ({ page, baseURL }) => {
  await ready(page, baseURL!);
  await page.locator('[data-open="rec"]').click();
  const pack = page.locator('.dpack', { hasText: 'queue test model' });
  await pack.locator('.dx').click();
  await expect(page.locator('.druns .dthumb')).toHaveCount(2);
  await expect(page.locator('.druns .dthumb').first()).toHaveAttribute('src', /\/api\/v1\/blobs\/.*videos%2Ftop\.mp4.*#t=0\.5$|videos\/top\.mp4.*#t=0\.5$/);
  // The seed's runs have no files, so their rows stay as the prototype has them.
  await page.locator('.dpack .dx').first().click();
  await expect(page.locator('.druns').first().locator('.dthumb')).toHaveCount(0);
});

test('the new Train controls are reached with Tab and are at least 24 px', TAG, async ({ page, baseURL }) => {
  await ready(page, baseURL!);
  await page.locator('#tname').fill('targets');
  await pressTrain(page);
  await page.locator('#topts summary').click();
  const targets = page.locator('#made [data-act], #topts summary, #topts input');
  for (const target of await targets.all()) {
    const box = (await target.boundingBox())!;
    const hit = (await target.getAttribute('type')) === 'checkbox' ? (await target.locator('xpath=..').boundingBox())! : box;
    expect(Math.min(hit.width, hit.height), await target.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(24);
  }
  await page.locator('#create').focus();
  const reached: string[] = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    reached.push(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.act ?? (document.activeElement as HTMLElement).dataset.opt ?? document.activeElement!.tagName.toLowerCase()));
  }
  expect(reached.filter((r) => r !== 'a')).toEqual(['cancel', 'summary', 'steps', 'batchSize', 'holdoutFraction', 'trimBeforeTakeoverS', 'rescueWeight', 'includeRecovery', 'excludeFlagged', ...reached.filter((r) => r !== 'a').slice(9)]);
});
