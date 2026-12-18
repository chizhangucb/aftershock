// B2 live proof. A public SO-101 dataset and a dagger dataset are downloaded anonymously from the Hugging Face Hub and imported with the
// aftershock CLI (installed from the wheel) into the running app; three episodes are reviewed in a real browser; the pack is exported with
// the intervention column kept and dropped; LeRobot loads both exports and lerobot-train runs two steps on one.
//
// Needs what b1-proof.ts needs (VERCEL_AUTOMATION_BYPASS_SECRET too, for a protected preview), plus PROOF_TRAIN (a lerobot-train that has the smolvla extra) and PROOF_HF_HOME (a Hugging Face cache
// that holds the SmolVLM2 weights, so training does not download 2 GB).
import { expect, type Page } from '@playwright/test';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { OUT, PYTHON, STATION, browse, packs, run, say, sh, startTranscript, type V1Run } from './proof';

const SO101 = 'lerobot/svla_so101_pickplace';
const DAGGER = 'makermods/rollout_correction_smolvla_3cam_blue_cube_orange_tray_20260824_205123';
const HOME = path.join(OUT, 'b2-home');
const env = { AFTERSHOCK_HOME: HOME, HF_HOME: path.join(OUT, 'b2-hf-cache'), HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_TOKEN: undefined };
const cli = path.join(path.dirname(PYTHON), 'aftershock');
const VERIFY = path.resolve(__dirname, '../../../../packages/logger-py/examples/verify_export.py');

const describe = (r: V1Run) =>
  `run ${r.index}: ${r.frames} frames, outcome ${r.outcome}, task "${r.task}", drive ${JSON.stringify(r.drive)}, subtask ${JSON.stringify(r.subtask.map((s) => [s.label, s.start, s.end]))}${r.fail ? `, fail ${JSON.stringify(r.fail)}` : ''}`;

async function pickPack(page: Page, model: string) {
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist .pmenu [data-pack]', { hasText: model }).click();
  await expect(page.locator('#rlist .pack')).toContainText(model);
}

/** Viewport point at a fraction of the run, on the vertical middle of an element inside the lanes. */
async function at(page: Page, frac: number, selector = '#lanes') {
  const lanes = (await page.locator('#lanes').boundingBox())!;
  const el = (await page.locator(selector).boundingBox())!;
  return { x: Math.round(lanes.x + lanes.width * frac), y: Math.round(el.y + el.height / 2) };
}

async function openRun(page: Page, e: number) {
  await page.locator(`#rlist [data-e="${e}"]`).click();
  await expect(page.locator('#rname')).toHaveText(`Run #${e}`);
  const top = page.locator('#vtop');
  // An ingested file, not the demo clip: the fs store serves it under /api/v1/blobs/episodes/, a storage host under /episodes/.
  await expect(top).toHaveAttribute('src', /\/episodes\/.+\/videos\/.+\.mp4/, { timeout: 15_000 });
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0), { timeout: 20_000 }).toBe(true);
  await plays(page, e);
}

/** Presses Play, waits until the top camera has really played on from the start with no media error, and pauses again. */
async function plays(page: Page, e: number) {
  const state = () => page.locator('#vtop').evaluate((v: HTMLVideoElement) => ({ time: v.currentTime, paused: v.paused, error: v.error?.code ?? null }));
  await page.locator('#play').click();
  await expect
    .poll(async () => {
      const now = await state();
      return now.error !== null || now.time > 0.2;
    }, { timeout: 20_000 })
    .toBe(true);
  const playing = await state();
  await page.locator('#play').click();
  expect(playing).toMatchObject({ paused: false, error: null });
  expect((await state()).paused).toBe(true);
  say(`run ${e}: the top camera played to ${playing.time.toFixed(2)} s with no media error`);
}

async function scrub(page: Page, frac: number) {
  const p = await at(page, frac, '#tl');
  const before = (await page.locator('#rt').textContent())!;
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('#rt')).not.toHaveText('0.0 s');
  await expect(page.locator('#rt')).not.toHaveText(before);
  say(`scrubbed to ${frac}: time shows "${await page.locator('#rt').textContent()}", video at ${await page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.currentTime.toFixed(2))} s`);
}

