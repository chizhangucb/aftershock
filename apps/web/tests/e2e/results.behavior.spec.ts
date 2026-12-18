import { expect, open, test } from './harness';
import { TARGET } from './target';

test.use({ viewport: { width: 1280, height: 720 } });

const TAG = { tag: '@results' };

test('the pack list shows name, day, run count and success percent in seed order', TAG, async ({ page }) => {
  await open(page, '/#results');
  await expect(page.locator('.xpack .pk b')).toHaveText(['pi0.5 LoRA v2', 'pi0.5 LoRA v2 + Rules', 'pi0.5 LoRA v1b', 'pi0.5 LoRA v1']);
  await expect(page.locator('.xpack .pk small')).toHaveText(['Oct 26 · 40 runs', 'Oct 26 · 20 runs · example', 'Oct 25 · 20 runs · example', 'Oct 24 · 20 runs · example']);
  // The app puts the count and the range under the percent (SPEC B6, allowed-differences.ts); the percent itself is the prototype's.
  await expect(page.locator(TARGET === 'app' ? '.xpack .xrate b' : '.xpack .xrate')).toHaveText(['78%', '85%', '50%', '70%']);
  await expect(page.locator('.xpack.on .pk b')).toHaveText('pi0.5 LoRA v2');
  await expect(page.locator('#xlist .run')).toHaveCount(0);
});

