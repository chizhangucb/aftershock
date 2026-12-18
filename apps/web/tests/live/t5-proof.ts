// T5 live proof (SPEC B4, B5, B8), in a real browser, filmed, against the real app on real Postgres.
//
//   tsx tests/live/t5-proof.ts first <model> <steps>    imports 10 episodes of lerobot/svla_so101_pickplace, starts the job on the Train
//                                                       screen, runs the real `aftershock-runner train --once` (a real SmolVLA fine-tune
//                                                       on the CPU), follows the card to done, shows the lineage, loads the checkpoint,
//                                                       then in the same browser session drives ten replay runs on the Run screen.
//   tsx tests/live/t5-proof.ts second <model> <steps>   the same for a second model, without the import.
//
// A replay is a recording played back by `aftershock-runner drive --replay`. Its runs are marked REPLAY and their outcomes are set by the
// rule below. They are not rollouts of the model and say nothing about how it would do on a robot.
//
// THE OUTCOME RULE. Replay run k of a model plays recorded episode k (k = 0..9). It is marked Success when that model's own checkpoint has an
// open-loop action error on episode k at or below the threshold T, and Fail otherwise. The error is t5-episode-errors.py's: the mean absolute
// difference between the checkpoint's first predicted action and the recorded one over 8 evenly spread frames of the episode. T is the median
// of the first model's ten errors, written to outcome-rule.json before the second model exists. Runs 0, 3, 6 and 9 include one takeover of
// about a second (the runner's scripted correction), whatever their outcome, so that the set holds rescues.
//
// Needs AFTERSHOCK_URL, AFTERSHOCK_API_KEY, LIVE_GATE_PASSWORD, PROOF_DIR, PROOF_PYTHON (a python with aftershock-logger, aftershock-runner
// and lerobot with SmolVLA), PROOF_HUB (the directory holding lerobot__svla_so101_pickplace as downloaded from the Hub) and HF_HOME.
import { expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OUT, appHeaders, PYTHON, URL_, browse, say, sh, start, startTranscript, type Session } from './proof';

const REPO = 'lerobot/svla_so101_pickplace';
const DATASET = path.join(process.env.PROOF_HUB ?? '', REPO.replace('/', '__'));
const HOME = path.join(OUT, 'home');
const bin = (name: string) => path.join(path.dirname(PYTHON), name);
const env = { AFTERSHOCK_HOME: HOME, HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_TOKEN: undefined };
const RULE_FILE = path.join(OUT, 'outcome-rule.json');
const RUNS = 10;
const TAKEOVER_RUNS = [0, 3, 6, 9];

const [stage, MODEL, STEPS] = [process.argv[2], process.argv[3], Number(process.argv[4])];
if (!['first', 'second'].includes(stage) || !MODEL || !(STEPS > 0)) throw new Error('usage: t5-proof.ts first|second <model name> <steps>');
const tag = stage === 'first' ? 'm1' : 'm2';

const saved = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.dataset.sync !== 'saving'), { timeout: 20_000 }).toBe(true);
const json = async <T>(page: Page, pathname: string) => (await (await page.request.get(pathname, { headers: appHeaders(pathname) })).json()) as T;
interface Job {
  id: string;
  model: string;
  state: string;
  steps: number;
  batchSize: number;
  checkpoint: { uri: string; sizeBytes: number } | null;
  valActionError: number | null;
  secondsPerStep: number | null;
  lineage: object;
  options: object;
  estimates: object;
  recipe: string;
  data: string;
  progress: object;
  runner: object | null;
}
const jobOf = async (page: Page, model: string) => (await json<{ jobs: Job[] }>(page, '/api/train/jobs')).jobs.find((j) => j.model === model);

/** Ticks the imported pack and nothing else, so the job trains on the ten real episodes only. */
async function pickImported(page: Page) {
  for (const kind of ['teleop', 'rec']) {
    await page.locator(`[data-open="${kind}"]`).click();
    const rows = page.locator('.dsrc').nth(kind === 'teleop' ? 0 : 1).locator('.dpack');
    for (let i = 0; i < (await rows.count()); i++) {
      const row = rows.nth(i);
      const box = row.locator('input[type="checkbox"]');
      if (await box.isDisabled()) continue;
      const wanted = ((await row.locator('label').textContent()) ?? '').includes(REPO);
      const mixed = (await box.getAttribute('data-mixed')) === '1';
      if (mixed || (await box.isChecked()) !== wanted) {
        await box.click();
        if ((await box.isChecked()) !== wanted) await box.click();
      }
    }
    await saved(page);
  }
}

