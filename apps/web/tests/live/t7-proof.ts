// T7 live proof: what a logger says while it records. A control loop logs through aftershock.Logger into the running app while a
// real browser in Watch mode reads the station list; the loop marks two failure events, Review shows them, a person places a
// third by hand, and `aftershock export` writes all three. The loop is logger-session.py: its frames are made up and there is no
// robot. The Logger, the server, the store and the browser are the real ones.
//
// Needs: the app running (pnpm --filter @aftershock/web live, with LIVE_GATE_PASSWORD set, or a deployment), AFTERSHOCK_URL,
// AFTERSHOCK_API_KEY, LIVE_GATE_PASSWORD, PROOF_DIR (where transcript, screenshots, film and the export go) and PROOF_PYTHON (a
// python with aftershock-logger installed; its `aftershock` command is used for the export).
// Against a Vercel preview behind Deployment Protection, also set VERCEL_AUTOMATION_BYPASS_SECRET: the browser, the api() helper
// and the Python logger send it to the app's own origin and nowhere else.
//
//   pnpm --filter @aftershock/web exec tsx tests/live/t7-proof.ts
//
// The proof adds one run under a model named after the time it started, so it can run again on a database others log to. The
// station must be idle when it starts: nobody else may be logging to so101-01 meanwhile.
import { expect } from '@playwright/test';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { startLoggerSession } from '../e2e/logger-session';
import { KEY, OUT, PYTHON, STATION, URL_, browse, packs, run, say, sh, startTranscript } from './proof';

const MODEL = `logger session ${new Date().toISOString().slice(0, 19)}`;
const EXPORT = path.join(OUT, 't7-export');
const SHOWS = { timeout: 30_000 };

async function main() {
  startTranscript('t7-transcript.txt', 'T7 live proof: the driver of an open logger episode in the station list, and failure events from the logger in Review and in the export');
  rmSync(EXPORT, { recursive: true, force: true });
  sh([PYTHON, '-c', 'from importlib.metadata import distribution as d; x = d("aftershock-logger"); print(x.metadata["Name"], x.version)'], { cwd: OUT });

  const { page, shot, finish } = await browse();
  const session = await startLoggerSession(URL_, KEY, MODEL, PYTHON);
  try {
    await page.goto('/?log#station');
    await page.locator('html[data-mode="log"]').waitFor({ state: 'attached' });
    await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
    await page.locator('#mebtn').click();
    const doing = page.locator(`#stlist [data-station="${STATION}"] small`);
    await expect(doing, `${STATION} must be idle before the proof logs to it`).toHaveText(/^idle · \d+ runs?$/, SHOWS);
    const before = Number(/(\d+) run/.exec((await doing.textContent())!)![1]);
    say(`Station list before the logger records: "${STATION} ${await doing.textContent()}"`);
    await shot('t7-01-station-idle');

    say('\n## The station list names who drives the episode the logger has open');
    for (const [cue, text] of [['policy', 'policy running'], ['human', 'human driving'], ['event drop', 'human driving'], ['policy', 'policy running'], ['event collision', 'policy running']] as const) {
      const answer = await session.cue(cue);
      await expect(doing).toHaveText(`${text} · ${before} ${before === 1 ? 'run' : 'runs'}`, SHOWS);
      say(`cue "${cue}" answered "${answer.join(' ')}"; station list: "${STATION} ${await doing.textContent()}"`);
      if (cue === 'policy' || cue === 'human') await shot(`t7-02-station-${cue}-${answer[1]}`);
    }
    const [episodeId, frames] = await session.cue('end failure');
    await expect(doing).toHaveText(`idle · ${before + 1} runs`, SHOWS);
    say(`cue "end failure" answered "${episodeId} ${frames}"; station list: "${STATION} ${await doing.textContent()}"`);
    await shot('t7-03-station-idle-one-more-run');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark), 'the page was never reloaded').toBe(1);
    say(session.output().split('\n').filter((line) => /^(ready|driver|event|ended) /.test(line)).join('\n'));

    say('\n## The failure events the loop marked are on the run');
    const [pack] = (await packs()).filter((p) => p.model === MODEL);
    expect(pack.runs.length, 'the session made one run').toBe(1);
    const sent = await run(pack.runs[0].id);
    say(`run ${sent.index} of pack ${pack.id}: ${sent.frames} frames, outcome ${sent.outcome}, episode ${sent.episode_id}, events ${JSON.stringify(sent.events)}`);
    expect([sent.episode_id, sent.frames, sent.outcome]).toEqual([episodeId, Number(frames), 'failed']);
    expect(sent.events!.map((x) => x.kind)).toEqual(['drop', 'collision']);
    expect(sent.events![0].frame).toBeLessThan(sent.events![1].frame);

    say('\n## Review shows them as it shows a hand-placed one, and takes a third by hand');
    await page.locator('nav a[href="#review"]').click();
    await page.locator('#rlist .pack').click();
    await page.locator('#rlist .pmenu').getByRole('menuitemradio').filter({ hasText: MODEL }).click();
    await page.locator(`#rlist [data-e="${sent.index}"]`).click();
    const marks = page.locator('#lanes .emark');
    await expect(marks).toHaveCount(2);
    say(`marks above the lanes: ${(await marks.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).join('; ')}`);
    await shot('t7-04-review-two-events-from-the-logger');
    await page.locator('#edit').click();
    await page.locator('#revents [data-add-event="wrong_grasp"]').click();
    await page.locator('html[data-sync="saved"]').waitFor({ state: 'attached' });
    await expect(marks).toHaveCount(3);
    const rows = await page.locator('#revents tbody tr[data-event]').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent!.trim()).join(' at ')));
    say(`events box: ${rows.join('; ')}`);
    await shot('t7-05-review-third-event-placed-by-hand');
    const kept = (await run(sent.id)).events!;
    expect(kept.map((x) => x.kind).sort()).toEqual(['collision', 'drop', 'wrong_grasp']);
    await finish('t7-browser.webm');

    say('\n## The export writes the events with the episode');
    sh([path.join(path.dirname(PYTHON), 'aftershock'), 'export', '--pack', pack.id, '--station', STATION, '--out', EXPORT]);
    const [episode] = readFileSync(path.join(EXPORT, 'meta', 'aftershock_episodes.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { run_id: string; outcome: string; frames: number; failure_events: unknown });
    say(`meta/aftershock_episodes.jsonl: ${JSON.stringify(episode)}`);
    expect([episode.run_id, episode.outcome, episode.frames]).toEqual([sent.id, 'failed', Number(frames)]);
    expect(episode.failure_events).toEqual(kept);
    say('\nT7 proof complete.');
  } finally {
    await session.stop();
  }
}

main().catch((error) => {
  say(`\nPROOF FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  process.exit(1);
});