async function main() {
  startTranscript('b2-transcript.txt', 'B2 live proof: Hub import, review in a real browser, export kept and dropped, LeRobot load, lerobot-train');

  say('## Import five episodes of a public SO-101 dataset, downloaded anonymously from the Hub');
  sh([cli, 'import-hub', SO101, '--station', STATION, '--episodes', '0-4'], { env });
  say('## Import two episodes of a dataset recorded with lerobot-rollout --strategy.type=dagger');
  sh([cli, 'import-hub', DAGGER, '--station', STATION, '--episodes', '0-1'], { env });

  const all = await packs();
  const so101 = all.find((p) => p.model === SO101)!;
  const dagger = all.find((p) => p.model === DAGGER)!;
  say(`\npack "${so101.model}" ${so101.id} on ${so101.day}: ${so101.runs.length} runs`);
  const before = await Promise.all(so101.runs.map((r) => run(r.id)));
  before.forEach((r) => say(describe(r)));
  say(`pack "${dagger.model}" ${dagger.id}: ${dagger.runs.length} runs`);
  const corrections = await Promise.all(dagger.runs.map((r) => run(r.id)));
  corrections.forEach((r) => say(describe(r)));
  expect(so101.runs.length).toBe(5);
  for (const r of corrections) expect(r.drive).toEqual([{ kind: 'correction', start: 0, end: r.frames }]);

  say('\n## Review three episodes in the browser');
  const { page, shot, finish } = await browse();
  await page.goto('/#review');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await pickPack(page, SO101);
  await shot('b2-01-imported-pack');

  say('\nEpisode 0: open, scrub, mark Fail, pick the reason "No grasp"');
  await openRun(page, 0);
  await scrub(page, 0.5);
  await page.locator('#rfail').click();
  await expect(page.locator('#fmark')).toBeVisible();
  await page.locator('#edit').click();
  const reason = page.locator('#editp .fsec .rsel');
  await reason.click();
  await page.locator('#editp .fsec .dmenu').getByRole('menuitemradio', { name: 'No grasp' }).click();
  await expect(reason).toHaveText(/^No grasp\s*$/);
  await shot('b2-02-episode-0-failed-no-grasp');

  say('\nEpisode 1: open, scrub. Its task is the dataset\'s own, so the subtask lane is one unlabeled segment. Name it "grasp", add a second subtask, move their boundary to 55 percent of the run');
  await openRun(page, 1);
  await scrub(page, 0.3);
  await expect(page.locator('#ltask .sg')).toHaveCount(1);
  await expect(page.locator('#ltask .sg')).toHaveAttribute('data-tip', /^No subtask yet · /);
  const first = page.locator('#editp .tcell .rsel').first();
  await expect(first).toHaveText(/^Pick a subtask\s*$/);
  await first.click();
  await page.locator('#editp .tcell .dmenu').first().getByRole('menuitemradio', { name: 'grasp' }).click();
  await page.locator('#editp').getByRole('button', { name: '+ Subtask' }).click();
  await expect(page.locator('#ltask .sg')).toHaveCount(2);
  const handle = (await page.locator('#ltask .handle[data-i="1"]').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  const to = await at(page, 0.55);
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await shot('b2-03-episode-1-boundary-moved');

  say('\nEpisode 2: open, scrub, mark Fail, pick "Dropped after lift", then mark Success again on episode 3 to show the toggle');
  await openRun(page, 2);
  await scrub(page, 0.8);
  await page.locator('#rfail').click();
  await reason.click();
  await page.locator('#editp .fsec .dmenu').getByRole('menuitemradio', { name: 'Dropped after lift' }).click();
  await expect(reason).toHaveText(/^Dropped after lift\s*$/);
  await shot('b2-04-episode-2-failed-dropped-after-lift');
  await openRun(page, 3);
  await page.locator('#rfail').click();
  await page.locator('#rok').click();
  await expect(page.locator('#rok')).toHaveClass(/\bon\b/);

  // Every edit is sent as it is made; the server's answer is the proof that it was kept.
  await expect.poll(async () => (await run(so101.runs[2].id)).fail?.reason, { timeout: 15_000 }).toBe('Dropped after lift');
  await expect.poll(async () => (await run(so101.runs[3].id)).outcome, { timeout: 15_000 }).toBe(before[3].outcome);
  const after = await Promise.all(so101.runs.map((r) => run(r.id)));
  say('\nWhat the server holds after the edits:');
  after.forEach((r) => say(describe(r)));
  expect([after[0].outcome, after[0].fail?.reason]).toEqual(['failed', 'No grasp']);
  for (const r of before) expect([r.task, r.subtask.map((x) => [x.label, x.start, x.end])]).toEqual(['pink lego brick into the transparent box', [['', 0, r.frames]]]);
  expect(after[1].subtask.map((x) => x.label)).toEqual(['grasp', 'reach']);
  expect(Math.abs(after[1].subtask[0].end / after[1].frames - 0.55)).toBeLessThan(0.02);
  expect(after[1].subtask[1].start).toBe(after[1].subtask[0].end);
  expect([after[2].outcome, after[2].fail?.reason]).toEqual(['failed', 'Dropped after lift']);
  expect(after[3].outcome).toBe(before[3].outcome);

  say('\nReload the page: the edits are still there');
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await pickPack(page, SO101);
  await openRun(page, 0);
  await expect(page.locator('#rfail')).toHaveClass(/\bon\b/);
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', /^No grasp · /);
  say(`episode 0 after reload: Fail is selected, marker says "${await page.locator('#fmark').getAttribute('data-tip')}"`);
  await openRun(page, 1);
  await page.locator('#edit').click();
  await shot('b2-05-after-reload-episode-1-edit-table');
  await page.locator('#edit').click();
  await expect(page.locator('#rlist [data-f="failed"]')).toHaveText('Failed 2');

  say('\n## The dagger dataset: interventions are drawn as rescue segments');
  await pickPack(page, DAGGER);
  await openRun(page, 0);
  const lane = page.locator('#ldrive [data-tip]');
  say(`drive lane of run 0: ${JSON.stringify(await lane.evaluateAll((els) => els.map((el) => [el.className, (el as HTMLElement).dataset.tip])))}`);
  await expect(lane).toHaveCount(1);
  await expect(lane.first()).toHaveAttribute('data-tip', /^Rescue · /);
  await shot('b2-06-dagger-rescue-lane');

  say('\n## The Export panel prints the command for this pack');
  await pickPack(page, SO101);
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist [data-panel="export"]').click();
  const shown = await page.locator('#cmd-export').textContent();
  say(`Export panel: ${shown}`);
  expect(shown).toBe(`aftershock export --pack ${so101.id} --station ${STATION} --out ./dataset`);
  await shot('b2-07-export-panel');
  await finish('b2-browser.webm');

  say('\n## Export with the intervention column kept, and again with it dropped');
  const kept = path.join(OUT, 'b2-export-kept');
  const dropped = path.join(OUT, 'b2-export-dropped');
  for (const dir of [kept, dropped]) if (existsSync(dir)) rmSync(dir, { recursive: true });
  sh([cli, 'export', '--pack', so101.id, '--station', STATION, '--out', kept], { env });
  sh([cli, 'export', '--pack', so101.id, '--station', STATION, '--out', dropped, '--drop-intervention'], { env });
  const repo = `aftershock/pack-${so101.id.slice(0, 8)}`;

  say('\n## LeRobot loads both exports');
  sh([PYTHON, VERIFY, repo, kept], { env });
  sh([PYTHON, VERIFY, repo, dropped, '--no-intervention'], { env });

  say('\n## lerobot-train runs two steps on the kept export (CPU, batch 4)');
  const train = process.env.PROOF_TRAIN;
  if (!train) throw new Error('PROOF_TRAIN is not set');
  const out = path.join(OUT, 'b2-train-out');
  if (existsSync(out)) rmSync(out, { recursive: true });
  const log = sh(
    [
      train, `--dataset.repo_id=${repo}`, `--dataset.root=${kept}`, '--policy.type=smolvla', '--policy.load_vlm_weights=true', '--policy.device=cpu',
      '--policy.push_to_hub=false', '--batch_size=4', '--steps=2', '--log_freq=1', '--num_workers=0', '--save_checkpoint=false', '--trackio.enable=false', `--output_dir=${out}`,
    ],
    { env: { HF_HOME: process.env.PROOF_HF_HOME, HF_HUB_DISABLE_IMPLICIT_TOKEN: '1' } },
  );
  expect(log).toMatch(/step:2 /);
  expect(log).toContain('End of training');
  say('\nB2 proof complete.');
}

main().catch((error) => {
  say(`\nPROOF FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  process.exit(1);
});
