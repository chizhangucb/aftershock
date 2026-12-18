import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { realFiles, sendEpisode } from './episodes';
import { expect, open, test } from './harness';

// The performance targets of SPEC B3, measured. This project runs on one worker with nothing beside it (`pnpm e2e:perf`),
// because a frame time taken while three other browsers play video measures the machine, not the list.
test.use({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', frozen: false });

const tag = { tag: '@review' };
const FRAME = 1 / 30;
const times = (page: Page) => page.evaluate(() => ['#vtop', '#vwr'].map((s) => document.querySelector<HTMLVideoElement>(s)!.currentTime));
const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const frame = (page: Page) => page.locator('#rframe');
const videoReady = (page: Page) => expect.poll(() => page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);

function record(name: string, value: unknown) {
  mkdirSync('test-results-allowed/t4', { recursive: true });
  writeFileSync(`test-results-allowed/t4/${name}.json`, JSON.stringify(value, null, 2) + '\n');
  test.info().annotations.push({ type: 'measured', description: `${name}: ${JSON.stringify(value)}` });
}

/** Presses a key and returns the media time of the frame each camera presents next. */
async function presentedAfter(page: Page, key: string): Promise<number[]> {
  const presented = page.evaluate(() =>
    Promise.all(['#vtop', '#vwr'].map((s) => new Promise<number>((resolve) => document.querySelector<HTMLVideoElement>(s)!.requestVideoFrameCallback((_now, shown) => resolve(shown.mediaTime))))),
  );
  await page.keyboard.press(key);
  return presented;
}

/**
 * While playing: for `n` frames the top camera presents, when each reached the screen (ms) and its media time minus the media time of
 * the frame the corner camera is showing.
 */
const drift = (page: Page, n: number) =>
  page.evaluate(
    (count) =>
      new Promise<[number, number][]>((resolve) => {
        // Each camera reports frames it presents with the time they reach the screen. A report can be skipped and the two cameras report
        // in either order, so the frames are paired afterwards: a top frame with the corner frame that reached the screen in the same
        // refresh (within 9 ms). A top frame with no such partner is left out.
        const seen: Record<string, [number, number][]> = { '#vtop': [], '#vwr': [] };
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          const deltas = seen['#vtop'].map(([at, media]): [number, number] => {
            const beside = seen['#vwr'].reduce<[number, number] | null>((best, s) => (!best || Math.abs(s[0] - at) < Math.abs(best[0] - at) ? s : best), null);
            return [at, beside && Math.abs(beside[0] - at) <= 9 ? media - beside[1] : NaN];
          });
          resolve(deltas.filter(([, d]) => !Number.isNaN(d)));
        };
        for (const selector of Object.keys(seen)) {
          const video = document.querySelector<HTMLVideoElement>(selector)!;
          const onFrame: VideoFrameRequestCallback = (_now, frame) => {
            seen[selector].push([frame.expectedDisplayTime, frame.mediaTime]);
            if (seen['#vtop'].length >= count + 3) finish();
            else video.requestVideoFrameCallback(onFrame);
          };
          video.requestVideoFrameCallback(onFrame);
        }
      }),
    n,
  );

const summary = (deltas: number[]) => {
  const abs = deltas.map(Math.abs).sort((a, b) => a - b);
  return { frames: abs.length, max_ms: +(abs.at(-1)! * 1000).toFixed(2), median_ms: +(abs[abs.length >> 1] * 1000).toFixed(2) };
};

/** The player's own limits (usePlayer.ts): past a tenth of a second apart the corner camera is put back with a seek, and a smaller gap is closed "in a third of a second". */
const RESYNC_S = 0.1;
const SETTLE_MS = 500;
const SETTLED_FRAMES = 5;

/**
 * Splits what `drift` saw after a change of speed into the change itself and the playing after it.
 * The two video elements take a new speed at slightly different moments, and at 2x a refresh apart is already two frames. So right after
 * the change the cameras may be more than one frame apart until the player has pulled the corner camera back. Playing at the new speed
 * starts with the first of five frames in a row that are within one frame.
 */
function settle(deltas: [number, number][]) {
  const within = (i: number) => Math.abs(deltas[i][1]) <= FRAME + 1e-6;
  const from = deltas.findIndex((_, i) => i + SETTLED_FRAMES <= deltas.length && Array.from({ length: SETTLED_FRAMES }, (_, k) => i + k).every(within));
  const changing = from < 0 ? deltas : deltas.slice(0, from);
  return {
    settled_after_ms: from < 0 ? Infinity : +(deltas[from][0] - deltas[0][0]).toFixed(1),
    apart_while_changing_ms: +(Math.max(0, ...changing.map(([, d]) => Math.abs(d))) * 1000).toFixed(2),
    playing: from < 0 ? [] : deltas.slice(from).map(([, d]) => d),
  };
}

test('the two cameras stay within one frame of each other after a seek and while playing at 0.5x, 1x and 2x', tag, async ({ page }) => {
  await open(page, '/#review');
  await videoReady(page);
  const measured: Record<string, unknown> = {};

  const seeks: number[] = [];
  for (const key of ['Shift+ArrowRight', 'Shift+ArrowRight', 'ArrowRight', 'ArrowLeft', ']', ']', '[']) {
    const [top, corner] = await presentedAfter(page, key);
    seeks.push(top - corner);
  }
  await expect(frame(page)).toHaveText('f 151');
  measured.after_seek = { seeks: seeks.length, max_ms: +(Math.max(...seeks.map(Math.abs)) * 1000).toFixed(2) };
  expect(Math.max(...seeks.map(Math.abs))).toBeLessThanOrEqual(FRAME);

  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveText('❚❚');
  for (const [key, label, rate] of [[null, '1x', 1], ['l', '2x', 2], ['j', '1x', 1], ['j', '0.5x', 0.5]] as const) {
    if (key) await page.keyboard.press(key);
    await expect(page.locator('#rrate')).toHaveText(label);
    await expect.poll(() => page.locator('#vtop').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(rate);
    // 90 frames as before, and no more: the clip is 22.8 s long and the four speeds already play 20 s of it.
    const { settled_after_ms, apart_while_changing_ms, playing: deltas } = settle(await drift(page, 90));
    measured[`change_to_${label}`] = { settled_after_ms, apart_while_changing_ms };
    expect(settled_after_ms, `time until the cameras play together at ${label}`).toBeLessThanOrEqual(SETTLE_MS);
    expect(apart_while_changing_ms / 1000, `corner camera against top camera while the speed changes to ${label}: never far enough for a seek`).toBeLessThanOrEqual(RESYNC_S + 1e-6);
    expect(deltas.length, `frames of both cameras seen in the same refresh at ${label}`).toBeGreaterThanOrEqual(20);
    measured[`playing_${label}`] = summary(deltas);
    expect(Math.max(...deltas.map(Math.abs)), `corner camera against top camera at ${label}`).toBeLessThanOrEqual(FRAME + 1e-6);
  }
  await page.keyboard.press('k');
  await expect(page.locator('#play')).toHaveText('▶');
  // Paused, both hold the middle of the frame the readout names.
  const held = Number((await frame(page).textContent())!.slice(2));
  expect(held).toBeGreaterThan(151);
  await expect.poll(async () => (await times(page)).map((t) => Math.round(t * 30 - 0.5))).toEqual([held, held]);
  record('camera-sync', measured);
});

test('a pack of 200 runs keeps a window of rows in the page, scrolls at 60 frames a second, and N keeps the picked row in view', tag, async ({ page, appServer }) => {
  test.setTimeout(120_000);
  // The pack every performance number is taken on: the one command a person runs for it, on this worker's database.
  execFileSync('pnpm', ['db:seed:perf'], { cwd: path.resolve(__dirname, '../../../..'), stdio: 'pipe', env: { ...process.env, DATABASE_URL: appServer!.databaseUrl } });
  await open(page, '/#review');
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist .pmenu [data-pack]').filter({ hasText: 'perf-200' }).click();
  await expect(page.locator('[data-f="all"]')).toHaveText('All 200');
  const list = page.locator('#rlist');
  const inPage = () => page.locator('#rlist .run').count();
  expect(await inPage()).toBeLessThan(90);
  const rowHeight = (await row(page, 0).boundingBox())!.height;
  // The scroll height is that of all 200 rows, so the scroll bar is honest.
  const sizes = await list.evaluate((el) => ({ scroll: el.scrollHeight, head: el.querySelector('.lhead')!.getBoundingClientRect().height }));
  expect(Math.abs(sizes.scroll - sizes.head - 200 * rowHeight)).toBeLessThan(1);

  // One step of 40 px per animation frame from top to bottom; the time between frames is what a viewer sees as smoothness.
  const scroll = await list.evaluate(
    (el) =>
      new Promise<number[]>((resolve) => {
        const stamps: number[] = [];
        const end = el.scrollHeight - el.clientHeight;
        const step = (now: number) => {
          stamps.push(now);
          if (el.scrollTop >= end - 1) return resolve(stamps.slice(1).map((t, i) => t - stamps[i]));
          el.scrollTop = Math.min(end, el.scrollTop + 40);
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  const sorted = [...scroll].sort((a, b) => a - b);
  const measured = {
    frames: scroll.length,
    median_ms: +sorted[sorted.length >> 1].toFixed(2),
    p95_ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
    max_ms: +sorted.at(-1)!.toFixed(2),
    fps: +((1000 * scroll.length) / scroll.reduce((a, b) => a + b, 0)).toFixed(1),
    frames_over_25ms: scroll.filter((ms) => ms > 25).length,
    // Which frames were long, as [frame number, ms]: the scroll is 40 px a frame, so frame k is at k * 40 px.
    long_frames: scroll.map((ms, i) => [i, +ms.toFixed(1)]).filter(([, ms]) => ms > 25),
    rows_in_page: await inPage(),
  };
  record('list-scroll-200-runs', measured);
  expect(measured.median_ms).toBeLessThan(17.5);
  expect(measured.frames_over_25ms / measured.frames).toBeLessThan(0.05);
  await expect(row(page, 199)).toBeInViewport();
  await expect(row(page, 0)).toHaveCount(0);
  expect(await inPage()).toBeLessThan(90);

  // From the top, N thirty times: the picked row is drawn and in view each time it is checked.
  await list.evaluate((el) => (el.scrollTop = 0));
  await row(page, 1).click();
  for (let i = 0; i < 30; i++) await page.keyboard.press('n');
  await expect(page.locator('#rname')).toHaveText('Run #31');
  await expect(row(page, 31)).toHaveClass('run on');
  await expect(row(page, 31)).toBeInViewport({ ratio: 1 });
  for (let i = 0; i < 25; i++) await page.keyboard.press('p');
  await expect(row(page, 6)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#rname')).toHaveText('Run #6');
});

test('a 25 MB clip from the local server shows its first frame in under a second', tag, async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(path.join(tmpdir(), 'aftershock-clip-'));
  try {
    const file = path.join(dir, 'top.mp4');
    // Constant 10 Mbit/s for 20 s of 720p noise over a test card: 25 MB of H.264 with the index at the front, as the logger writes it.
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30,noise=alls=30:allf=t', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', '10M', '-minrate', '10M', '-maxrate', '10M', '-bufsize', '5M', '-x264-params', 'nal-hrd=cbr', '-g', '30', '-movflags', '+faststart', file,
    ]);
    const megabytes = statSync(file).size / 1e6;
    expect(megabytes).toBeGreaterThan(24);
    expect(megabytes).toBeLessThan(27);
    const files = [realFiles()[0], { name: 'videos/top.mp4', bytes: readFileSync(file), content_type: 'video/mp4' }];
    const { runId, index } = await sendEpisode(page, baseURL!, files, 600);
    // Review would open on this run, the one unlabelled run there is, and load its clip with the page. Confirmed, it waits in the list.
    expect((await page.request.post(`/api/runs/${runId}/confirm`, { data: { id: randomUUID() } })).status()).toBe(200);

    await open(page, '/#review');
    await videoReady(page);
    const pick = (e: number) =>
      page.evaluate(
        (n) =>
          new Promise<{ first_frame_ms: number; url_ms: number }>((resolve) => {
            const video = document.querySelector<HTMLVideoElement>('#vtop')!;
            const start = performance.now();
            let url = 0;
            new MutationObserver(() => (url ||= video.src.includes('/api/v1/blobs/') ? performance.now() - start : 0)).observe(video, { attributes: true, attributeFilter: ['src'] });
            video.addEventListener('loadeddata', () => video.src.includes('/api/v1/blobs/') && resolve({ first_frame_ms: +(performance.now() - start).toFixed(1), url_ms: +url.toFixed(1) }));
            document.querySelector<HTMLElement>(`#rlist .run[data-e="${n}"]`)!.click();
          }),
        e,
      );
    // Measured from the click on the run to the browser holding the first frame, the signed URL request included. Cold, then again after another run.
    const cold = await pick(index);
    await expect(page.locator('#vtop')).toHaveAttribute('src', new RegExp('/videos/top\\.mp4\\?op=get'));
    await row(page, 1).click();
    await expect(page.locator('#vtop')).toHaveAttribute('src', 'img/run1_top.mp4');
    const again = await pick(index);
    expect(await page.locator('#vtop').evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, Math.round(v.duration)])).toEqual([1280, 720, 20]);
    record('video-start-25mb', { clip_megabytes: +megabytes.toFixed(1), cold, again, run: runId, note: 'local server on 127.0.0.1, not broadband' });
    expect(cold.first_frame_ms).toBeLessThan(1000);
    expect(again.first_frame_ms).toBeLessThan(1000);
    // One camera: the corner view has nothing to show and the player runs on the top camera alone.
    await expect(page.locator('#vwr')).toBeHidden();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(frame(page)).toHaveText('f 30');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
