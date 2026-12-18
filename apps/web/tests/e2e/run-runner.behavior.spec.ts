import type { Page } from '@playwright/test';
import { addStationByApi } from './arms';
import { expect, open, test } from './harness';
import { keyHolder, startDriveRunner, type DriveRunner } from './runner';
import { TARGET } from './target';

// SPEC B5 on the Run screen. Each test starts the real `aftershock-runner drive --replay` (tests/e2e/runner.ts) on a small
// recording and drives it from the page; the run it saves goes through the runner's logger to the real server.
// A replay is a recording played back, and every assertion about REPLAY below is how the screen says so.
test.use({ viewport: { width: 1280, height: 800 }, frozen: false });
test.skip(TARGET !== 'app', 'the prototype has no runner to talk to');
test.describe.configure({ timeout: 120_000 });

const TAG = { tag: '@run' };
// The runner loads the recording when Run is pressed; on a busy machine that takes longer than the default five seconds.
const RUN_STARTS = { timeout: 30_000 };
const status = (runner: DriveRunner) => fetch(`${runner.address}/status`, { headers: { authorization: `Bearer ${runner.token}` } }).then((r) => r.json());

async function connect(page: Page, runner: DriveRunner) {
  await page.locator('#rconn').click();
  await page.locator('#raddr').fill(runner.address);
  await page.locator('#rtoken').fill(runner.token);
  await page.locator('#rconnect').click();
  await expect(page.locator('#rstate')).toContainText('Connected. REPLAY of the recorded dataset so101_demo. This is not a robot.');
  await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#rconn')).toHaveText('REPLAY runner connected');
}

/** A runner for this test's app, and the page on Run. */
async function withRunner(page: Page, baseURL: string, body: (runner: DriveRunner) => Promise<void>) {
  const holder = await keyHolder(page, baseURL);
  const runner = await startDriveRunner(baseURL, holder.key);
  try {
    await open(page, '/#run');
    await body(runner);
  } finally {
    await runner.stop();
  }
}

test('the runner button on the video opens the dialog, and the address and the token stay in this browser', TAG, async ({ page, baseURL }) => {
  const sent: string[] = [];
  const logged: string[] = [];
  page.on('request', (request) => request.url().startsWith(baseURL!) && sent.push(`${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ''}`));
  page.on('console', (message) => logged.push(message.text()));

  await withRunner(page, baseURL!, async (runner) => {
    // Without a runner the screen is the demo it was: its own clip, Ready, and the counter of the seeded session.
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    await expect(page.locator('#lvid')).toBeVisible();
    await expect(page.locator('#lmjpeg')).toHaveCount(0);
    await expect(page.locator('#lcount')).toHaveText('31/40 done');
    expect((await page.locator('#rconn').boundingBox())!).toMatchObject({ width: 176, height: 24 });

    await page.locator('#rconn').click();
    await expect(page.locator('#rdialog')).toBeVisible();
    await expect(page.locator('#rstate')).toHaveText('Not connected. Without a runner this screen plays the built-in demo and saves what you mark.');
    await expect(page.locator('#raddr')).toHaveValue('http://127.0.0.1:8642');
    await expect(page.locator('#rtoken')).toHaveAttribute('type', 'password');
    await expect(page.locator('#rdialog .rhow code').first()).toHaveText(`aftershock-runner drive --origin ${baseURL} --station so101-01 --replay <LeRobot dataset dir>`);
    await expect(page.locator('#rconnect')).toBeDisabled();

    // A wrong token is refused in the runner's words, and nothing is kept.
    await page.locator('#raddr').fill(runner.address);
    await page.locator('#rtoken').fill('not-the-token');
    await page.locator('#rconnect').click();
    await expect(page.locator('#rerror')).toHaveText('The session token is missing or wrong. Paste the token the runner printed into the Run screen.');
    expect(await page.evaluate(() => localStorage.getItem('aftershock.runner'))).toBeNull();

    await page.locator('#rtoken').fill(runner.token);
    await page.locator('#rconnect').click();
    await expect(page.locator('#rstate')).toContainText('Connected. REPLAY of the recorded dataset so101_demo.');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aftershock.runner')!))).toEqual({ address: runner.address, token: runner.token, station: 'so101-01' });
    await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('#lreplay')).toHaveText('REPLAY');
    await expect(page.locator('#lmjpeg')).toHaveAttribute('alt', 'Camera top, a recording played back by the runner');
    await expect(page.locator('#lvid')).toBeHidden();
    await expect.poll(() => page.locator('#lmjpeg').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);

    // A reload keeps the link, because this browser holds it.
    await page.reload();
    await expect(page.locator('#rconn')).toHaveText('REPLAY runner connected');

    await page.locator('#rconn').click();
    await page.locator('#rdisconnect').click();
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    expect(await page.evaluate(() => localStorage.getItem('aftershock.runner'))).toBeNull();
    await expect(page.locator('#lvid')).toBeVisible();

    // Nothing the page sent to AfterShock, and nothing it wrote to the console, carries the token.
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((s) => s.includes(runner.token))).toEqual([]);
    expect(logged.filter((s) => s.includes(runner.token))).toEqual([]);
  });
});

