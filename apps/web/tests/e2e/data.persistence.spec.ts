import type { Page } from '@playwright/test';
import type { AppServer } from './app-server';
import { chipsAre, advance, expect, open, saved, test } from './harness';

// What the database keeps: a real browser on the built app, `next start` on a real seeded Postgres.
// Every test makes changes through the screens, then looks at them again after a reload, and after the server
// has been stopped and started on the same database, which stands in for a redeploy.

test.use({ viewport: { width: 1280, height: 720 } });

async function reload(page: Page) {
  await saved(page);
  await page.reload();
  await page.locator('html[data-mode]').waitFor({ state: 'attached' });
}

/** Runs `see` on the page as changed, after a reload, and after a server restart. */
async function survives(page: Page, appServer: AppServer | null, see: () => Promise<void>) {
  await see();
  await reload(page);
  await see();
  await saved(page);
  await appServer!.restart();
  await reload(page);
  await see();
}

async function nav(page: Page, route: string) {
  await page.locator(`nav a[href="#${route}"]`).click();
  await expect(page.locator(`#v-${route}`)).toBeVisible();
}

const blur = (page: Page) => page.locator('.stn h2').click();
const retype = async (page: Page, selector: string, text: string) => {
  await page.locator(selector).click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
};

test('Station: tasks, subtasks, the task in use, the robot and a recorded demo are kept', { tag: '@station' }, async ({ page, appServer }) => {
  await open(page, '/#station');
  await retype(page, '#tasks > li:nth-child(2) [data-i]', 'Rack the tube');
  await blur(page);
  await page.locator('[data-sa="0"]').click();
  await page.keyboard.type('Lower');
  await page.keyboard.press('Enter');
  await blur(page);
  await retype(page, '[data-s="0.1"]', 'Pinch');
  await blur(page);
  await page.locator('[data-sc="0.3"]').hover();
  await page.locator('[data-sx="0.3"]').click();
  await page.locator('[data-sc="0.0"]').click();
  await retype(page, '[data-dw="0.0"]', 'Bring the open gripper over the cap.');
  await blur(page);
  await page.locator('[data-u="1"]').click();
  await page.locator('[data-rec="1"]').click();
  await advance(page, 2100);
  await page.locator('#autobtn').click();
  await page.locator('#setmenu [data-r="koch"]').click();
  await page.locator('#autobtn').click();
  await page.locator('#setmenu [data-p="server"]').click();

  await survives(page, appServer, async () => {
    await expect(page.locator('#tasks [data-i]')).toHaveText(['Pick up the tube by the cap and lift it', 'Rack the tube']);
    await expect(page.locator('#tasks > li').nth(0).locator('.subs [data-s]')).toHaveText(['reach', 'pinch', 'lift', 'lower']);
    await expect(page.locator('#tasks .use')).toHaveText(['Use', 'in use']);
    await expect(page.locator('header .ds')).toHaveText('Current task: Rack the tube · SO-101');
    await expect(page.locator('#tasks > li').nth(1).locator('.demo video')).toHaveAttribute('src', 'img/demo_t0.mp4');
    await blur(page);
    await page.locator('[data-sc="0.0"]').click();
    await expect(page.locator('[data-dw="0.0"]')).toHaveText('Bring the open gripper over the cap.');
    await expect(page.locator('.hwi.arm .rn')).toHaveText(['Koch v1.1 · not set up', 'Koch v1.1 · not set up']);
    await page.locator('#autobtn').click();
    await expect(page.locator('#setmenu [data-r][aria-checked="true"]')).toHaveText('Koch v1.1');
    await expect(page.locator('#setmenu [data-p][aria-checked="true"]')).toHaveText('A model server');
    await page.keyboard.press('Escape');
  });

  // The rename reached the labels of every run that has the subtask, in every pack.
  await nav(page, 'review');
  await expect(page.locator('#ltask .sg').nth(1)).toHaveAttribute('data-tip', 'Pinch · 5.0 s to 9.6 s');
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist .pmenu [data-pack="2"]').click();
  await expect(page.locator('#ltask .sg').nth(1)).toHaveAttribute('data-tip', /^Pinch · /);
});

