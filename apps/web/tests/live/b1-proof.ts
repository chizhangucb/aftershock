// B1 live proof. Real SO-101 episodes from the Hugging Face Hub go through aftershock.Logger (installed from the wheel)
// into the running app, while a real browser watches. Nothing here stands in for the SDK, the server, the store or the browser.
//
// Needs: the app running (pnpm --filter @aftershock/web live, with LIVE_GATE_PASSWORD set), AFTERSHOCK_URL, AFTERSHOCK_API_KEY,
// LIVE_GATE_PASSWORD, PROOF_DIR (where transcript, screenshots and film go), PROOF_PYTHON (clean venv with the wheel),
// and optionally PROOF_HUB_LOCAL (a directory that already holds lerobot/svla_so101_pickplace).
// The venv needs no pip: one made by `uv venv` and filled with `uv pip install --python <PROOF_PYTHON> <wheel>` will do.
// Against a Vercel preview behind Deployment Protection, also set VERCEL_AUTOMATION_BYPASS_SECRET (the project's Protection Bypass for
// Automation secret). The browser, the api() helper and the Python logger then send it to the app's own origin and nowhere else.
import { expect } from '@playwright/test';
import path from 'node:path';
import { loggedPuts, mustFileOf } from './upload-lines';
import { rmSync } from 'node:fs';
import { OUT, PYTHON, REPLAY, STATION, api, browse, run, runIds, runsSince, say, sh, start, startTranscript, type V1Run } from './proof';

const GREEN = '✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.';
const HOME = path.join(OUT, 'b1-home');
/** The model a run gets when the logger names none. Its pack of today is shared with whoever logged before this proof. */
const MODEL = 'your software';
const local = process.env.PROOF_HUB_LOCAL ? ['--local', process.env.PROOF_HUB_LOCAL] : [];
const replay = (plan: string[], more: string[] = []) => [PYTHON, REPLAY, ...local, '--station', STATION, ...more, '--plan', ...plan];
const loggerEnv = { AFTERSHOCK_HOME: HOME };