async function trainOnScreen(session: Session, model: string, steps: number) {
  const { page } = session;
  await page.goto('about:blank');
  await page.goto('/#train');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await pickImported(page);
  await page.locator('#tbase').selectOption({ label: 'SmolVLA · base' });
  await page.locator('[data-m="full"]').click();
  await page.locator('#topts summary').click();
  await page.locator('[data-opt="steps"]').fill(String(steps));
  await page.locator('[data-opt="batchSize"]').fill('4');
  await page.locator('#tname').fill(model);
  await expect(page.locator('[data-est="kept"] b')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-est="time"] dd')).toContainText('batch size 4', { timeout: 20_000 }).catch(() => {});
  say(`Train screen before the job. Recipe line: "${await page.locator('#trec').textContent()}". Output row: "${await page.locator('#tsum').textContent()}".`);
  say(`Estimate row: "${await page.locator('#testsum').textContent()}"`);
  for (const line of await page.locator('#test > div').all()) say(`  ${((await line.innerText()) ?? '').replace(/\s*\n\s*/g, ' | ')}`);
  await page.locator('#topts').scrollIntoViewIfNeeded();
  await session.shot(`${tag}-01-train-estimate-and-options`);

  await page.locator('#create').click();
  await saved(page);
  const card = page.locator(`#made .jcard[data-model="${model}"] .jbody`);
  await expect(card).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 });
  await card.scrollIntoViewIfNeeded();
  say(`Train pressed. The card of ${model}: ${(await card.innerText()).replace(/\s*\n\s*/g, ' | ').replace(URL_, '<this app>')}`);
  await session.shot(`${tag}-02-card-waiting-for-a-runner`);
  const created = (await jobOf(page, model))!;
  writeFileSync(path.join(OUT, `${tag}-job-created.json`), JSON.stringify(created, null, 1));
  say(`POST /api/train/jobs made job ${created.id}: steps ${created.steps}, batch ${created.batchSize}, recipe "${created.recipe}", data "${created.data}", options ${JSON.stringify(created.options)}`);

  say('\nStarting the real runner: aftershock-runner train --once (real lerobot-train on the CPU).');
  const runner = start([bin('aftershock-runner'), 'train', '--once', '--name', 'proof-runner'], { env });
  const seen: string[] = ['waiting'];
  const began = Date.now();
  let shotAtHalf = false;
  for (;;) {
    const phase = (await card.getAttribute('data-phase')) ?? '';
    if (phase !== seen.at(-1)) {
      seen.push(phase);
      const line = (await card.innerText()).replace(/\s*\n\s*/g, ' | ').slice(0, 600);
      say(`[${Math.round((Date.now() - began) / 1000)} s] card: ${phase}: ${line}`);
      await card.scrollIntoViewIfNeeded();
      await session.shot(`${tag}-03-card-${seen.length - 1}-${phase}`);
    }
    if (phase === 'training' && !shotAtHalf) {
      const now = Number(await card.getByRole('progressbar').getAttribute('aria-valuenow').catch(() => '0'));
      if (now >= steps / 2 && (await card.locator('.jloss').count())) {
        shotAtHalf = true;
        say(`[${Math.round((Date.now() - began) / 1000)} s] card while training: ${(await card.locator('p').first().innerText()).trim()} ; ${(await card.locator('.jloss figcaption').innerText()).trim()}`);
        await session.shot(`${tag}-04-card-training-with-loss-curve`);
      }
    }
    if (phase === 'done' || phase === 'failed' || phase === 'cancelled') break;
    if (Date.now() - began > 50 * 60_000) throw new Error('the job did not finish within 50 minutes');
    await page.waitForTimeout(1000);
  }
  const code = await runner.done;
  writeFileSync(path.join(OUT, `${tag}-runner.log`), runner.lines.join('\n') + '\n');
  say(`The runner exited with ${code}. Its last lines:\n${runner.lines.slice(-6).map((l) => '  ' + l.slice(0, 400)).join('\n')}`);
  say(`States the card went through: ${seen.join(' -> ')}`);
  if (seen.at(-1) !== 'done') throw new Error(`the job ended ${seen.at(-1)}`);
  await expect(page.locator(`#made .jcard[data-model="${model}"] .done`)).toContainText(`✓ Trained ${model}`);
  say(`Card when done:\n${(await card.innerText()).split('\n').filter(Boolean).map((l) => '  ' + l).join('\n')}`);
  await session.shot(`${tag}-05-card-done`);
  const job = (await jobOf(page, model))!;
  writeFileSync(path.join(OUT, `${tag}-job-done.json`), JSON.stringify(await json(page, `/api/train/jobs/${job.id}`), null, 1));
  say(`GET /api/train/jobs/${job.id}: state ${job.state}, checkpoint ${job.checkpoint?.uri} (${job.checkpoint?.sizeBytes} bytes), valActionError ${job.valActionError}, secondsPerStep ${job.secondsPerStep}`);
  say(`lineage: ${JSON.stringify(job.lineage)}`);

  // The model on Run and on Results.
  await page.locator('nav a[href="#run"]').click();
  say(`Run's Model select, first option: "${await page.locator('#model option').first().textContent()}"`);
  await page.locator('nav a[href="#results"]').click();
  await page.locator('#xlist .xpack', { hasText: model }).first().locator('button').first().click();
  await expect(page.locator('#xstage .rhead')).toContainText(model);
  if (!(await page.locator('#rcpt').count())) await page.locator('#rbtn').click();
  await expect(page.locator('#rlineage')).toContainText('Round 1, trained from SmolVLA.');
  say(`Results, ${model}: "${(await page.locator('#xstage .rhead').innerText()).replace(/\s*\n\s*/g, ' | ')}". Receipt lineage:\n${(await page.locator('#rlineage').innerText()).split('\n').filter(Boolean).map((l) => '  ' + l).join('\n')}`);
  await page.locator('#rlineage').scrollIntoViewIfNeeded();
  await session.shot(`${tag}-06-results-not-run-yet-with-lineage`);

  say('\nLoading the checkpoint the way lerobot-rollout does, and running one inference on a real frame:');
  sh([PYTHON, path.resolve(__dirname, '../../../../packages/runner-py/examples/load_checkpoint.py'), '--checkpoint', job.checkpoint!.uri, '--dataset', DATASET], { env });
  return job;
}