test('the caret expands a pack to its runs and a run opens in Review', TAG, async ({ page }) => {
  await open(page, '/#results');
  const caret = page.locator('[data-xo="1"]');
  await expect(caret).toHaveAccessibleName('Show runs');
  await expect(caret).toHaveAttribute('aria-expanded', 'false');
  await caret.click();
  await expect(caret).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.xpack.on .pk b')).toHaveText('pi0.5 LoRA v2');
  await expect(page.locator('#xlist .run')).toHaveCount(20);
  await expect(page.locator('#xlist .run .nm')).toHaveText(Array.from({ length: 20 }, (_, e) => `#${e}`));
  await expect(page.locator('#xlist .run .t').first()).toHaveText('10:14');
  await expect(page.locator('#xlist .run .t').nth(19)).toHaveText('10:44');
  await expect(page.locator('#xlist .run').first()).toHaveAttribute('title', 'Open in Review');
  await expect(page.locator('#xlist .run .dot.f')).toHaveCount(3);
  await expect(page.locator('[data-xr="1:0"] .bar i')).toHaveClass(['b']);
  await expect(page.locator('[data-xr="1:0"] .bar i')).toHaveAttribute('style', /width:\s?100%/);

  await page.locator('[data-xo="0"]').click();
  await expect(page.locator('#xlist .run')).toHaveCount(60);
  await caret.click();
  await expect(page.locator('#xlist .run')).toHaveCount(40);
  await page.locator('[data-xo="0"]').click();
  await expect(page.locator('#xlist .run')).toHaveCount(0);

  await caret.click();
  await page.locator('[data-xr="1:3"]').click();
  await expect(page).toHaveURL(/#review$/);
  await expect(page.locator('#v-review')).toHaveJSProperty('hidden', false);
  await expect(page.locator('#v-results')).toBeHidden();
  await expect(page.locator('nav a[aria-current]')).toHaveText('Review');
});

test('the stage header names the pack, tags an example and shows the day', TAG, async ({ page }) => {
  await open(page, '/#results');
  await expect(page.locator('#xstage .rhead')).toHaveText('Model runpi0.5 LoRA v2Oct 26');
  await expect(page.locator('#xstage .rhead .dtag')).toHaveText('Model run');
  await expect(page.locator('#xstage .rhead .tag')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Training receipt' })).toHaveId('rbtn');
  await expect(page.locator('#rbtn')).toHaveAttribute('title', 'Training receipt');

  await page.locator('[data-xp="1"]').click();
  await expect(page.locator('.xpack.on .pk b')).toHaveText('pi0.5 LoRA v2 + Rules');
  await expect(page.locator('#xstage .rhead')).toHaveText('Model runpi0.5 LoRA v2 + RulesexampleOct 26');
  await expect(page.locator('#xstage .rhead .tag')).toHaveText('example');
  await page.locator('[data-xp="2"]').click();
  await expect(page.locator('#xstage .rhead')).toHaveText('Model runpi0.5 LoRA v1bexampleOct 25');
});

const CARDS = [
  { pack: 0, big: '78%', runs: '31 of 40 runs', note: '95% range 62 to 88% · 9 rescued', left: 62.4966, width: 25.1874, pt: 77.5 },
  { pack: 1, big: '85%', runs: '17 of 20 runs', note: '95% range 64 to 95% · 3 rescued', left: 63.9577, width: 30.8056, pt: 85 },
  { pack: 2, big: '50%', runs: '10 of 20 runs', note: '95% range 30 to 70% · 10 rescued', left: 29.9295, width: 40.141, pt: 50 },
  { pack: 3, big: '70%', runs: '14 of 20 runs', note: '95% range 48 to 85% · 6 rescued', left: 48.1023, width: 37.3502, pt: 70 },
];

test('the Success rate card shows the percent, the count, the range bar and the note', TAG, async ({ page }) => {
  await open(page, '/#results');
  const card = page.locator('#xstage .xcard').first();
  const percent = (style: string | null, prop: string) => Number(new RegExp(`${prop}:\\s?([\\d.]+)%`).exec(style ?? '')?.[1]);
  for (const c of CARDS) {
    await page.locator(`[data-xp="${c.pack}"]`).click();
    await expect(card.locator('h4')).toHaveText('Success rate');
    await expect(card.locator('.xbig b')).toHaveText(c.big);
    await expect(card.locator('.xbig span')).toHaveText(c.runs);
    await expect(card.locator('.xnote')).toHaveText(c.note);
    await expect(card.locator('.ci .track')).toHaveCount(1);
    const rng = await card.locator('.ci .rng').getAttribute('style');
    expect(percent(rng, 'left')).toBeCloseTo(c.left, 3);
    expect(percent(rng, 'width')).toBeCloseTo(c.width, 3);
    expect(percent(await card.locator('.ci .pt').getAttribute('style'), 'left')).toBe(c.pt);
  }
});

const FAILURES = [
  { pack: 0, failed: '9 failed', rows: [['Grasp', 'No grasp', '1'], ['Lift', 'Grasp slip', '3'], ['Hold', 'Dropped after lift', '5']], sw: ['sw t1', 'sw t2', 'sw t3'], bars: [6.6667, 20, 33.3333] },
  { pack: 1, failed: '3 failed', rows: [['Lift', 'Grasp slip', '3']], sw: ['sw t2'], bars: [60] },
  { pack: 2, failed: '10 failed', rows: [['Lift', 'Grasp slip', '10']], sw: ['sw t2'], bars: [60] },
  { pack: 3, failed: '6 failed', rows: [['Grasp', 'No grasp', '2'], ['Lift', 'Grasp slip', '4']], sw: ['sw t1', 'sw t2'], bars: [20, 40] },
];

test('the Failure analysis table groups failed runs by subtask and reason', TAG, async ({ page }) => {
  await open(page, '/#results');
  const card = page.locator('#xstage .xcard').nth(1);
  for (const f of FAILURES) {
    await page.locator(`[data-xp="${f.pack}"]`).click();
    await expect(card.locator('h4')).toHaveText(`Failure analysis ${f.failed}`);
    await expect(card.locator('thead th')).toHaveText(['Subtask', 'Reason', 'Runs']);
    await expect(card.locator('tbody tr')).toHaveCount(f.rows.length);
    for (const [i, row] of f.rows.entries()) await expect(card.locator('tbody tr').nth(i).locator('td')).toHaveText(row);
    await expect(card.locator('tbody .sw')).toHaveClass(f.sw);
    const bars = await card.locator('tbody .xbar').evaluateAll((els) => els.map((el) => parseFloat((el as HTMLElement).style.width)));
    expect(bars.length).toBe(f.bars.length);
    bars.forEach((w, i) => expect(w).toBeCloseTo(f.bars[i], 3));
  }
});

test('the receipt button toggles the training receipt with every line', TAG, async ({ page }) => {
  await open(page, '/#results');
  const button = page.locator('#rbtn');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#rcpt')).toHaveCount(0);
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#rcpt .rs')).toHaveText('Data');
  await expect(page.locator('#rcpt hr')).toHaveCount(2);
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'Base modelpi0.5',
    'TrainingLoRA · 10k steps',
    'RecipeTeleop',
    'PromptsTask + 4 subtasks',
    /^Leader arm demos · Oct 28\s*20 episodes$/,
    'Episodes #0–1911,610 fr',
    'Total20 episodes · 11,610 frames',
  ]);

  await page.locator('[data-xp="1"]').click();
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'PlannerRules',
    'Base modelpi0.5',
    'TrainingLoRA · 10k steps',
    'RecipeTeleop',
    'PromptsTask + 4 subtasks',
    /^Leader arm demos · Oct 28\s*20 episodes$/,
    'Episodes #0–1911,610 fr',
    'Total20 episodes · 11,610 frames',
  ]);

  await page.locator('[data-xp="2"]').click();
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'Base modelpi0.5',
    'TrainingLoRA · 10k steps',
    'RecipeTeleop + DAgger',
    'PromptsTask + 4 subtasks on 6 of 14 episodes',
    /^Leader arm demos · Oct 21 example\s*8 episodes$/,
    'Episodes #0–74,140 fr',
    /^pi0\.5 LoRA v1 · Oct 24 example\s*6 rescues$/,
    'Runs #2, #4–5, #12, #15, #181,626 fr',
    'Total14 episodes · 5,766 frames',
  ]);
  await expect(page.locator('#rcpt .rsrc .tag')).toHaveText(['example', 'example']);

  await page.locator('[data-xp="3"]').click();
  await expect(page.locator('#rcpt .rr')).toHaveText([
    'Base modelpi0.5',
    'TrainingLoRA · 10k steps',
    'RecipeTeleop',
    'PromptsTask only',
    /^Leader arm demos · Oct 21 example\s*8 episodes$/,
    'Episodes #0–74,140 fr',
    'Total8 episodes · 4,140 frames',
  ]);

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#rcpt')).toHaveCount(0);
});