test('the link is bound to its station: a link kept without one, and a runner of another station, drive nothing', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    // A link kept before links named their station is no link until it is made again on this station.
    await page.evaluate((link) => localStorage.setItem('aftershock.runner', JSON.stringify(link)), { address: runner.address, token: runner.token });
    await page.reload();
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    await expect(page.locator('#lvid')).toBeVisible();

    // A link made on so101-01 is not used on a page of so101-02, and the runner of so101-01 is refused there.
    await connect(page, runner);
    const second = await addStationByApi(page, 'so101-02');
    expect((await page.request.post('/api/stations/current', { data: { station: second } })).status()).toBe(200);
    await page.reload();
    await page.locator('html[data-mode]').waitFor({ state: 'attached' });
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    await page.locator('#rconn').click();
    await expect(page.locator('#raddr')).toHaveValue('http://127.0.0.1:8642');
    await page.locator('#raddr').fill(runner.address);
    await page.locator('#rtoken').fill(runner.token);
    await page.locator('#rconnect').click();
    await expect(page.locator('#rerror')).toHaveText('This runner drives so101-01, and this page works on so101-02. Start the runner of so101-02 with --station so101-02, or switch to so101-01 in the station list.');
    await expect(page.locator('#rconn')).toHaveText('Runner: not connected');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aftershock.runner')!))).toEqual({ address: runner.address, token: runner.token, station: 'so101-01' });
    expect((await status(runner)).state).toBe('idle');

    // The runner itself refuses a command that names another station, whatever a page holds.
    const refused = await fetch(`${runner.address}/takeover`, { method: 'POST', headers: { authorization: `Bearer ${runner.token}`, 'x-aftershock-station': 'so101-02' } });
    expect(refused.status).toBe(409);
  });
});

