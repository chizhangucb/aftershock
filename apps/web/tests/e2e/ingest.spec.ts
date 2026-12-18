import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { advance, expect, open, saved, test } from './harness';
import { POLL, STATION, logger } from './logger';

// Episodes sent through the ingest API by a program with an API key, as the logger does, while a browser is open in Watch mode.
// The server is `next start` on a real seeded Postgres with the fs file store; the camera files are the real H.264 clips the app ships.

test.use({ viewport: { width: 1280, height: 720 } });

const SHOTS = 'test-results-allowed/t3';
const CHECK_OK = '✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.';
const shot = async (page: Page, selector: string, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.locator(selector).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled', caret: 'hide', scale: 'css' });
};

test('Station Check line: green from the seeded episode, red with the reasons of a failed check, green again, and muted with no episode', async ({ page, baseURL, appServer }) => {
  await open(page, '/?log#station');
  await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
  await page.locator('#logbtn').click();
  const line = page.locator('#lcheck');
  await expect(line).toHaveText(CHECK_OK);
  await expect(line).toHaveAttribute('data-check', 'ok');
  const green = await line.evaluate((el) => getComputedStyle(el).color);

  const log = await logger(page, baseURL!);
  const refused = await log.episode({ outcome: '', manifest: { features_present: ['frame_index', 'timestamp', 'action'] } });
  expect(refused.status).toBe(422);
  await advance(page, POLL);
  await expect(line).toHaveText(
    '✗ Last episode: The episode has no joint state (observation.state). The episode does not say who drove: it has no driver column. The episode has no outcome. End it with success, failure or aborted.',
  );
  await expect(line).toHaveAttribute('data-check', 'bad');
  const red = await line.evaluate((el) => getComputedStyle(el).color);
  expect(red).not.toBe(green);
  expect(red, 'the --bad token, as the Fail button wears it').toBe(await page.locator('#rfail').evaluate((el) => getComputedStyle(el).color));
  await shot(page, '#logmenu', 'after-app-check-line-refused');

  const soft = await log.episode({ manifest: { has_policy_action: false } });
  expect([soft.status, soft.body.check.ok]).toEqual([200, false]);
  await advance(page, POLL);
  await expect(line).toHaveText('✗ Last episode: The episode has no policy action.');

  const whole = await log.episode();
  expect([whole.status, whole.body.check.ok]).toEqual([200, true]);
  await advance(page, POLL);
  await expect(line).toHaveText(CHECK_OK);
  await expect(line).toHaveAttribute('data-check', 'ok');
  expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark), 'the page was never reloaded').toBe(1);

  // A station whose logger has sent nothing: no route removes episodes, so the rows are taken out of this worker's database.
  const client = new pg.Client({ connectionString: appServer!.databaseUrl });
  await client.connect();
  await client.query('delete from episode');
  await client.end();
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await page.locator('#logbtn').click();
  await expect(line).toHaveText('No episode has arrived from the logger yet.');
  await expect(line).toHaveAttribute('data-check', 'none');
  await shot(page, '#logmenu', 'after-app-check-line-no-episode');
});