test.describe('below 760px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the list and the stage are two steps joined by the Model runs back button', TAG, async ({ page }) => {
    await open(page, '/#results');
    await expect(page.locator('#xlist')).toBeVisible();
    await expect(page.locator('#v-results .stage')).toBeHidden();
    await expect(page.locator('#v-results')).not.toHaveClass(/\bdetail\b/);

    await page.locator('[data-xo="3"]').click();
    await expect(page.locator('#xlist .run')).toHaveCount(20);
    await expect(page.locator('#xlist')).toBeVisible();

    await page.locator('[data-xp="3"]').click();
    await expect(page.locator('#v-results')).toHaveClass(/\bdetail\b/);
    await expect(page.locator('#xlist')).toBeHidden();
    await expect(page.locator('#v-results .stage')).toBeVisible();
    await expect(page.locator('#xstage .rhead')).toHaveText('Model runpi0.5 LoRA v1exampleOct 24');
    await expect(page.locator('#xback')).toBeVisible();
    await expect(page.locator('#xback')).toHaveText('‹ Model runs');
    expect(await page.evaluate(() => scrollY)).toBe(0);

    await page.locator('#xback').click();
    await expect(page.locator('#v-results')).not.toHaveClass(/\bdetail\b/);
    await expect(page.locator('#xlist')).toBeVisible();
    await expect(page.locator('#v-results .stage')).toBeHidden();
    await expect(page.locator('.xpack.on .pk b')).toHaveText('pi0.5 LoRA v1');
  });
});

test('at desktop width the back button stays hidden and both panes show', TAG, async ({ page }) => {
  await open(page, '/#results');
  await expect(page.locator('#xback')).toBeHidden();
  await expect(page.locator('#xlist')).toBeVisible();
  await expect(page.locator('#v-results .stage')).toBeVisible();
});