test('Run, Pause, Take over with the sync counting down, Hand back and Stop drive the runner, and the saved run opens in Review marked REPLAY with its correction', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    await connect(page, runner);
    await page.locator('#model').selectOption('smolvla_100');

    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    await expect(page.locator('#lrun')).toHaveText('Stop');
    // The first run of this model today: it goes into a model run of its own, not into the session open in Review.
    await expect(page.locator('#lcount')).toHaveText('Run 1 · smolvla_100 · REPLAY');
    await expect(page.locator('#model')).toBeDisabled();
    expect(await status(runner)).toMatchObject({ state: 'running', policy: { name: 'smolvla_100' }, episode: { task: 'Pick up the tube by the cap and lift it' } });
    await expect(page.locator('#lbar i.b')).toHaveCount(1);

    await page.locator('#lpause').click();
    await expect(page.locator('#lpill')).toHaveText('Paused');
    await expect(page.locator('#lpause')).toHaveText('Resume');
    const paused = (await status(runner)).episode.t_frames;
    await page.waitForTimeout(400);
    expect((await status(runner)).episode.t_frames).toBe(paused);
    await page.locator('#lpause').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);

    // The recording's arm moves 1 degree a frame and the simulated leader rests 20 degrees from where it started, so from
    // frame 60 on the leader is 40 degrees or more away and closes 1 degree a frame: a sync of over a second.
    // The page is watched from inside, so every line it showed on the way down to 2 degrees is kept.
    await expect.poll(async () => (await status(runner)).episode.t_frames, { timeout: 15_000 }).toBeGreaterThanOrEqual(60);
    await page.evaluate(() => {
      const kept = ((window as unknown as { shown: string[] }).shown = [] as string[]);
      new MutationObserver(() => {
        const line = `${document.getElementById('lpill')?.textContent} | ${document.querySelector('#lsync b')?.textContent ?? ''} | ${document.getElementById('lsyncline')?.textContent ?? ''} | ${document.getElementById('ltake')?.textContent}`;
        if (kept.at(-1) !== line) kept.push(line);
      }).observe(document.getElementById('v-run')!, { subtree: true, childList: true, characterData: true });
    });
    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 15_000 });
    const shown = await page.evaluate(() => (window as unknown as { shown: string[] }).shown);
    const syncing = shown.filter((line) => line.startsWith('Syncing | Syncing the leader arm | '));
    expect(syncing.length, shown.join('\n')).toBeGreaterThanOrEqual(2);
    expect(syncing.every((line) => line.endsWith('| Cancel takeover'))).toBe(true);
    const seen = syncing.flatMap((line) => /Joint error (\d+\.\d)°\. You get control at 2°\./.exec(line)?.[1] ?? []).map(Number);
    expect(seen.length, shown.join('\n')).toBeGreaterThanOrEqual(2);
    expect(seen[0]).toBeGreaterThan(seen.at(-1)!);
    expect([...seen].sort((x, y) => y - x)).toEqual(seen);
    expect(seen.at(-1)!).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#lpill')).toHaveText('Human');
    await expect(page.locator('#ltake')).toHaveText('Hand back');
    await expect(page.locator('#lbar i.e')).toHaveCount(1);
    // The replay's scripted human starts where the arm is, so the jump is far under the 10 degree threshold.
    await expect(page.locator('#ljump')).toHaveCount(0);

    await page.waitForTimeout(500);
    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    await expect(page.locator('#lbar i')).toHaveCount(3);

    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Stopped');
    await expect(page.locator('#lok')).toBeFocused();
    await expect(page.locator('#lfail')).toBeVisible();
    await expect(page.locator('#labort')).toBeVisible();
    expect((await status(runner)).state).toBe('paused');
    await page.locator('#lfail').click();
    await expect(page.locator('#lcount')).toHaveText(/^Saved as failed · REPLAY · (waiting for the upload|it is in Review)$/);
    const ended = await status(runner);
    expect(ended).toMatchObject({ state: 'ended', episode: { source_ref: 'REPLAY so101_demo#0 (recorded episode played back, not a hardware rollout)' } });
    const [correction] = ended.episode.corrections as { start_frame: number; end_frame: number; jump_deg: number; flagged: boolean }[];
    expect(correction.flagged).toBe(false);

    // The runner's logger uploads it; the page finds it and opens it in Review.
    await expect(page.locator('#lcount')).toHaveText('Saved as failed · REPLAY · it is in Review', { timeout: 60_000 });
    await page.locator('#lopen').click();
    await expect(page.locator('#v-review')).toBeVisible();
    await expect(page.locator('#rlist .pack')).toContainText('smolvla_100');
    await expect(page.locator('#rtags [data-tag="replay"]')).toHaveText('REPLAY');
    await expect(page.locator('#ldrive .sg.e')).toHaveCount(1);
    await page.locator('#info').click();
    await expect(page.locator('#rsource')).toHaveText('REPLAY so101_demo#0 (recorded episode played back, not a hardware rollout)');
    await expect(page.locator('[data-jump="0"]')).toHaveText(new RegExp(`^${correction.jump_deg.toFixed(1)}° at \\d+\\.\\d s$`));
    // B16: the rescue is listed as recovery and correction in the editor.
    await page.locator('#edit').click();
    await expect(page.locator('#rsplit')).toContainText('Recovery');
    await expect(page.locator('#rsplit')).toContainText('Correction');
    // Results says what these runs are.
    await page.locator('nav a[href="#results"]').click();
    await page.locator('#xlist .xpack', { hasText: 'smolvla_100' }).first().locator('button').first().click();
    await expect(page.locator('#xreplaytag')).toHaveText('REPLAY');
    await expect(page.locator('#xreplay')).toHaveText("REPLAY: 1 of these 1 runs is a recording played back by a runner, not rollouts of this model. Their outcomes were marked by a person and are not this model's performance.");
  });
});