test('Run setup: criteria, a planner key and imported rules are kept', { tag: '@run' }, async ({ page, appServer }) => {
  await open(page, '/#run');
  await page.locator('#critsum').click();
  await retype(page, '#cok li:nth-child(2) span', 'The tube comes up 5 cm.');
  await retype(page, '#cstep li:nth-child(1) b', 'Frozen');
  await page.locator('[data-add="cok"]').click();
  await page.locator('#plan > summary').click();
  await page.locator('#pllm li').nth(1).getByRole('button', { name: 'Add API key' }).click();
  await page.locator('#pkin').fill('not-a-real-key');
  await page.locator('#pllm li').nth(1).getByRole('button', { name: 'Save' }).click();
  await page.locator('#prules [data-ri]').click();

  const rows = (group: string) => page.locator(`#${group} li`).evaluateAll((lis) => lis.map((li) => [li.querySelector('b')!.textContent, li.querySelector('span')!.textContent]));
  await survives(page, appServer, async () => {
    expect(await rows('cstep')).toEqual([
      ['Frozen', 'The arm stops making progress, for example hovering over the tube without closing, for 10 s.'],
      ['Too long', 'The pick is still not done after about 30 s.'],
    ]);
    expect(await rows('cok')).toEqual([
      ['Grip', 'The gripper closes on the tube body, about a third of the way down from the cap.'],
      ['Lift', 'The tube comes up 5 cm.'],
      ['Hold', 'It stays up for 2 s without slipping.'],
      ['New', 'Describe it in plain words'],
    ]);
    await expect(page.locator('#pllm li').nth(1).locator('.pst')).toHaveText('Connected~$3/h est.');
    await expect(page.locator('#planner option')).toHaveText(['No planner', 'Planner: Rules', 'Planner: Gemini Flash', 'Planner: Claude Haiku', 'Planner: GPT mini · needs key']);
    await expect(page.locator('#prules .mono')).toHaveText('planner_rules.py');
    expect(await page.content()).not.toContain('not-a-real-key');
  });
});

const row = (page: Page, e: number) => page.locator(`#rlist .run[data-e="${e}"]`);
const cells = (page: Page, table: number, r: number) => page.locator('#editp table').nth(table).locator('tbody tr').nth(r).locator('td');