/** The per-episode open-loop errors of a checkpoint, and from them the outcome each replay run gets. */
function outcomes(job: Job): { errors: Record<string, number>; threshold: number; success: boolean[] } {
  say(`\nThe outcome rule for ${job.model}: its open-loop action error on each recorded episode 0 to ${RUNS - 1}.`);
  const printed = sh([PYTHON, path.resolve(__dirname, 't5-episode-errors.py'), '--checkpoint', job.checkpoint!.uri, '--dataset', DATASET, '--repo-id', REPO, '--episodes', `0-${RUNS - 1}`], { env });
  const { episodes: errors } = JSON.parse(printed.split('\n').findLast((line) => line.startsWith('{"episodes"'))!) as { episodes: Record<string, number> };
  const rule = existsSync(RULE_FILE) ? (JSON.parse(readFileSync(RULE_FILE, 'utf8')) as { threshold: number; models: Record<string, object> }) : null;
  let threshold = rule?.threshold;
  if (threshold === undefined) {
    const sorted = Object.values(errors).sort((a, b) => a - b);
    threshold = (sorted[RUNS / 2 - 1] + sorted[RUNS / 2]) / 2;
  }
  const success = Array.from({ length: RUNS }, (_, k) => errors[String(k)] <= threshold!);
  const models = { ...(rule?.models ?? {}), [job.model]: { checkpoint: job.checkpoint!.uri, errors, success } };
  writeFileSync(RULE_FILE, JSON.stringify({ rule: 'success when the model\'s open-loop action error on the replayed episode is at or below the threshold', threshold, threshold_from: rule ? 'the first model (kept)' : `the median of the ten errors of ${job.model}`, takeover_runs: TAKEOVER_RUNS, models }, null, 1));
  say(`Threshold T = ${threshold} (${rule ? 'kept from the first model' : 'the median of these ten errors'}). Outcomes by the rule: ${success.map((s, k) => `${k}:${s ? 'success' : 'fail'}`).join(' ')}`);
  return { errors, threshold, success };
}