// SPEC B1. The recording of this test says which subtask each frame belongs to, as an annotated LeRobot dataset does:
// frames 0 to 119 "dust top shelf", 120 to 149 none, 150 to 239 "pick up duster". Neither is a subtask of the station's task.
test('a replay whose recording names its subtasks shows the one it is on, and the saved run opens in Review cut where the recording changes subtask', TAG, async ({ page, baseURL }) => {
  const holder = await keyHolder(page, baseURL!);
  const runner = await startDriveRunner(baseURL!, holder.key, { subtasks: true });
  try {
    await open(page, '/#run');
    await connect(page, runner);
    await page.locator('#model').selectOption('smolvla_100');
    await expect(page.locator('#lsub')).toBeHidden();

    await page.locator('#lrun').click();
    // Paused inside the first four seconds, so the pill is read while it cannot move on.
    await page.locator('#lpause').click();
    await expect(page.locator('#lpill')).toHaveText('Paused');
    const paused = await status(runner);
    expect(paused.episode.t_frames).toBeLessThan(120);
    expect(paused.episode.subtask).toEqual({ index: 1, name: 'dust top shelf' });
    await expect(page.locator('#lsub')).toHaveText('dust top shelf');
    await expect(page.locator('#lsub i')).toHaveClass('sw t1');
    await page.locator('#lpause').click();

    // The recording runs out after 240 frames and the run waits there, still on its last subtask.
    await expect.poll(async () => (await status(runner)).note, { timeout: 30_000 }).toBe('The recording has no more frames. End the run.');
    await expect(page.locator('#lsub')).toHaveText('pick up duster');
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expect(page.locator('#lsub')).toBeHidden();
    await expect(page.locator('#lcount')).toHaveText('Saved as success · REPLAY · it is in Review', { timeout: 60_000 });

    // What the server stored: one segment per stretch, proposals nobody confirmed, named as the recording names them.
    const packs = (await holder.v1('/api/v1/packs?station=so101-01')).body.packs as { model: string; runs: { id: string }[] }[];
    const [saved] = packs.find((p) => p.model === 'smolvla_100')!.runs;
    expect((await holder.v1(`/api/v1/runs/${saved.id}`)).body.run.subtask).toEqual([
      { label: 'dust top shelf', start: 0, end: 120, subtask_index: null, source: 'auto' },
      { label: '', start: 120, end: 150, subtask_index: null, source: 'auto' },
      { label: 'pick up duster', start: 150, end: 240, subtask_index: null, source: 'auto' },
    ]);

    await page.locator('#lopen').click();
    await expect(page.locator('#v-review')).toBeVisible();
    await expect(page.locator('#rtags [data-tag="replay"]')).toHaveText('REPLAY');
    const lane = page.locator('#ltask .sg');
    await expect(lane).toHaveCount(3);
    await expect(lane.nth(0)).toHaveAttribute('data-tip', 'Dust top shelf · proposed · 0.0 s to 4.0 s');
    await expect(lane.nth(1)).toHaveAttribute('data-tip', 'No subtask yet · 4.0 s to 5.0 s');
    await expect(lane.nth(2)).toHaveAttribute('data-tip', 'Pick up duster · proposed · 5.0 s to 8.0 s');
  } finally {
    await runner.stop();
  }
});

