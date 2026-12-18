// T4 live proof. Twenty episodes of a public SO-101 dataset and twenty of a dagger dataset from the Hugging Face Hub are imported with
// the aftershock CLI (installed from the wheel) into the running app, one real episode is replayed through the Logger with a policy
// action, and one near-still episode is logged. Then Review is driven in a real browser, filmed: the player, the keys, the charts,
// links, undo and redo, proposed and confirmed labels, bulk labeling, the suspect and flagged lists, quality, the split, the theme.
//
// Needs AFTERSHOCK_URL, AFTERSHOCK_API_KEY and LIVE_GATE_PASSWORD of a running `pnpm --filter @aftershock/web live`, PROOF_DIR,
// PROOF_PYTHON (a clean virtual environment with the wheel), and PROOF_HUB (a directory holding the two datasets as downloaded from the Hub).
import { expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { OUT, appHeaders, PYTHON, REPLAY, STATION, browse, packs, run, say, sh, startTranscript } from './proof';

const SO101 = 'lerobot/svla_so101_pickplace';
const DAGGER = 'makermods/rollout_correction_smolvla_3cam_blue_cube_orange_tray_20260824_205123';
const TASK = 'pink lego brick into the transparent box';
const HUB = process.env.PROOF_HUB ?? '';
const local = (repo: string) => path.join(HUB, repo.replace('/', '__'));
const HOME = path.join(OUT, 'home');
const env = { AFTERSHOCK_HOME: HOME, HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_TOKEN: undefined };
const cli = path.join(path.dirname(PYTHON), 'aftershock');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const text = async (page: Page, selector: string) => ((await page.locator(selector).first().textContent()) ?? '').trim();
const frameNo = async (page: Page) => Number((await text(page, '#rframe')).slice(2));
const json = async <T>(page: Page, pathname: string) => (await (await page.request.get(pathname, { headers: appHeaders(pathname) })).json()) as T;
const saved = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.dataset.sync !== 'saving'), { timeout: 20_000 }).toBe(true);
const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const chips = (page: Page) => page.locator('#rlist .chip').allTextContents();

async function pickPack(page: Page, model: string) {
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist .pmenu [data-pack]', { hasText: model }).first().click();
  await expect(page.locator('#rlist .pack')).toContainText(model);
}

async function at(page: Page, frac: number, selector = '#lanes') {
  const lanes = (await page.locator('#lanes').boundingBox())!;
  const el = (await page.locator(selector).boundingBox())!;
  return { x: lanes.x + lanes.width * frac, y: el.y + el.height / 2 };
}

async function dragTo(page: Page, handle: string, frac: number, lane: string) {
  const from = (await page.locator(handle).first().boundingBox())!;
  const to = await at(page, frac, lane);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function openRun(page: Page, e: number) {
  await row(page, e).click();
  await expect(page.locator('#rname')).toHaveText(`Run #${e}`);
  const top = page.locator('#vtop');
  await expect(top).toHaveAttribute('src', /\/episodes\/.+\.mp4/, { timeout: 15_000 });
  await expect.poll(() => top.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0), { timeout: 20_000 }).toBe(true);
}

/** True once every camera that is shown holds the frame the readout names. */
const settled = async (page: Page) => {
  const frame = await frameNo(page);
  return (await cameras(page)).every((c) => c.frame === frame);
};

const cameras = (page: Page) =>
  page.evaluate(() => ['#vtop', '#vwr'].map((s) => {
    const v = document.querySelector<HTMLVideoElement>(s)!;
    return { camera: v.dataset.camera ?? s, time: +v.currentTime.toFixed(4), frame: Math.round(v.currentTime * 30 - 0.5) };
  }));