async function dragTo(page: Page, handle: string, frac: number) {
  const box = (await page.locator(handle).boundingBox())!;
  const lanes = (await page.locator('#lanes').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(Math.round(lanes.x + lanes.width * frac), box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
}

async function rename(page: Page, name: string) {
  await page.locator('#rname').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
}

test('Review: the name, the outcome, boundaries, subtask rows, the failure marker and its reason are kept', { tag: '@review' }, async ({ page, appServer }) => {
  await open(page, '/?edit#review');
  await rename(page, 'Slip at lift');
  await dragTo(page, '#ltask .handle[data-i="1"]', 0.2);
  await dragTo(page, '#ldrive .handle:not(.split)', 0.4);
  await dragTo(page, '#fmark', 0.3);
  const reason = page.locator('#editp .fsec .rsel');
  await reason.click();
  await page.locator('#editp .fsec .dmenu').getByRole('menuitemradio').nth(1).click();
  await reason.click();
  await page.locator('#editp .fsec .dmenu .addr').click();
  await page.locator('#editp .fsec .dmenu .newr').fill('Tube rolled');
  await page.locator('#editp .fsec .dmenu .newr').press('Enter');
  const cell = page.locator('#editp .tcell');
  await cell.nth(3).locator('.rsel').click();
  await cell.nth(3).locator('.dmenu .addr').click();
  await cell.nth(3).locator('.dmenu .newr').fill('regrasp');
  await cell.nth(3).locator('.dmenu .newr').press('Enter');
  await page.locator('#editp .tdel').nth(2).click();
  await page.locator('#addseg').click();

  await row(page, 0).click();
  await page.locator('#rfail').click();
  await row(page, 10).click();
  await page.locator('#rok').click();

  await survives(page, appServer, async () => {
    await row(page, 1).click();
    await expect(page.locator('#rname')).toHaveText('Slip at lift');
    await expect(row(page, 1).locator('.nm')).toHaveText('Slip at lift');
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await expect(cells(page, 0, 0)).toHaveText(['Policy', '0.0 s', '9.1 s', '9.1 s', '274 f', '']);
    await expect(cells(page, 0, 1)).toHaveText(['Rescue', '9.1 s', '22.8 s', '13.7 s', '411 f', '']);
    await expect(page.locator('#editp .tcell .rsel')).toHaveText([/^reach\s*$/, /^grasp\s*$/, /^regrasp\s*$/, /^lift\s*$/]);
    await expect(cells(page, 0, 3)).toHaveText([/^reach/, '0.0 s', '4.6 s', '4.6 s', '137 f', '×']);
    await expect(cells(page, 0, 4)).toHaveText([/^grasp/, '4.6 s', '15.1 s', '10.5 s', '315 f', '×']);
    await expect(cells(page, 0, 5)).toHaveText([/^regrasp/, '15.1 s', '19.0 s', '3.9 s', '117 f', '×']);
    await expect(cells(page, 0, 6)).toHaveText([/^lift/, '19.0 s', '22.8 s', '3.9 s', '116 f', '×']);
    await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Tube rolled · 6.9 s');
    await expect(cells(page, 1, 0)).toHaveText(['6.9 s', 'grasp', /^Tube rolled/]);
    await page.locator('#editp .fsec .rsel').click();
    await expect(page.locator('#editp .fsec .dmenu').getByRole('menuitemradio')).toHaveText(['Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach", 'Tube rolled ✓']);
    await page.locator('#rwhen').click();

    await row(page, 0).click();
    await expect(page.locator('#rfail')).toHaveClass('btn bad on');
    await expect(row(page, 0).locator('.dot')).toHaveClass('dot f');
    await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Failed · 5.6 s');
    await row(page, 10).click();
    await expect(page.locator('#rok')).toHaveClass('btn ok on');
    // Run #10 was rescued, so its success is one with help.
    await expect(row(page, 10).locator('.dot')).toHaveClass('dot s h');
    await chipsAre(page, [40, 9, 9], [40, 30, 1, 9]);
  });

  // The subtask typed in the editor became a subtask of the task in use.
  await nav(page, 'station');
  await expect(page.locator('#tasks > li').nth(0).locator('.subs [data-s]')).toHaveText(['reach', 'grasp', 'lift', 'hold', 'regrasp']);
});

const original = async (page: Page) => {
  await expect(page.locator('#rname')).toHaveText('Run #1');
  await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  await expect(page.locator('#rok')).toHaveClass(/^btn ok ?$/);
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 5.0 s');
  await expect(page.locator('#ltask .sg').nth(1)).toHaveAttribute('data-tip', 'Grasp · 5.0 s to 9.6 s');
  await expect(page.locator('#ldrive .sg').nth(1)).toHaveAttribute('data-tip', 'Rescue · 14.3 s to 22.8 s');
  await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'Grasp slip · 12.9 s');
};

async function threeEdits(page: Page) {
  await open(page, '/?edit#review');
  await original(page);
  await rename(page, 'Slip at lift');
  await dragTo(page, '#ltask .handle[data-i="1"]', 0.2);
  await page.locator('#rok').click();
  await expect(page.locator('#rname')).toHaveText('Slip at lift');
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 4.6 s');
  await expect(page.locator('#rok')).toHaveClass('btn ok on');
}

async function undoThree(page: Page) {
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#rfail')).toHaveClass('btn bad on');
  await expect(page.locator('#rname')).toHaveText('Slip at lift');
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 4.6 s');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 5.0 s');
  await expect(page.locator('#rname')).toHaveText('Slip at lift');

  await page.keyboard.press('ControlOrMeta+z');
  await original(page);
  await expect(row(page, 1).locator('.nm')).toHaveText('#1');
}

test.describe('Review undo', { tag: '@review' }, () => {
  test('Cmd/Ctrl+Z three times takes back three edits, newest first, and the result is what the database holds', async ({ page, appServer }) => {
    await threeEdits(page);
    await undoThree(page);

    // A fourth undo has nothing left to take back.
    await page.keyboard.press('ControlOrMeta+z');
    await saved(page);
    await original(page);
    await survives(page, appServer, () => original(page));
  });

  test('edits made before a reload are undone after it', async ({ page }) => {
    await threeEdits(page);
    await reload(page);
    // The run is a success now, so Review opens on another run; undo works on the run that is open.
    await row(page, 1).click();
    await expect(page.locator('#rname')).toHaveText('Slip at lift');
    await expect(page.locator('#rok')).toHaveClass('btn ok on');
    await undoThree(page);
    await reload(page);
    await original(page);
  });

  test('Cmd/Ctrl+Z while typing a name edits the text and takes back no saved edit', async ({ page }) => {
    await open(page, '/?edit#review');
    await dragTo(page, '#ltask .handle[data-i="1"]', 0.2);
    await page.locator('#rname').click();
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('Enter');
    await reload(page);
    await expect(page.locator('#ltask .sg').nth(0)).toHaveAttribute('data-tip', 'Reach · 0.0 s to 4.6 s');
  });
});

test('Train: picked packs and episodes are kept, and Train makes the model and its pack that has not run yet', { tag: '@train' }, async ({ page, appServer }) => {
  await open(page, '/#train');
  await page.locator('[data-open="teleop"]').click();
  await page.locator('[data-open="teleop0"]').click();
  await page.locator('[data-run="teleop:0:0"]').uncheck();
  await page.locator('[data-pk="teleop:1"]').check();
  await page.locator('[data-open="rec"]').click();
  await page.locator('[data-open="rec0"]').click();
  await page.locator('[data-run="rec:0:16"]').uncheck();
  // Which cards are open is not kept, so a reload closes them.
  const expand = async (key: string) => {
    const card = page.locator(`[data-open="${key}"]`);
    if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click();
  };
  await survives(page, appServer, async () => {
    await expect(page.locator('#tsum')).toHaveText('35 episodes · 16,879 frames · 10k steps');
    for (const key of ['teleop', 'teleop0', 'rec', 'rec0']) await expand(key);
    await expect(page.locator('[data-run="teleop:0:0"]')).not.toBeChecked();
    await expect(page.locator('[data-run="teleop:0:1"]')).toBeChecked();
    await expect(page.locator('[data-pk="teleop:1"]')).toBeChecked();
    await expect(page.locator('[data-run="rec:0:16"]')).not.toBeChecked();
    await expect(page.locator('[data-run="rec:0:17"]')).toBeChecked();
  });

  await page.locator('#create').click();
  await expect(page.locator('#made')).toContainText('✓ Training pi0.5 LoRA v3');
  await survives(page, appServer, async () => {
    await expect(page.locator('#tbase option')).toHaveText(['pi0.5 LoRA v3', 'pi0.5 LoRA v2 (current)', 'pi0.5 LoRA v1b', 'pi0.5 · base', 'SmolVLA · base', 'Dream-1 · base']);
    await nav(page, 'run');
    // The list ends with the way into an A/B session (SPEC B14).
    await expect(page.locator('#model option')).toHaveText(['pi0.5 LoRA v3', 'pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100', 'A/B session…']);
    await nav(page, 'results');
    const trained = page.locator('.xpack').filter({ hasText: 'pi0.5 LoRA v3' });
    await expect(trained.locator('small')).toHaveText('Not run yet');
    await trained.locator('[data-xp]').click();
    await page.locator('#rbtn').click();
    await expect(page.locator('#xstage')).toContainText('RecipeTeleop + DAgger');
    await expect(page.locator('#xstage')).toContainText('Episodes #1–19');
    await expect(page.locator('#xstage')).toContainText('Runs #1, #10, #15, #17, #24, #26, #28, #38');
    await expect(page.locator('#xstage')).toContainText('Total35 episodes · 16,879 frames');
    await page.locator('#rbtn').click();
    await nav(page, 'train');
  });
});

test('Run: a finished run is kept in the pack of the model and planner that ran it', { tag: '@run' }, async ({ page, appServer }) => {
  const runOnce = async (outcome: '#lok' | '#lfail', takeOver = false) => {
    await page.locator('#lrun').click();
    await advance(page, 2000);
    if (takeOver) {
      await page.locator('#ltake').click();
      await advance(page, 1000);
    }
    await page.locator('#lrun').click();
    await page.locator(outcome).click();
    await expect(page.locator('#lpill')).toHaveText('Ready');
  };
  const packMenu = async () => {
    await nav(page, 'review');
    await page.locator('#rlist .pack').click();
    return page.locator('#rlist .pmenu').getByRole('menuitemradio');
  };

  const driveLane = () => page.locator('#ldrive .sg').evaluateAll((segs) => segs.map((s) => (s as HTMLElement).dataset.tip));

  await open(page, '/#run');
  await runOnce('#lok');
  await page.locator('#planner').selectOption('Rules');
  await runOnce('#lfail', true);

  await survives(page, appServer, async () => {
    const items = await packMenu();
    await expect(items.locator('small')).toHaveText(['Oct 26 · 41 runs', 'Oct 26 · 20 runs', 'Oct 25 · 20 runs', 'Oct 24 · 20 runs', 'Today · 1 run']);
    await expect(items.locator('b')).toHaveText(['pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules example', 'pi0.5 LoRA v1b example', 'pi0.5 LoRA v1 example', 'pi0.5 LoRA v2 + Rules']);
    await items.nth(0).click();
    await row(page, 40).click();
    await expect(page.locator('#rname')).toHaveText('Run #40');
    await expect(page.locator('#rwhen')).toHaveText('Oct 26, 15:00');
    await expect(row(page, 40).locator('.dot')).toHaveClass('dot s');
    expect(await driveLane()).toEqual(['Policy · 0.0 s to 2.0 s']);

    await page.locator('#rlist .pack').click();
    await page.locator('#rlist .pmenu').getByRole('menuitemradio').nth(4).click();
    await chipsAre(page, [1, 1, 1], [1, 0, 0, 1]);
    await expect(page.locator('#rwhen')).toHaveText('Today, 15:00');
    expect(await driveLane()).toEqual(['Policy · 0.0 s to 2.0 s', 'Rescue · 2.0 s to 3.0 s']);
    // The first pass put the marker 40 frames before the takeover, inside grasp.
    // The marker and its reason are the first pass's, a proposal until someone confirms them.
    await expect(page.locator('#fmark')).toHaveAttribute('data-tip', 'No grasp · proposed · 0.7 s');
    await nav(page, 'run');
  });

  // After the reloads the page and the server still agree on which pack is today's: the next run joins it.
  await page.locator('#planner').selectOption('Rules');
  await runOnce('#lok');
  await survives(page, appServer, async () => {
    const items = await packMenu();
    await expect(items.locator('small')).toHaveText(['Oct 26 · 41 runs', 'Oct 26 · 20 runs', 'Oct 25 · 20 runs', 'Oct 24 · 20 runs', 'Today · 2 runs']);
    await page.keyboard.press('Escape');
    await page.locator('#rwhen').click();
  });
});

test('My account: a new API key works, the one before it stops working, and a reload shows only its last four characters', { tag: '@account' }, async ({ page, baseURL }) => {
  const whoami = (key: string) => page.request.get(`${baseURL}/api/v1/whoami`, { headers: { authorization: `Bearer ${key}` } });
  const shownKey = async () => {
    await expect(page.locator('#key')).toHaveText(/^aftr_[A-Za-z0-9_-]{32}$/);
    await expect(page.locator('#keynote')).toHaveText('copy it now, it is shown once');
    return page.locator('#key').innerText();
  };

  await open(page, '/#account');
  await expect(page.locator('#key')).toHaveText('aftr_••••••••3f9c');
  await expect(page.locator('#keynote')).toHaveText('shown once');

  await page.locator('#newkey').click();
  const first = await shownKey();
  const asFirst = await whoami(first);
  expect(asFirst.status()).toBe(200);
  expect(await asFirst.json()).toMatchObject({ company: { name: 'Chad Tube Pick' }, stations: [{ name: 'so101-01' }] });

  await page.locator('#newkey').click();
  await expect(page.locator('#key')).not.toHaveText(first);
  const second = await shownKey();
  expect((await whoami(first)).status()).toBe(401);
  expect((await whoami(second)).status()).toBe(200);

  await reload(page);
  await expect(page.locator('#key')).toHaveText(`aftr_••••••••${second.slice(-4)}`);
  await expect(page.locator('#keynote')).toHaveText('shown once');
  for (const html of [await page.content(), await (await page.request.get(`${baseURL}/`)).text()]) {
    expect(html).toContain(`aftr_••••••••${second.slice(-4)}`);
    expect(html).not.toContain(second);
    expect(html).not.toContain(first);
  }
  expect((await whoami(second)).status()).toBe(200);
});

test('the details drawer shows the run, its pack day, batch and model from the database', { tag: '@review' }, async ({ page }) => {
  await open(page, '/#review');
  await page.locator('#info').click();
  const drawer = page.locator('#drawer');
  await expect(drawer.locator('dt')).toHaveText(['Run', 'Started', 'Length', 'Batch', 'Model', 'Takeover']);
  await expect(drawer.locator('dd')).toHaveText(['#1', 'Oct 26, 08:37', '22.8 s · 685 frames', 'round 2b', 'pi0.5 LoRA v2', '14.3 s']);

  // A pack nobody named a batch for has no Batch line, and shows its own day and model.
  await page.locator('#rlist .pack').click();
  await page.locator('#rlist .pmenu').getByRole('menuitemradio').nth(2).click();
  await row(page, 0).click();
  await expect(drawer.locator('dt')).toHaveText(['Run', 'Started', 'Length', 'Model']);
  await expect(drawer.locator('dd')).toHaveText(['#0', 'Oct 25, 21:12', '21.0 s · 629 frames', 'pi0.5 LoRA v1b']);
});