// SPEC B18, the protocol only. The runner runs no planner: it was started with `--plan Rules=<file>`, a script that holds each
// subtask of the station's task for a number of frames. The recording has no subtasks, and the rules of the server would cut
// 240 frames at 52, 100 and 158. The cuts below are the script's.
test('a run started with a planner the replay runner has a scripted plan for shows the subtask the plan is on, and the saved run opens in Review cut at the plan\'s boundaries', TAG, async ({ page, baseURL }) => {
  const holder = await keyHolder(page, baseURL!);
  const runner = await startDriveRunner(baseURL!, holder.key, { plan: { planner: 'Rules', steps: [{ subtask: 0, frames: 60 }, { subtask: 1, frames: 45 }, { subtask: 2, frames: 75 }, { subtask: 3 }] } });
  try {
    expect(runner.output()).toContain('Runs started with the planner "Rules" follow a scripted subtask plan. No planner runs here.');
    await open(page, '/#run');
    await connect(page, runner);
    await page.locator('#planner').selectOption('Rules');
    await expect(page.locator('#lsub')).toBeHidden();

    await page.locator('#lrun').click();
    // Paused inside the first two seconds, so the pill is read while it cannot move on.
    await page.locator('#lpause').click();
    await expect(page.locator('#lpill')).toHaveText('Paused');
    const paused = await status(runner);
    expect(paused.episode.t_frames).toBeLessThan(60);
    expect(paused.episode.subtask).toEqual({ index: 0, name: null });
    await expect(page.locator('#lsub')).toHaveText('reachRules');
    await expect(page.locator('#lsub i')).toHaveClass('sw t0');
    await page.locator('#lpause').click();

    await expect.poll(async () => (await status(runner)).note, { timeout: 30_000 }).toBe('The recording has no more frames. End the run.');
    expect((await status(runner)).episode.subtask).toEqual({ index: 3, name: null });
    await expect(page.locator('#lsub')).toHaveText('holdRules');
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expect(page.locator('#lcount')).toHaveText('Saved as success · REPLAY · it is in Review', { timeout: 60_000 });

    // The seed has example packs with a planner; the run just saved is the one run of the pack made for it.
    const packs = (await holder.v1('/api/v1/packs?station=so101-01')).body.packs as { model: string; planner: string | null; example: boolean; runs: { id: string }[] }[];
    const made = packs.filter((p) => p.planner === 'Rules' && !p.example);
    expect(made.map((p) => [p.model, p.runs.length])).toEqual([['pi0.5 LoRA v2', 1]]);
    const [saved] = made[0].runs;
    expect((await holder.v1(`/api/v1/runs/${saved.id}`)).body.run.subtask).toEqual([
      { label: 'reach', start: 0, end: 60, subtask_index: 0, source: 'auto' },
      { label: 'grasp', start: 60, end: 105, subtask_index: 1, source: 'auto' },
      { label: 'lift', start: 105, end: 180, subtask_index: 2, source: 'auto' },
      { label: 'hold', start: 180, end: 240, subtask_index: 3, source: 'auto' },
    ]);

    await page.locator('#lopen').click();
    await expect(page.locator('#v-review')).toBeVisible();
    await expect(page.locator('#rtags [data-tag="replay"]')).toHaveText('REPLAY');
    const lane = page.locator('#ltask .sg');
    await expect(lane).toHaveCount(4);
    await expect(lane.nth(0)).toHaveAttribute('data-tip', 'Reach · proposed · 0.0 s to 2.0 s');
    await expect(lane.nth(1)).toHaveAttribute('data-tip', 'Grasp · proposed · 2.0 s to 3.5 s');
    await expect(lane.nth(2)).toHaveAttribute('data-tip', 'Lift · proposed · 3.5 s to 6.0 s');
    await expect(lane.nth(3)).toHaveAttribute('data-tip', 'Hold · proposed · 6.0 s to 8.0 s');
  } finally {
    await runner.stop();
  }
});

test('Space pauses and resumes, Tab takes over while paused and hands back, Esc stops, and Enter saves the marked outcome', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    await connect(page, runner);
    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    await page.locator('#lrun').blur();

    // While the policy drives, Tab is the browser's: it moves the focus and takes nothing over.
    await page.keyboard.press('Tab');
    expect((await status(runner)).state).toBe('running');
    await page.locator('body').click({ position: { x: 5, y: 400 } });

    await page.keyboard.press('Space');
    await expect(page.locator('#lpill')).toHaveText('Paused');
    await page.keyboard.press('Space');
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    await page.keyboard.press('Space');
    await expect(page.locator('#lpill')).toHaveText('Paused');
    await page.keyboard.press('Tab');
    await expect(page.locator('#lpill')).toHaveText(/Syncing|Human/);
    await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 15_000 });
    // Shift+Tab is never taken, so the keyboard can always leave.
    await page.keyboard.press('Shift+Tab');
    expect((await status(runner)).state).toBe('human');
    await page.locator('body').click({ position: { x: 5, y: 400 } });
    await page.keyboard.press('Tab');
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);

    await page.keyboard.press('Escape');
    await expect(page.locator('#lpill')).toHaveText('Stopped');
    await expect(page.locator('#lok')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#lcount')).toHaveText(/^Saved as success · REPLAY/);
    expect((await status(runner)).state).toBe('ended');
    // The keys are listed where the runner is linked.
    await page.locator('#rconn').click();
    await expect(page.locator('#rdialog .rkeys th')).toHaveText(['Space', 'Tab', 'Esc', 'Enter']);
  });
});

