// T6 live proof (SPEC B6, B14): the two-model comparison of the T5 replay runs on Results, checked against an independent
// computation; then an A/B session on Run against the real runner in replay mode, its pairs on Results, and the exported report.
//
// The app is the real one (`next start`, real Postgres, the fs file store) on a copy of the T5 proof database. The browser is a
// real Chromium, filmed. The runner is the real `aftershock-runner drive --replay`: a recording played back, not a robot.
//
// The outcome of each A/B run is a label set by the rule T5 wrote down before any run existed (outcome-rule.json): the run of a
// model on recorded episode k is a Success when that model's open-loop action error on episode k is at or below the threshold,
// and a Fail otherwise. Which episode a run played is read from the runner's source_ref, not assumed.
//
// Needs AFTERSHOCK_URL, AFTERSHOCK_API_KEY, LIVE_GATE_PASSWORD, PROOF_DIR, PROOF_PYTHON (a python with aftershock-runner),
// PROOF_HUB (the directory holding lerobot__svla_so101_pickplace), PROOF_DB (the app's database), CHECK_PYTHON (a python with
// scipy, statsmodels, numpy, psycopg2 and pypdf) and PROOF_RULE (T5's outcome-rule.json).
import { expect, type Page } from '@playwright/test';
import { abSchedule } from '@aftershock/stats';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ApiAbSession } from '../../lib/contract';
import { OUT, appHeaders, PYTHON, URL_, browse, say, sh, start, startTranscript, type Session } from './proof';

const A = 'smolvla-pick-r1';
const B = 'smolvla-pick-s30';
const PAIRS = 3;
const SEED = 20261113;
const REPO = 'lerobot/svla_so101_pickplace';
const DATASET = path.join(process.env.PROOF_HUB ?? '', REPO.replace('/', '__'));
const CHECK = [process.env.CHECK_PYTHON ?? '', path.resolve(__dirname, 't6-check.py'), '--db', process.env.PROOF_DB ?? '', '--a', A, '--b', B];
const rule = JSON.parse(readFileSync(process.env.PROOF_RULE ?? '', 'utf8')) as { threshold: number; models: Record<string, { errors: Record<string, number> }> };
const bin = (name: string) => path.join(path.dirname(PYTHON), name);

// Sent to the page as source: tsx would wrap a named function inside it in a helper the page does not have.
const READ_PANEL = `[...document.querySelectorAll('#xpanel [data-block]')].flatMap((block) => {
  const text = (node) => (node?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  if (block.matches('table')) return [text(block.querySelector('caption')), ...[...block.querySelectorAll('tr')].map((row) => [...row.children].map(text).join(' | '))];
  return block.matches('.xrow') ? [text(block.querySelector('.xlab')) + ': ' + text(block.querySelector('.xval'))] : [text(block)];
})`;
const lines = (page: Page) => page.evaluate(READ_PANEL) as Promise<string[]>;

async function openResults(page: Page, model: string) {
  await page.goto('about:blank');
  await page.goto('/#results');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await page.locator('.xpack', { hasText: model }).first().locator('.xhead').click();
  await expect(page.locator('#xstage .rhead b')).toHaveText(model);
}

/** Reads every tab of both models off the screen, with the comparison of A against B. */
async function readScreen(session: Session, tag: string): Promise<Record<string, string[]>> {
  const { page } = session;
  const screen: Record<string, string[]> = {};
  for (const model of [B, A]) {
    await openResults(page, model);
    say(`\nResults, ${model}. Header: "${(await page.locator('#xstage .rhead').textContent())?.replace(/\s+/g, ' ')}". List row: "${(await page.locator('.xpack.on').textContent())?.replace(/\s+/g, ' ')}"`);
    say(`Success rate card: "${(await page.locator('#xstage > .xcard').first().textContent())?.replace(/\s+/g, ' ')}"`);
    for (const [id, name] of [['outcomes', 'Outcomes'], ['progress', 'Progress'], ['rescues', 'Rescues'], ['failures', 'Failures']] as const) {
      await page.locator(`#xtab-${id}`).click();
      screen[`${model} / ${name}`] = await lines(page);
      say(`  ${name}:\n${screen[`${model} / ${name}`].map((l) => '    ' + l).join('\n')}`);
      if (model === A) {
        await page.locator('#xmore').scrollIntoViewIfNeeded();
        await session.shot(`${tag}-results-${A}-${id}`);
      }
    }
  }
  await page.locator('#xtab-compare').click();
  await page.locator('#xcmp').selectOption({ label: (await page.locator('#xcmp option', { hasText: B }).first().textContent())! });
  screen.Compare = await lines(page);
  say(`  Compare, A = ${A}, B = ${B}:\n${screen.Compare.map((l) => '    ' + l).join('\n')}`);
  await session.shot(`${tag}-results-compare-${A}-against-${B}`);
  await page.locator('#xtab-ab').click();
  screen['A/B'] = await lines(page);
  say(`  A/B:\n${screen['A/B'].map((l) => '    ' + l).join('\n')}`);
  await session.shot(`${tag}-results-ab`);
  return screen;
}