test('Watch mode: a run sent by the logger arrives on Run and in Review without a reload, and Review plays its stored camera files', async ({ page, baseURL }) => {
  await open(page, '/?log#run');
  await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
  await expect(page.locator('#lcount')).toHaveText('40 runs logged');
  await expect(page.locator('#lpill')).toHaveText('Waiting for a run');

  const log = await logger(page, baseURL!);
  const first = await log.episode();
  expect(first.body.run.index).toBe(40);
  await advance(page, POLL);
  await expect(page.locator('#lpill')).toHaveText('Logged · success');
  await expect(page.locator('#lcount')).toHaveText('41 runs logged');
  await shot(page, '.live', 'after-app-run-watch-arrival');
  await advance(page, POLL);
  await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
  await advance(page, 30_000);
  await expect(page.locator('#lpill')).toHaveText('Waiting for a run');
  await expect(page.locator('#lcount')).toHaveText('41 runs logged');

  await page.locator('nav a[href="#review"]').click();
  const row = page.locator('#rlist [data-e="40"]');
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator('#rname')).toHaveText('Run #40');
  const top = page.locator('#vtop');
  await expect(top).toHaveAttribute('src', /\/api\/v1\/blobs\/episodes\/.+\/videos\/top\.mp4\?op=get/);
  await expect(top).toHaveAttribute('data-camera', 'top');
  await expect(page.locator('#vwr')).toHaveAttribute('src', /\/videos\/wrist\.mp4\?op=get/);
  // The browser read the signed URL far enough to know the clip: 640 by 360 and 22.8 s, the file that was uploaded.
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => [v.readyState >= 1, v.videoWidth, v.videoHeight, Math.round(v.duration * 10) / 10])).toEqual([true, 640, 360, 22.8]);
  await expect.poll(() => page.locator('#vwr').evaluate((v: HTMLVideoElement) => v.readyState >= 1 && v.videoWidth > 0)).toBe(true);
  await shot(page, '#v-review', 'after-app-review-ingested-run');

  // A seeded run has no files and keeps the demo clip.
  await page.locator('#rlist [data-e="1"]').click();
  await expect(top).toHaveAttribute('src', 'img/run1_top.mp4');

  // Back on the ingested run, its clip is loaded once. A second address for the same file would start the video over while it is being watched.
  await top.evaluate((video) => {
    const seen = ((window as unknown as { srcs: string[] }).srcs = [] as string[]);
    new MutationObserver(() => seen.push(video.getAttribute('src') ?? '')).observe(video, { attributes: true, attributeFilter: ['src'] });
  });
  const asked = page.waitForResponse((response) => /\/api\/runs\/[^/]+\/files$/.test(new URL(response.url()).pathname));
  await row.click();
  await (await asked).finished();
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => v.readyState >= 1 && v.videoWidth)).toBe(640);
  // The page has the answer; give it a moment to act on it. The page's own clock stands still in these tests, this one does not.
  await page.waitForTimeout(300);
  const addresses = await page.evaluate(() => (window as unknown as { srcs: string[] }).srcs.filter((src) => src.includes('/videos/top.mp4')));
  expect(new Set(addresses).size, `addresses given to the top camera on coming back: ${addresses.length}`).toBe(1);
  await page.locator('#rlist [data-e="1"]').click();
  await expect(top).toHaveAttribute('src', 'img/run1_top.mp4');

  // Review polls too: a rescued failure arrives in the open list.
  const second = await log.episode({ outcome: 'failure', drivers: [['policy', 0, 400], ['human', 400, 284]] });
  expect(second.body.run.index).toBe(41);
  await advance(page, POLL);
  await expect(page.locator('#rlist [data-e="41"]')).toBeVisible();
  await expect(page.locator('#rlist [data-e="41"] .dot')).toHaveClass(/\bf\b/);
  await expect(page.locator('[data-f="all"]')).toHaveText('All 42');
  expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark), 'the page was never reloaded').toBe(1);

  // Drive mode does not poll.
  await page.locator('nav a[href="#station"]').click();
  await page.locator('#stmode [data-mode="drive"]').click();
  await page.locator('nav a[href="#review"]').click();
  await log.episode();
  await advance(page, POLL * 3);
  await expect(page.locator('#rlist [data-e="42"]')).toHaveCount(0);
});