async function main() {
  startTranscript('b1-transcript.txt', 'B1 live proof: Logger SDK from the wheel, real SO-101 episodes, real app, real browser');
  // The logger's own folder of an earlier proof in the same PROOF_DIR would bring its episodes into this one's outbox.
  rmSync(HOME, { recursive: true, force: true });
  const known = await runIds(MODEL);
  say(`The server already holds ${known.size} runs of "${MODEL}"; this proof counts the ones it adds.`);
  sh([PYTHON, '-c', 'import aftershock, sys; print(aftershock.__file__); print(sys.version)'], { cwd: OUT });
  sh([PYTHON, '-c', 'from importlib.metadata import distribution as d; x = d("aftershock-logger"); print(x.metadata["Name"], x.version); print(x.locate_file(""))'], { cwd: OUT });

  const { page, shot, finish } = await browse();
  await page.goto('/?log#station');
  await page.locator('html[data-mode="log"]').waitFor({ state: 'attached' });
  await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
  await page.locator('#logbtn').click();
  const line = page.locator('#lcheck');
  // What it says now is whatever episode came last before this proof, on a database others log to. The proof turns it red twice and green again below.
  await expect(line).toHaveText(/^[✓✗] /);
  say(`Check line before any episode of this proof: "${await line.textContent()}"`);
  await shot('b1-01-check-seeded');

  say('\n## (b) An episode without policy_action turns the Check line red');
  sh(replay(['0:success:no-policy-action']), { env: loggerEnv });
  await expect(line).toHaveText('✗ Last episode: The episode has no policy action.', { timeout: 30_000 });
  await expect(line).toHaveAttribute('data-check', 'bad');
  say(`Check line: "${await line.textContent()}" color ${await line.evaluate((el) => getComputedStyle(el).color)}`);
  await shot('b1-02-check-red-no-policy-action');

  say('\n## (b) An episode with an unstable frame rate turns it red with that reason');
  sh(replay(['1:success:unstable-fps']), { env: loggerEnv });
  await expect(line).toHaveText(/^✗ Last episode: The frame rate was not stable: it ran between [\d.]+ and [\d.]+ fps at a nominal 30\.$/, { timeout: 30_000 });
  say(`Check line: "${await line.textContent()}"`);
  await shot('b1-03-check-red-unstable-fps');

  say('\n## (d) Runs arrive on Run in Watch mode without a reload; (a) three episodes: all policy, a takeover, a failure');
  await page.locator('nav a[href="#run"]').click();
  await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
  say(`Run before: pill "${await page.locator('#lpill').textContent()}", counter "${await page.locator('#lcount').textContent()}"`);
  await shot('b1-04-run-waiting');
  const session = start(replay(['0:success', '1:success:human=100-160', '2:failure:human=170-']), { env: loggerEnv });
  const seen: string[] = [];
  for (const [i, pill] of ['Logged · success', 'Logged · success, with help', 'Logged · failed, rescued'].entries()) {
    await expect(page.locator('#lpill')).toHaveText(pill, { timeout: 90_000 });
    seen.push(`pill "${pill}", counter "${await page.locator('#lcount').textContent()}"`);
    await shot(`b1-05-run-arrival-${i + 1}`);
    await expect(page.locator('#lpill')).toHaveText('Waiting for a run', { timeout: 10_000 });
  }
  expect(await session.done).toBe(0);
  say(session.lines.join('\n') + '\n[exit 0]\n');
  say(seen.map((s, i) => `Run arrival ${i + 1}: ${s}`).join('\n'));
  expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark), 'the page was never reloaded').toBe(1);
  say('window.mark is still 1: the page was not reloaded since it opened.');

  say('\n## (b) The last episode has every field: the Check line is green again');
  await page.locator('nav a[href="#station"]').click();
  await page.locator('#logbtn').click();
  await expect(line).toHaveText(GREEN, { timeout: 30_000 });
  await expect(line).toHaveAttribute('data-check', 'ok');
  say(`Check line: "${await line.textContent()}" color ${await line.evaluate((el) => getComputedStyle(el).color)}`);
  await shot('b1-06-check-green');
  sh([path.join(path.dirname(PYTHON), 'aftershock'), 'check', '--station', STATION]);

  say('\n## (a) What the server holds: the pack and its runs, read with the API key');
  const mine = await runsSince(MODEL, known);
  expect(mine.packs.length, 'the five episodes went into one pack').toBe(1);
  const runs = await Promise.all(mine.runs.map((r) => run(r.id)));
  for (const r of runs) {
    say(`run ${r.index}: ${r.frames} frames, outcome ${r.outcome} (logger said ${r.episode_outcome}), task "${r.task}", drive ${JSON.stringify(r.drive)}, subtasks ${r.subtask.map((s) => s.label).join('/')}${r.fail ? `, failure at frame ${r.fail.frame} (${r.fail.reason})` : ''}`);
  }
  expect(runs.map((r) => r.outcome)).toEqual(['autonomous_success', 'autonomous_success', 'autonomous_success', 'completed_with_help', 'failed']);
  // SPEC B16: the stretch a person drove is recovery up to the first subtask boundary strictly inside it, and correction from there.
  // With no boundary inside, all of it is correction. The boundaries are the run's own, as the first pass proposed them.
  const rescue = (r: V1Run, start: number, end: number) => {
    const inside = r.subtask.map((x) => x.start).filter((frame) => frame > start && frame < end);
    const split = inside.length ? Math.min(...inside) : start;
    return [...(split > start ? [['recovery', start, split]] : []), ['correction', split, end]];
  };
  const driveOf = (r: V1Run) => r.drive.map((d) => [d.kind, d.start, d.end]);
  say(`run ${runs[3].index}: subtasks start at ${runs[3].subtask.map((x) => x.start).join(', ')}; run ${runs[4].index}: at ${runs[4].subtask.map((x) => x.start).join(', ')}`);
  expect(driveOf(runs[3]), 'the rule: policy to the takeover, recovery to the next subtask boundary, correction to the hand-back, policy to the end').toEqual([['policy', 0, 100], ...rescue(runs[3], 100, 160), ['policy', 160, runs[3].frames]]);
  expect(driveOf(runs[4]), 'the rule, for a takeover that lasts to the end').toEqual([['policy', 0, 170], ...rescue(runs[4], 170, runs[4].frames)]);
  // The same for this recording in numbers: episode 1 has 266 frames and its lift starts at 112; episode 2 has 230 and no boundary after 152.
  expect([runs[3].frames, runs[4].frames], 'the frames of episodes 1 and 2 of the recording').toEqual([266, 230]);
  expect(driveOf(runs[3]), 'episode 1 with a takeover from 100 to 160').toEqual([['policy', 0, 100], ['recovery', 100, 112], ['correction', 112, 160], ['policy', 160, 266]]);
  expect(driveOf(runs[4]), 'episode 2 with a takeover from 170').toEqual([['policy', 0, 170], ['correction', 170, 230]]);

  say('\n## (c) Review plays the run\'s own video from the store');
  await page.locator('nav a[href="#review"]').click();
  await expect(page.locator('#rlist .pack')).toContainText(MODEL);
  await page.locator(`#rlist [data-e="${runs[3].index}"]`).click();
  const top = page.locator('#vtop');
  // The run's own files, not the demo clip: the fs store serves them under /api/v1/blobs/episodes/, a storage host under /episodes/.
  await expect(top).toHaveAttribute('src', /\/episodes\/.+\/videos\/top\.mp4/, { timeout: 15_000 });
  await expect(page.locator('#vwr')).toHaveAttribute('src', /\/episodes\/.+\/videos\/side\.mp4/);
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth), { timeout: 20_000 }).toBe(640);
  await page.locator('#play').click();
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(2);
  const playing = await top.evaluate((v: HTMLVideoElement) => ({ width: v.videoWidth, height: v.videoHeight, duration: v.duration, currentTime: v.currentTime, paused: v.paused, src: v.currentSrc }));
  say(`#vtop: ${JSON.stringify(playing)}`);
  say(`#vwr: ${JSON.stringify(await page.locator('#vwr').evaluate((v: HTMLVideoElement) => ({ width: v.videoWidth, height: v.videoHeight, currentTime: v.currentTime, src: v.currentSrc })))}`);
  expect(Math.abs(playing.duration - runs[3].frames / 30)).toBeLessThan(0.2);
  await shot('b1-07-review-own-video-playing');
  await page.locator('#play').click();
  await page.locator(`#rlist [data-e="${runs[4].index}"]`).click();
  await expect(page.locator('#fmark')).toBeVisible();
  await shot('b1-08-review-failed-rescued-run');
  await finish('b1-browser.webm');

  say('\n## (e) Kill the uploader in the middle, start it again: every file is sent once');
  const offline = { AFTERSHOCK_HOME: HOME, AFTERSHOCK_URL: undefined, AFTERSHOCK_API_KEY: undefined };
  say('Three episodes recorded with no server address set, so they wait in the outbox:');
  sh(replay(['3:success', '4:success', '5:success'], ['--no-wait']), { env: offline });
  const cli = path.join(path.dirname(PYTHON), 'aftershock');
  sh([cli, 'status', '--station', STATION], { env: loggerEnv });
  const upload = [PYTHON, '-c', 'import logging, sys; logging.basicConfig(level=logging.INFO, format="%(message)s"); from aftershock.cli import main; sys.exit(main(sys.argv[1:]))', 'upload', '--station', STATION];
  const first = start(upload, { env: loggerEnv });
  while (loggedPuts(first.lines).length < 2 && first.child.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 5));
  first.child.kill('SIGKILL');
  expect(await first.done, 'the uploader was killed, it did not finish').toBeNull();
  say(first.lines.join('\n') + '\n[killed with SIGKILL]\n');
  const before = loggedPuts(first.lines);
  sh([cli, 'status', '--station', STATION], { env: loggerEnv });
  const second = start(upload, { env: loggerEnv });
  expect(await second.done).toBe(0);
  say(second.lines.join('\n') + '\n[exit 0]\n');
  const after = loggedPuts(second.lines);
  say(`PUTs answered with success before the kill: ${before.length}\n${before.map((p) => '  ' + p).join('\n')}`);
  say(`PUTs after the restart: ${after.length}\n${after.map((p) => '  ' + p).join('\n')}`);
  const again = after.filter((p) => before.includes(p));
  say(`Files sent in both runs: ${again.length}.`);
  expect(again).toEqual([]);
  expect(before.length).toBeGreaterThan(0);
  expect(after.length).toBeGreaterThan(0);
  // A PUT the store had finished when the kill landed may never have been logged by the killed process. The server's own list settles it.
  const sent = new Set([...before, ...after]);
  let stored = 0;
  let unlogged = 0;
  const afterResume = await runsSince(MODEL, known);
  expect(afterResume.runs.length, 'five runs from before the kill test and three from it').toBe(8);
  for (const r of afterResume.runs.slice(-3)) {
    const { files } = await api<{ files: { name: string; size: number; sha256: string; url: string }[] }>(`/api/v1/runs/${r.id}/files`);
    for (const f of files) {
      const key = mustFileOf(f.url, `the stored file ${f.name}`);
      stored++;
      if (!sent.has(key)) {
        unlogged++;
        say(`stored without a logged PUT (in flight when the kill landed): ${key}`);
      }
    }
  }
  say(`The server lists ${stored} stored files for the three episodes; ${sent.size} PUTs were logged, each for a different file; ${unlogged} file arrived in the PUT the kill interrupted.`);
  expect(stored).toBe(9);
  expect(sent.size + unlogged).toBe(9);
  expect(unlogged).toBeLessThanOrEqual(1);
  sh([cli, 'status', '--station', STATION], { env: loggerEnv });
  say(`This proof added ${afterResume.runs.length} runs to the pack: ${afterResume.runs.map((r) => `${r.index} ${r.outcome}`).join(', ')}`);
  expect(afterResume.runs.map((r) => r.outcome)).toEqual(['autonomous_success', 'autonomous_success', 'autonomous_success', 'completed_with_help', 'failed', 'autonomous_success', 'autonomous_success', 'autonomous_success']);
  say('\nB1 proof complete.');
}

main().catch((error) => {
  say(`\nPROOF FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  process.exit(1);
});