async function abOnRun(session: Session) {
  const { page } = session;
  const env = { AFTERSHOCK_HOME: path.join(OUT, 'home') };
  say(`\nStarting the runner in replay mode: aftershock-runner drive --origin ${URL_} --station so101-01 --replay <${REPO}> --replay-camera up=top`);
  const runner = start([bin('aftershock-runner'), 'drive', '--origin', URL_, '--station', 'so101-01', '--replay', DATASET, '--replay-camera', 'up=top', '--root', path.join(OUT, 'drive-root')], { env });
  const printed = () => runner.lines.join('\n');
  await expect.poll(() => /Session token:\s+\S+/.test(printed()), { timeout: 120_000 }).toBe(true);
  const address = /Runner address: (\S+)/.exec(printed())![1];
  const token = /Session token:\s+(\S+)/.exec(printed())![1];
  const hide = (text: string) => text.replaceAll(token, '<session token>');
  const status = async () => (await (await fetch(`${address}/status`, { headers: { authorization: `Bearer ${token}` } })).json()) as { state: string; episode?: { t_frames: number; source_ref: string } };
  const sessions = async () => ((await (await page.request.get('/api/ab/sessions', { headers: appHeaders('/api/ab/sessions') })).json()) as { sessions: ApiAbSession[] }).sessions;
  const rows: object[] = [];
  try {
    await page.goto('about:blank');
    await page.goto('/#run');
    await page.locator('html[data-mode]').waitFor({ state: 'attached' });
    await page.locator('#rconn').click();
    await page.locator('#raddr').fill(address);
    await page.locator('#rtoken').fill(token);
    await page.locator('#rconnect').click();
    await expect(page.locator('#rstate')).toContainText('Connected. REPLAY');
    await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();

    await page.locator('#model').selectOption('__ab');
    await page.locator('#abamodel').selectOption(A);
    await page.locator('#abbmodel').selectOption(B);
    await page.locator('#abpairs').fill(String(PAIRS));
    await page.locator('#abseed').fill(String(SEED));
    await page.locator('#abeval').fill('T6 proof script');
    await page.locator('#ablight').fill('replay, no scene to light');
    await session.shot('20-run-ab-dialog');
    await page.locator('#abstart').click();
    await expect(page.locator('#abline')).toBeVisible();

    const drawn = abSchedule({ seed: SEED, pairs: PAIRS });
    const [made] = await sessions();
    say(`\nA/B session started on the Run screen: seed ${made.seed}, ${made.pairs} pairs. Order the server stored: ${made.order.join(', ')}. Order abSchedule draws from the same seed here: ${drawn.ok ? drawn.value.order.join(', ') : drawn.detail}.`);
    if (!drawn.ok || drawn.value.order.join() !== made.order.join()) throw new Error('the stored order is not the seeded one');
    say(`Session line under the row: "${await page.locator('#absum').textContent()}"`);
    await session.shot('21-run-ab-blind-first-run');

    for (const slot of made.slots) {
      const model = slot.arm === 'A' ? A : B;
      const blind = `A/B · pair ${slot.pair + 1} of ${PAIRS} · run ${slot.position + 1} of 2`;
      await expect(page.locator('#abline b')).toHaveText(blind, { timeout: 120_000 });
      await expect(page.locator('#lrun')).toBeEnabled({ timeout: 120_000 });
      // What a person can read: the Model list is hidden while a session is open, and hidden text is not in innerText.
      const shown = `${await page.locator('#v-run .tool').innerText()} ${await page.locator('#v-run .row').innerText()}`;
      if (shown.includes('smolvla')) throw new Error(`a model name shows before the pair is marked: ${shown}`);
      if (slot.position === 1) {
        await expect(page.locator('#abphoto')).toBeVisible();
        if (slot.pair === 0) await session.shot('22-run-ab-photo-of-the-first-run-over-the-camera');
      }
      await page.locator('#lrun').click();
      await expect(page.locator('#lpill')).toHaveText('Policy', { timeout: 30_000 });
      await expect.poll(async () => (await status()).episode?.t_frames ?? 0, { timeout: 30_000 }).toBeGreaterThan(45);
      const running = await status();
      const episode = Number(/#(\d+)/.exec(running.episode!.source_ref)![1]);
      const error = rule.models[model].errors[String(episode)];
      const success = error <= rule.threshold;
      const count = await page.locator('#lcount').textContent();
      await page.locator('#lrun').click();
      await page.locator(success ? '#lok' : '#lfail').click();
      await expect(page.locator('#lcount')).toContainText('it is in Review', { timeout: 120_000 });
      rows.push({ pair: slot.pair + 1, position: slot.position + 1, arm: slot.arm, model, episode, source_ref: running.episode!.source_ref, error, threshold: rule.threshold, marked: success ? 'success' : 'failure' });
      say(`Pair ${slot.pair + 1}, run ${slot.position + 1}: the screen said "${blind}" and "${count}". The runner played ${running.episode!.source_ref}. It ran ${model} (arm ${slot.arm}); error ${error} against T ${rule.threshold}: marked ${success ? 'Success' : 'Fail'}.`);
      if (slot.position === 1) {
        await expect(page.locator('#absum')).toContainText(`Pair ${slot.pair + 1}:`, { timeout: 120_000 });
        say(`  Named now that both are marked: "${(await page.locator('#absum p', { hasText: `Pair ${slot.pair + 1}:` }).textContent())}"`);
        if (slot.pair === 0) await session.shot('23-run-ab-pair-named-after-both-marked');
      }
    }
    await expect(page.locator('#abdone')).toBeVisible({ timeout: 120_000 });
    await session.shot('24-run-ab-finished');
    const [done] = await sessions();
    say(`\nThe session as the server holds it: ended ${done.ended}; slots ${JSON.stringify(done.slots.map((x) => ({ pair: x.pair + 1, run: x.position + 1, arm: x.arm, outcome: x.outcome, run_number: x.runIndex, replay: x.replay, photo: x.hasPhoto })))}`);
    writeFileSync(path.join(OUT, 'ab-runs.json'), JSON.stringify({ seed: SEED, pairs: PAIRS, order: done.order, rows }, null, 1));
  } finally {
    runner.child.kill('SIGTERM');
    await runner.done;
    writeFileSync(path.join(OUT, 'drive-runner.log'), hide(printed()) + '\n');
  }
}

async function main() {
  startTranscript('transcript.txt', `T6 live proof: ${A} against ${B} on Results, an A/B session on Run in replay, and the exported report`);
  sh(['git', 'rev-parse', 'HEAD']);
  const session = await browse();
  try {
    const before = await readScreen(session, '10');
    writeFileSync(path.join(OUT, 'screen-before-ab.json'), JSON.stringify(before, null, 1));
    say('\nThe same numbers computed from the stored rows with scipy, statsmodels and numpy (t6-check.py shares no code with the app):');
    sh([...CHECK, '--screen', path.join(OUT, 'screen-before-ab.json')]);

    await abOnRun(session);

    const after = await readScreen(session, '30');
    writeFileSync(path.join(OUT, 'screen-after-ab.json'), JSON.stringify(after, null, 1));
    const [download] = await Promise.all([session.page.waitForEvent('download'), session.page.locator('#xexport').click()]);
    await download.saveAs(path.join(OUT, 'report.pdf'));
    say(`\nExported report: ${download.suggestedFilename()}, saved as report.pdf`);
    say('The pairs and the paired result computed from the stored rows, and the report read back with pypdf:');
    sh([...CHECK, '--screen', path.join(OUT, 'screen-after-ab.json'), '--ab', '--pdf', path.join(OUT, 'report.pdf')]);
  } finally {
    await session.finish('film.webm');
  }
  say('\nDone.');
}

main().catch((error) => {
  say(`FAILED: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