async function main() {
  startTranscript('transcript.txt', 'T4 live proof: Review pro on real Hub data, in a real browser');
  sh([PYTHON, '-c', 'import aftershock, sys, importlib.metadata as m; print(aftershock.__file__); print("aftershock-logger", m.version("aftershock-logger")); print(sys.version)'], { cwd: OUT });

  const { page, shot, finish } = await browse();
  page.on('response', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/') && r.status() >= 400 && r.status() !== 409) say(`!! ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });

  say(`## The station's task in use is named as the dataset names its task, "${TASK}", so its runs are cut into the station's four subtasks`);
  await page.goto('/#station');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  const renamed = await page.request.post('/api/station/actions', { headers: appHeaders('/api/station/actions'), data: { id: crypto.randomUUID(), action: { type: 'task/rename', task: 0, name: TASK } } });
  say(`POST /api/station/actions task/rename answered ${renamed.status()}`);

  say('\n## Import twenty episodes of a public SO-101 dataset and twenty of a dagger dataset, with the CLI from the wheel');
  say(`The datasets were downloaded from the Hub earlier into ${HUB}; --local reads them from there.`);
  sh([cli, 'import-hub', SO101, '--station', STATION, '--local', local(SO101), '--episodes', '0-19'], { env });
  sh([cli, 'import-hub', DAGGER, '--station', STATION, '--local', local(DAGGER), '--episodes', '0-19'], { env });

  say('\n## Replay one real SO-101 episode through the Logger with a policy action, a human from frame 150, ended a failure');
  const replay = sh([PYTHON, REPLAY, '--local', local(SO101), '--station', STATION, '--root', path.join(HOME, 'replay'), '--plan', '20:failure:human=150-'], { env });
  const replayedId = /'id': '([0-9a-f-]{36})'/.exec(replay)?.[1];
  if (!replayedId) throw new Error('the replay did not print the run it became');

  say('\n## Log one near-still episode into the SO-101 pack: the joints stay within a thousandth of a unit for 90 frames');
  const still = path.join(OUT, 'near_still.py');
  writeFileSync(
    still,
    [
      'import sys, numpy as np',
      'from aftershock import Logger',
      'from aftershock.bundle import list_bundles',
      'station, model, task, root = sys.argv[1:5]',
      'rng = np.random.default_rng(7)',
      'with Logger(station=station, task=task, model=model, root=root) as log:',
      '    for i in range(90):',
      '        state = np.full(6, 10.0, dtype=np.float32) + rng.normal(0, 1e-4, 6).astype(np.float32)',
      '        image = np.full((48, 64, 3), 40 + i, dtype=np.uint8)',
      '        log.frame({"observation.state": state, "images": {"top": image, "wrist": image}}, state, driver="policy", policy_action=state)',
      '    log.end(outcome="success")',
      'for b in list_bundles(log.outbox):',
      '    print(b.id, b.read_state()["state"], b.manifest["quality_stats"], b.read_state().get("run"))',
    ].join('\n') + '\n',
  );
  sh([PYTHON, still, STATION, SO101, TASK, path.join(HOME, 'still')], { env });

  const all = await packs();
  const so101 = all.find((p) => p.model === SO101)!;
  const dagger = all.find((p) => p.model === DAGGER)!;
  say(`\npacks: ${all.map((p) => `"${p.model}" ${p.runs.length} runs`).join('; ')}`);
  expect(so101.runs.length).toBe(21);
  expect(dagger.runs.length).toBe(20);
  const stats = await json<{ flagged: { index: number; flags: string[] }[] }>(page, `/api/review/flags?pack=${so101.id}`);
  say(`GET /api/review/flags for the SO-101 pack: ${JSON.stringify(stats.flagged.map((f) => [f.index, f.flags]))}`);
  expect(stats.flagged.find((f) => f.index === 20)?.flags).toContain('low_movement');

  say('\n## Review opens on the most recent unlabelled run');
  // A fresh load: the page before this one was read from the database before the imports.
  await page.goto('about:blank');
  await page.goto('/#review');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  say(`opened: pack "${await text(page, '#rlist .pack b')}", ${await text(page, '#rname')}, tags [${await page.locator('#rtags .tag').allTextContents()}]`);
  await shot('01-opens-on-most-recent-unlabelled');

  say('\n## The SO-101 pack: chips, proposed labels, the player');
  await pickPack(page, SO101);
  await expect.poll(async () => (await chips(page))[0]).toBe('All 21');
  await expect.poll(async () => (await chips(page))[5], { timeout: 10_000 }).toBe(`Flagged ${stats.flagged.length}`);
  say(`chips: ${JSON.stringify(await chips(page))}`);
  await openRun(page, 0);
  say(`run 0: ${await text(page, '#rname')}, tags [${await page.locator('#rtags .tag').allTextContents()}], proposed subtask segments ${await page.locator('#ltask .sg.prop').count()} of ${await page.locator('#ltask .sg').count()}`);
  say(`lane tooltips: ${JSON.stringify(await page.locator('#ltask .sg').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tip)))}`);
  await shot('02-so101-run-0-proposed');

  say('\nFrame stepping with the frame number, both cameras on the same frame');
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'Shift+ArrowRight', 'ArrowLeft', 'Shift+ArrowLeft']) {
    await page.keyboard.press(key);
    await expect.poll(() => settled(page), { timeout: 10_000 }).toBe(true);
    say(`${key.padEnd(16)} -> "${await text(page, '#rframe')}", time "${await text(page, '#rt')}", cameras ${JSON.stringify(await cameras(page))}`);
  }
  expect(await frameNo(page)).toBe(2);

  say('\nEvery other B3 key once');
  await page.keyboard.press(' ');
  await expect.poll(() => frameNo(page), { timeout: 15_000 }).toBeGreaterThan(20);
  await page.keyboard.press(' ');
  await expect.poll(() => settled(page), { timeout: 10_000 }).toBe(true);
  say(`Space, Space      -> played to "${await text(page, '#rframe')}" and paused; cameras ${JSON.stringify(await cameras(page))}`);
  for (const [key, expected] of [['l', '2x'], ['k', '2x'], ['j', '1x'], ['j', '0.5x'], ['k', '0.5x'], ['l', '1x'], ['k', '1x']] as const) {
    await page.keyboard.press(key);
    await expect(page.locator('#rrate')).toHaveText(expected);
    say(`${key.toUpperCase().padEnd(16)} -> speed "${await text(page, '#rrate')}", play button "${await page.locator('#play').getAttribute('aria-label')}"`);
  }
  await page.keyboard.press('k');
  const cuts: number[] = [];
  for (const key of [']', ']', '[']) {
    await page.keyboard.press(key);
    await expect.poll(async () => (await cameras(page))[0].frame === (await frameNo(page)), { timeout: 10_000 }).toBe(true);
    cuts.push(await frameNo(page));
    say(`${key.padEnd(16)} -> "${await text(page, '#rframe')}"`);
  }
  await page.keyboard.press('n');
  say(`N                -> ${await text(page, '#rname')}`);
  await page.keyboard.press('p');
  say(`P                -> ${await text(page, '#rname')}`);
  await expect(page.locator('#rname')).toHaveText('Run #0');
  await page.keyboard.press('e');
  say(`E                -> editor ${(await page.locator('#editp').isVisible()) ? 'open' : 'closed'}, proposed tags in it: ${await page.locator('#editp .ptag').count()}`);
  await page.keyboard.press('e');
  await page.keyboard.press('?');
  await expect(page.locator('#sheet')).toBeVisible();
  say(`?                -> the sheet lists ${await page.locator('#sheet kbd').count()} keys`);
  await shot('03-shortcut-sheet');
  await page.keyboard.press('Escape');

  say('\nUndo and redo: S, F, Ctrl+Z, Ctrl+Shift+Z, each with what the server holds');
  const run0 = so101.runs.find((r) => r.index === 0)!;
  const outcome = async () => (await run(run0.id)).outcome;
  say(`before           -> ${await outcome()}`);
  for (const [key, label, expected] of [['f', 'F', 'failed'], ['s', 'S', 'completed_with_help'], [`${mod}+z`, 'Ctrl+Z', 'failed'], [`${mod}+Shift+z`, 'Ctrl+Shift+Z', 'completed_with_help']] as const) {
    await page.keyboard.press(key);
    await saved(page);
    await expect.poll(outcome, { timeout: 10_000 }).toBe(expected);
    say(`${label.padEnd(16)} -> ${await outcome()}; saved state "${await text(page, '#rsaved')}"; said "${await text(page, '#rlive')}"`);
  }

  say('\nDeep link round trip');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => settled(page), { timeout: 10_000 }).toBe(true);
  const frameThere = await frameNo(page);
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 10_000 }).toMatch(new RegExp(`^#review/.+\\?t=${Number((frameThere / 30).toFixed(2))}$`));
  const link = await page.evaluate(() => location.hash);
  say(`address: ${link} at "${await text(page, '#rframe')}"`);
  const second = await page.context().newPage();
  await second.goto('/' + link);
  await expect(second.locator('#rname')).toHaveText('Run #0', { timeout: 15_000 });
  await expect.poll(async () => Number((await text(second, '#rframe')).slice(2)), { timeout: 15_000 }).toBe(frameThere);
  say(`a second tab opened on that address shows ${await text(second, '#rname')} at "${await text(second, '#rframe')}", pack "${await text(second, '#rlist .pack b')}"`);
  await second.close();

  say('\nCharts with real joint data, named by the dataset');
  await expect(page.locator('#chart-state path').first()).toBeVisible({ timeout: 20_000 });
  say(`joints: ${JSON.stringify(await page.locator('#chart-state .cjoint').allTextContents())}`);
  say(`readout at the play-head: ${await text(page, '#cread')}`);
  await page.locator('#chart-state .cjoint').nth(5).click();
  say(`joint 6 picked: "${await text(page, '#chart-action figcaption b')}", ${await text(page, '#cread')}`);
  await page.locator('#charts').scrollIntoViewIfNeeded();
  await shot('04-charts-real-joints');

  say('\n## Proposed to confirmed: an edit confirms what it touches, C confirms the rest');
  const review = async (id: string) => (await json<{ run: { review: { labelled: boolean; outcome: unknown; task: { source: string; state: string }[] } } }>(page, `/api/runs/${id}`)).run.review;
  const run1 = so101.runs.find((r) => r.index === 1)!;
  await openRun(page, 1);
  say(`run 1 as imported: ${JSON.stringify(await review(run1.id))}`);
  await page.keyboard.press('e');
  await dragTo(page, '.handle[data-lane="task"][data-i="1"]', 0.3, '#ltask');
  await saved(page);
  say(`after moving the end of the first subtask to 30 percent: ${JSON.stringify((await review(run1.id)).task)}; proposed segments on the lane: ${await page.locator('#ltask .sg.prop').count()}`);
  await shot('05-run-1-half-confirmed');
  await page.locator('#play').focus();
  await page.keyboard.press('c');
  await saved(page);
  say(`after C: labelled ${(await review(run1.id)).labelled}; said "${await text(page, '#rlive')}"; Confirm button shown: ${await page.locator('#rconfirm').count()}`);
  expect((await review(run1.id)).labelled).toBe(true);
  await page.keyboard.press('e');

  say('\n## Next unlabelled');
  const visited: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('u');
    visited.push(await text(page, '#rname'));
  }
  say(`U three times from run 1: ${visited.join(', ')} (most recent first, skipping what is labelled)`);

  say('\n## Bulk labeling of a range: runs 4 to 9');
  await row(page, 4).click({ modifiers: ['ControlOrMeta'] });
  await row(page, 9).click({ modifiers: ['Shift'] });
  say(`picked: ${await text(page, '#rbulkn')} [${await page.locator('#rlist .run.sel .nm').allTextContents()}]`);
  await shot('06-range-picked');
  const labelled = async () => Promise.all([4, 5, 6, 7, 8, 9].map(async (e) => (await review(so101.runs.find((r) => r.index === e)!.id)).labelled));
  say(`labelled before: ${JSON.stringify(await labelled())}`);
  await page.locator('#rbulk [data-bulk="confirm"]').click();
  await saved(page);
  say(`bulk Confirm: "${await text(page, '#rbulkdone')}", labelled now ${JSON.stringify(await labelled())}`);
  await page.locator('#rbulkundo').click();
  await saved(page);
  say(`Undo: labelled now ${JSON.stringify(await labelled())}`);
  await page.locator('#rbulk [data-bulk="confirm"]').click();
  await saved(page);
  await page.locator('#rbulk [data-bulk="q4"]').click();
  await saved(page);
  say(`bulk Confirm again and quality 4: "${await text(page, '#rbulkdone')}", labelled ${JSON.stringify(await labelled())}`);
  expect(await labelled()).toEqual(Array(6).fill(true));
  await page.locator('#rbulk [data-bulk="clear"]').click();

  say('\n## Agreement, then a boundary moved on purpose on two labelled runs, the Suspect filter, agreement again');
  const agreement = async () => (await json<{ runs: number; agreement: { subtask: string; agree: number; total: number }[]; suspects: string[] }>(page, '/api/review/agreement'));
  const cells = async () => {
    await page.evaluate(() => (location.hash = '#run'));
    if (!(await page.locator('#plan').evaluate((el) => (el as HTMLDetailsElement).open))) await page.locator('#plan > summary').click();
    await expect(page.locator('#prules .prl li small').first()).toHaveText(/\d+\/\d+ runs/, { timeout: 10_000 });
    const found = await page.locator('#prules .prl li').allTextContents();
    return found;
  };
  const before = await agreement();
  say(`GET /api/review/agreement: ${before.runs} labelled runs, ${JSON.stringify(before.agreement)}, suspects ${before.suspects.length}`);
  say(`Run screen, Rules card: ${JSON.stringify(await cells())}`);
  await shot('07-run-rules-agreement-before');
  await page.evaluate(() => (location.hash = '#review'));
  for (const e of [5, 6]) {
    await openRun(page, e);
    if (!(await page.locator('#editp').isVisible())) await page.keyboard.press('e');
    // The end of the second subtask goes from 42 percent of the run to 60 percent: seconds away from where the rules ended it.
    await dragTo(page, '.handle[data-lane="task"][data-i="2"]', 0.6, '#ltask');
    await saved(page);
  }
  // Run 1 is suspect already: its first boundary was moved in the step above.
  await expect.poll(async () => (await chips(page))[4], { timeout: 10_000 }).toBe(`Suspect ${before.suspects.length + 2}`);
  say(`chips: ${JSON.stringify(await chips(page))}`);
  await page.locator('#rlist [data-f="suspect"]').click();
  say(`Suspect lists: [${await page.locator('#rlist .run .nm').allTextContents()}]; said "${await text(page, '#rlive')}"`);
  await shot('08-suspect-filter');
  await page.locator('#rlist [data-f="all"]').click();
  const after = await agreement();
  say(`GET /api/review/agreement: ${after.runs} labelled runs, ${JSON.stringify(after.agreement)}, suspects ${after.suspects.length}`);
  say(`Run screen, Rules card: ${JSON.stringify(await cells())}`);
  await shot('09-run-rules-agreement-after');
  expect(after.suspects.length).toBe(before.suspects.length + 2);
  await page.evaluate(() => (location.hash = '#review'));

  say('\n## Apply to all runs in range: the boundaries of run 5 for runs 10 to 12');
  await openRun(page, 5);
  await row(page, 10).click({ modifiers: ['ControlOrMeta'] });
  await row(page, 12).click({ modifiers: ['Shift'] });
  const spans = async (e: number) => (await run(so101.runs.find((r) => r.index === e)!.id)).subtask.map((x) => `${x.label} ${x.start}-${x.end}`).join(', ');
  say(`run 5: ${await spans(5)}`);
  say(`run 11 before: ${await spans(11)}`);
  say(`button: "${await text(page, '#rbulk [data-bulk="boundaries"]')}"`);
  await page.locator('#rbulk [data-bulk="boundaries"]').click();
  await saved(page);
  say(`run 11 after: ${await spans(11)}; "${await text(page, '#rbulkdone')}"`);
  await page.locator('#rbulk [data-bulk="clear"]').click();

  say('\n## Quality keys');
  await openRun(page, 2);
  await page.keyboard.press('e');
  for (const key of ['3', '5']) {
    await page.keyboard.press(key);
    await saved(page);
    say(`${key} -> tags [${await page.locator('#rtags .tag').allTextContents()}]; said "${await text(page, '#rlive')}"`);
  }
  await page.locator('#info').click();
  say(`details drawer: quality ${await page.locator('#rquality [aria-checked="true"]').textContent()} checked, "${await text(page, '#rexcl')}"`);
  await shot('10-quality-in-drawer');
  await page.locator('#info').click();

  say('\n## Flagged list and exclude; Train stops counting the run');
  const tsum = async () => {
    await page.evaluate(() => (location.hash = '#train'));
    const found = await text(page, '#tsum');
    await page.evaluate(() => (location.hash = '#review'));
    return found;
  };
  await page.request.post('/api/train/selection', { headers: appHeaders('/api/train/selection'), data: { id: crypto.randomUUID(), kind: 'rec', source: so101.id, on: true } });
  await page.goto('about:blank');
  await page.goto('/#review');
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  await pickPack(page, SO101);
  say(`Train with the whole pack ticked: "${await tsum()}"`);
  await page.locator('#rlist [data-f="flagged"]').click();
  const flaggedRows = await page.locator('#rlist .run .nm').allTextContents();
  say(`Flagged lists: ${JSON.stringify(flaggedRows)} with ${JSON.stringify(await page.locator('#rlist .rflag .muted').allTextContents())}`);
  await shot('11-flagged-list');
  // Train lists the rescued runs of a pack, since the rescue is the DAgger label. Run 12 is a real Hub episode, imported as human-driven.
  const before12 = await tsum();
  await page.locator('#rlist [data-excl="12"]').click();
  await saved(page);
  say(`run 12 (real Hub episode, flagged jerky): button "${await text(page, '#rlist [data-excl="12"]')}"; Train went from "${before12}" to "${await tsum()}"`);
  expect(Number(/^(\d+) episodes/.exec(await tsum())![1])).toBe(Number(/^(\d+) episodes/.exec(before12)![1]) - 1);
  await page.locator('#rlist [data-excl="20"]').click();
  await saved(page);
  const excluded = (await json<{ run: { tr: boolean; review: { excluded: boolean } } }>(page, `/api/runs/${so101.runs.find((r) => r.index === 20)!.id}`)).run;
  say(`run 20 (the near-still one, policy only, so never a Train row): button "${await text(page, '#rlist [data-excl="20"]')}"; GET /api/runs/{id}: tr ${excluded.tr}, excluded ${excluded.review.excluded}`);
  expect([excluded.tr, excluded.review.excluded]).toEqual([false, true]);
  await page.locator('#rlist [data-f="all"]').click();

  say('\n## The replayed episode: the policy action against the sent action, and the recovery and correction split');
  await page.goto(`/#review/${replayedId}?t=6`);
  await expect(page.locator('#vtop')).toHaveAttribute('src', /\/episodes\/.+\.mp4/, { timeout: 15_000 });
  say(`opened by link: pack "${await text(page, '#rlist .pack b')}", ${await text(page, '#rname')} at "${await text(page, '#rframe')}"`);
  await expect(page.locator('#chart-action path').first()).toBeVisible({ timeout: 20_000 });
  say(`action chart: "${await text(page, '#chart-action figcaption b')}", readout ${await text(page, '#cread')}`);
  say('In the replay the recorded action stands for what the policy wanted; from frame 150 a human drives and the sent action is moved away from it (examples/replay_so101.py).');
  await page.locator('#charts').scrollIntoViewIfNeeded();
  await shot('12-policy-against-sent');
  await page.locator('#lanes').scrollIntoViewIfNeeded();
  const drive = async () => (await run(replayedId)).drive.map((d) => `${d.kind} ${d.start}-${d.end}`).join(', ');
  say(`drive as stored: ${await drive()}`);
  const p = await at(page, 0.9, '#ldrive');
  await page.mouse.move(p.x, p.y);
  say(`tooltip at 90 percent of the drive lane: "${await text(page, '#tip')}"`);
  await page.keyboard.press('e');
  await expect(page.locator('#rsplit')).toBeVisible();
  const parts = () => page.locator('#rsplit tbody tr').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent!.trim()).join(' | ')));
  say(`editor rows: ${JSON.stringify(await parts())}`);
  await dragTo(page, '.handle.split', 0.75, '#ldrive');
  await saved(page);
  say(`after dragging the split to 75 percent: ${JSON.stringify(await parts())}; stored: ${await drive()}`);
  await page.locator('.handle.split').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await saved(page);
  say(`Shift+Left on the split handle: ${JSON.stringify(await parts())}; stored: ${await drive()}`);
  await shot('13-recovery-correction-split');
  await page.keyboard.press('e');

  say('\n## The dagger pack: real interventions, no subtasks of this station, so one unlabeled segment and nothing to compare');
  await pickPack(page, DAGGER);
  await expect.poll(async () => (await chips(page))[0]).toBe('All 20');
  say(`chips: ${JSON.stringify(await chips(page))}`);
  const helped = (await Promise.all(dagger.runs.map((r) => run(r.id)))).find((r) => r.drive.length > 1) ?? (await run(dagger.runs[0].id));
  await openRun(page, helped.index);
  say(`run ${helped.index}: outcome ${helped.outcome}, drive ${helped.drive.map((d) => `${d.kind} ${d.start}-${d.end}`).join(', ')}, subtask lane ${JSON.stringify(await page.locator('#ltask .sg').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tip)))}`);
  say(`the dataset has three cameras; the player shows two of them: ${JSON.stringify(await cameras(page))}; tags [${await page.locator('#rtags .tag').allTextContents()}]`);
  await shot('14-dagger-run');

  say('\n## Theme toggle');
  const theme = () => page.evaluate(() => [document.documentElement.dataset.theme ?? 'system', getComputedStyle(document.body).backgroundColor]);
  say(`theme ${JSON.stringify(await theme())}`);
  for (const name of ['light', 'dark']) {
    await page.locator('#theme').click();
    say(`#theme click -> ${JSON.stringify(await theme())}, button "${await page.locator('#theme').getAttribute('aria-label')}"`);
    await shot(`15-theme-${name}`);
  }
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
  say(`after a reload -> ${JSON.stringify(await theme())}`);

  await finish('t4-review.webm');
  say('\nDONE');
}

main().catch((error) => {
  say(`\nFAILED: ${error?.stack ?? error}`);
  process.exit(1);
});