test('an imported run keeps its own task: Review shows one unlabeled subtask segment until someone names it', async ({ page, baseURL, appServer }) => {
  await open(page, '/?log#run');
  const log = await logger(page, baseURL!);
  const task = 'pink lego brick into the transparent box';
  const sent = await log.episode({ start: { source: 'import', source_ref: 'someone/lego@77aa#0', task, model: undefined }, manifest: { task } });
  expect(sent.status).toBe(200);
  await advance(page, POLL);
  await expect(page.locator('#lcount')).toHaveText('1 runs logged');
  await page.locator('nav a[href="#review"]').click();
  await page.locator('#rlist [data-e="0"]').click();
  await expect(page.locator('#rlist .pack')).toContainText('someone/lego');

  const segments = page.locator('#ltask .sg');
  await expect(segments).toHaveCount(1);
  await expect(segments).toHaveAttribute('class', 'sg');
  await expect(segments).toHaveAttribute('data-tip', 'No subtask yet · 0.0 s to 22.8 s');
  expect(await segments.evaluate((el) => getComputedStyle(el).backgroundColor), 'the bare track, no subtask color').toBe('rgba(0, 0, 0, 0)');
  await expect(page.locator('#ltask .handle')).toHaveCount(0);
  await shot(page, '#v-review', 'after-app-review-imported-run-unlabeled');

  await page.locator('#edit').click();
  const name = page.locator('#editp .tcell .rsel');
  await expect(name).toHaveText(/^Pick a subtask\s*$/);
  await name.click();
  await page.locator('#editp .tcell .dmenu').getByRole('menuitemradio', { name: 'grasp' }).click();
  await expect(segments).toHaveAttribute('class', 'sg t0');
  await expect(segments).toHaveAttribute('data-tip', 'Grasp · 0.0 s to 22.8 s');
  await saved(page);
  expect(await appServer!.query(`select s.label, s.source, e.task from subtask_segment s join episode e on e.run_id = s.run_id where e.source_ref = 'someone/lego@77aa#0'`)).toEqual([
    { label: 'grasp', source: 'human', task },
  ]);
});

test('Review pack menu: Import and Export show the CLI lines with copy buttons and the intervention option', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, '/#review');
  const packId = await page.request.get('/api/bootstrap').then(async (r) => ((await r.json()) as { state: { packs: { id: string }[] } }).state.packs[0].id);
  await page.locator('#rlist .pack').click();
  await shot(page, '#rlist', 'after-app-pack-menu');
  await page.locator('#rlist [data-panel="import"]').click();
  await expect(page.locator('#rlist .pmenu').first()).toBeHidden();
  await expect(page.locator('#cmd-import')).toHaveText(`aftershock import-hub <repo_id> --station ${STATION}`);
  await page.locator('[data-copy="cmd-import"]').click();
  await expect(page.locator('[data-copy="cmd-import"]')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`aftershock import-hub <repo_id> --station ${STATION}`);
  await shot(page, '#rlist', 'after-app-import-panel');
  await page.locator('#rname').click();
  await expect(page.locator('#datamenu')).toHaveCount(0);

  await page.locator('#rlist .pack').click();
  await page.locator('#rlist [data-panel="export"]').click();
  await expect(page.locator('#cmd-export')).toHaveText(`aftershock export --pack ${packId} --station ${STATION} --out ./dataset`);
  await page.locator('[data-intervention="drop"]').click();
  await expect(page.locator('#cmd-export')).toHaveText(`aftershock export --pack ${packId} --station ${STATION} --out ./dataset --drop-intervention`);
  await expect(page.locator('[data-intervention="drop"]')).toHaveAttribute('aria-checked', 'true');
  const name = `pack-${packId.slice(0, 8)}`;
  await expect(page.locator('#cmd-lerobot')).toHaveText(
    `lerobot-train --dataset.repo_id=aftershock/${name} --dataset.root=./dataset --policy.path=lerobot/smolvla_base --policy.push_to_hub=false --output_dir=outputs/train/${name} --job_name=${name}`,
  );
  await expect(page.locator('#cmd-openpi')).toContainText(`uv run scripts/train.py <your_config> --exp-name=${name}`);
  await page.locator('[data-copy="cmd-export"]').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`aftershock export --pack ${packId} --station ${STATION} --out ./dataset --drop-intervention`);
  await shot(page, '#rlist', 'after-app-export-panel');
});