test('a takeover that starts with a jump above the threshold is flagged on the screen, and the threshold is set from the dialog', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    await connect(page, runner);
    // The replay's jump is a few hundredths of a degree. A threshold under it makes the same takeover a flagged one.
    await page.locator('#rconn').click();
    await expect(page.locator('#rjump')).toHaveValue('10');
    await page.locator('#rjump').fill('0.001');
    await page.locator('#rjumpset').click();
    await expect.poll(async () => (await status(runner)).jump_threshold_deg).toBe(0.001);
    await page.locator('#rdialog').getByRole('button', { name: 'Close' }).click();

    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    await page.locator('#ltake').click();
    await expect(page.locator('#lpill')).toHaveText('Human', { timeout: 15_000 });
    await expect(page.locator('#ljump')).toHaveText(/^Jump of \d+\.\d° at the takeover, above the 0\.001° threshold\. This correction is flagged and left out of training packs by default\.$/);
    await page.locator('#ltake').click();
    await page.locator('#lrun').click();
    await page.locator('#lok').click();
    await expect(page.locator('#lcount')).toHaveText('Saved as success · REPLAY · it is in Review', { timeout: 60_000 });
    await page.locator('#lopen').click();
    await page.locator('#info').click();
    await expect(page.locator('[data-jump="0"]')).toContainText('flagged, left out of packs');
  });
});

test('the runner controls are reached with Tab and are at least 24 px', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    await connect(page, runner);
    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    for (const id of ['#rconn', '#lrun', '#lpause', '#ltake']) {
      const box = (await page.locator(id).boundingBox())!;
      expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(24);
    }
    await page.locator('#rtask').focus();
    const reached: string[] = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      reached.push(await page.evaluate(() => document.activeElement!.id));
    }
    // The selects are disabled during a run; the order is the toolbar, the button on the picture, then the row under it.
    expect(reached).toEqual(['lrun', 'rconn', 'lpause', 'ltake']);
    await page.locator('#lrun').click();
    await page.locator('#labort').click();
    await expect(page.locator('#lcount')).toHaveText(/^Saved as aborted · REPLAY/);
  });
});

test('two runner answers lost in a row keep the screen on the run, and a runner that stays silent is said to be not answering', TAG, async ({ page, baseURL }) => {
  await withRunner(page, baseURL!, async (runner) => {
    await connect(page, runner);
    await page.locator('#lrun').click();
    await expect(page.locator('#lpill')).toHaveText('Policy', RUN_STARTS);
    // Everything the runner button and the pill say from now on.
    await page.evaluate(() => {
      const said = ((window as unknown as { said: string[] }).said = [] as string[]);
      for (const id of ['rconn', 'lpill']) new MutationObserver(() => said.push(document.getElementById(id)!.textContent ?? '')).observe(document.getElementById(id)!, { subtree: true, childList: true, characterData: true });
    });
    let lose = 2;
    let lost = 0;
    await page.route(`${runner.address}/status`, (route) => {
      if (lose > 0) {
        lose--;
        lost++;
        return route.abort('connectionfailed');
      }
      return route.continue();
    });
    await expect.poll(() => lost).toBe(2);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([]);
    await expect(page.locator('#rconn')).toHaveText('REPLAY runner connected');
    await expect(page.locator('#lpill')).toHaveText('Policy');

    lose = Infinity;
    await expect(page.locator('#rconn')).toHaveText('Runner not answering', { timeout: 10_000 });
    await expect(page.locator('#rlost')).toHaveText('The runner stopped answering. The run it was on is not shown here until it answers again; the arm is under the runner\'s control, not this page\'s.');
    lose = 0;
    await expect(page.locator('#rconn')).toHaveText('REPLAY runner connected', { timeout: 10_000 });
    await expect(page.locator('#rlost')).toHaveCount(0);
    await page.locator('#lrun').click();
    await page.locator('#labort').click();
    await expect(page.locator('#lcount')).toHaveText(/^Saved as aborted · REPLAY/);
  });
});