async function driveReplays(session: Session, job: Job, success: boolean[]) {
  const { page } = session;
  say(`\nStarting the runner in replay mode: aftershock-runner drive --origin ${URL_} --station so101-01 --replay <${REPO}> --replay-camera up=top`);
  const runner = start([bin('aftershock-runner'), 'drive', '--origin', URL_, '--station', 'so101-01', '--replay', DATASET, '--replay-camera', 'up=top', '--root', path.join(OUT, `${tag}-drive-root`)], { env });
  const printed = () => runner.lines.join('\n');
  await expect.poll(() => /Session token:\s+\S+/.test(printed()), { timeout: 120_000 }).toBe(true);
  const address = /Runner address: (\S+)/.exec(printed())![1];
  const token = /Session token:\s+(\S+)/.exec(printed())![1];
  const hide = (text: string) => text.replaceAll(token, '<session token>');
  say(runner.lines.filter((l) => /REPLAY|Runner address|Session token|Paste/.test(l)).map((l) => '  ' + hide(l)).join('\n'));
  const status = async () => (await (await fetch(`${address}/status`, { headers: { authorization: `Bearer ${token}` } })).json()) as { state: string; jump_threshold_deg: number; episode?: { id: string | null; t_frames: number; source_ref: string; corrections: { start_frame: number; end_frame: number; jump_deg: number; flagged: boolean }[] }; upload?: object };

  try {
    await page.goto('about:blank');
    await page.goto('/#run');
    await page.locator('html[data-mode]').waitFor({ state: 'attached' });
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    await session.shot(`${tag}-10-run-no-runner`);
    await page.locator('#rconn').click();
    await page.locator('#raddr').fill(address);
    await page.locator('#rtoken').fill(token);
    await session.shot(`${tag}-11-runner-dialog`);
    await page.locator('#rconnect').click();
    await expect(page.locator('#rstate')).toContainText('Connected. REPLAY');
    say(`Run screen, runner dialog: "${await page.locator('#rstate').textContent()}"`);
    await session.shot(`${tag}-12-runner-dialog-connected`);
    await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
    await page.locator('#model').selectOption(job.model);
    await expect(page.locator('#lreplay')).toHaveText('REPLAY');
    await session.shot(`${tag}-13-run-replay-connected`);

    const rows: object[] = [];
    for (let k = 0; k < RUNS; k++) {
      const first = k === 0;
      await page.locator('#lrun').click();
      await expect(page.locator('#lpill')).toHaveText('Policy');
      await expect.poll(async () => (await status()).episode?.t_frames ?? 0, { timeout: 30_000 }).toBeGreaterThanOrEqual(60);
      const source = (await status()).episode!.source_ref;
      const episode = Number(/#(\d+)/.exec(source)![1]);
      if (episode !== k) throw new Error(`run ${k} replays episode ${episode}`);
      if (first) {
        say(`Run pressed. Count line: "${await page.locator('#lcount').textContent()}". Runner source_ref: "${source}"`);
        await session.shot(`${tag}-14-run-policy-driving`);
        await page.locator('#lpause').click();
        await expect(page.locator('#lpill')).toHaveText('Paused');
        await session.shot(`${tag}-15-run-paused`);
        await page.locator('#lpause').click();
        await expect(page.locator('#lpill')).toHaveText('Policy');
      }
      if (TAKEOVER_RUNS.includes(k)) {
        await page.evaluate(() => {
          const kept = ((window as unknown as { shown: string[] }).shown = [] as string[]);
          new MutationObserver(() => {
            const line = document.getElementById('lsyncline')?.textContent;
            if (line && kept.at(-1) !== line) kept.push(line);
          }).observe(document.getElementById('v-run')!, { subtree: true, childList: true, characterData: true });
        });
        await page.locator('#ltake').click();
        if (first) await session.shot(`${tag}-16-run-take-over-syncing`).catch(() => {});
        await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 30_000 });
        const lines = await page.evaluate(() => (window as unknown as { shown: string[] }).shown);
        if (first) {
          say(`Take over pressed. Sync lines the screen showed, in order: ${lines.map((l) => `"${l}"`).join(', ')}`);
          await page.waitForTimeout(500);
          await session.shot(`${tag}-17-run-human-driving`);
        }
        await page.waitForTimeout(1000);
        await page.locator('#ltake').click();
        await expect(page.locator('#lpill')).toHaveText('Policy');
        if (first) await session.shot(`${tag}-18-run-handed-back`);
        await page.waitForTimeout(700);
      } else {
        await page.waitForTimeout(700);
      }
      await page.locator('#lrun').click();
      await expect(page.locator('#lok')).toBeVisible();
      if (first) await session.shot(`${tag}-19-run-stopped-mark-it`);
      await page.locator(success[k] ? '#lok' : '#lfail').click();
      await expect(page.locator('#lcount')).toContainText('it is in Review', { timeout: 120_000 });
      const ended = await status();
      rows.push({ run: k, episode, source_ref: source, marked: success[k] ? 'success' : 'failure', takeover: TAKEOVER_RUNS.includes(k), frames: ended.episode!.t_frames, corrections: ended.episode!.corrections, episode_id: ended.episode!.id });
      say(`replay run ${k}: episode ${episode}, ${ended.episode!.t_frames} frames, takeover ${TAKEOVER_RUNS.includes(k) ? 'yes' : 'no'}, marked ${success[k] ? 'Success' : 'Fail'} by the rule. Count line: "${await page.locator('#lcount').textContent()}"`);
      if (first) {
        await session.shot(`${tag}-20-run-saved-and-uploaded`);
        await page.locator('#lopen').click();
        await expect(page.locator('#rtags [data-tag="replay"]')).toHaveText('REPLAY');
        await expect(page.locator('#ldrive .sg.e')).toHaveCount(1);
        await page.locator('#info').click();
        say(`Opened in Review. Tags: "${(await page.locator('#rtags').innerText()).replace(/\s+/g, ' ')}". Source: "${await page.locator('#rsource').textContent()}". Jump: "${await page.locator('[data-jump="0"]').textContent()}"`);
        await session.shot(`${tag}-21-review-replay-run-with-drawer`);
        await page.locator('#edit').click();
        await expect(page.locator('#rsplit')).toBeVisible();
        say(`Segment editor, rescue rows: ${(await page.locator('#rsplit').innerText()).replace(/\s*\n\s*/g, ' | ')}`);
        await page.locator('#rsplit').scrollIntoViewIfNeeded();
        await session.shot(`${tag}-22-review-recovery-and-correction-rows`);
        await page.locator('#edit').click();
        await page.locator('nav a[href="#run"]').click();
      }
    }
    writeFileSync(path.join(OUT, `${tag}-replay-runs.json`), JSON.stringify(rows, null, 1));

    await page.locator('nav a[href="#results"]').click();
    await page.locator('#xlist .xpack', { hasText: job.model }).first().locator('button').first().click();
    await expect(page.locator('#xreplay')).toBeVisible();
    say(`Results, ${job.model}: "${(await page.locator('#xstage .xbig').innerText()).replace(/\s*\n\s*/g, ' ')}". ${await page.locator('#xreplay').textContent()}`);
    await session.shot(`${tag}-23-results-replay-runs-labeled`);
  } finally {
    runner.child.kill('SIGTERM');
    await runner.done;
    writeFileSync(path.join(OUT, `${tag}-drive-runner.log`), hide(runner.lines.join('\n')) + '\n');
  }
}

async function main() {
  startTranscript(`${tag}-transcript.txt`, `T5 live proof, ${stage} model ${MODEL} (${STEPS} steps): Train screen, real runner, real SmolVLA fine-tune on the CPU, then replay runs on the Run screen`);
  sh(['git', 'rev-parse', 'HEAD']);
  if (stage === 'first') {
    say('Importing ten episodes of a public SO-101 dataset from the Hugging Face Hub through the SDK:');
    sh([bin('aftershock'), 'import-hub', REPO, '--station', 'so101-01', '--episodes', '0-9', '--local', DATASET, '--root', path.join(OUT, 'import')], { env });
  }
  const session = await browse();
  try {
    const job = await trainOnScreen(session, MODEL, STEPS);
    const { success } = outcomes(job);
    await driveReplays(session, job, success);
  } finally {
    await session.finish(`${tag}-film.webm`);
  }
  say('\nDone.');
}

main().catch((error) => {
  say(`FAILED: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
