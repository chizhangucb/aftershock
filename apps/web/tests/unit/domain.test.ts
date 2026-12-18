import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wilson } from '@aftershock/stats';
import {
  DEMO_LEN, RUNS, autoLabel, failureTable, fakeRuns, ids, isRescued, picked, plannerOptions, ratePercent, receipt, rescueFrames,
  resultsOrder, ruleLines, runName, seedDemos, seedModels, seedPacks, seedPlanner, sourceSummary, subOK, successCard, successCount,
  trainName, trainSummary, type Run,
  type Seg,
} from '../../lib/domain';

const pct = (x: number) => (x * 100).toFixed(1);
const packs = seedPacks(4);
const demos = seedDemos();

describe('the real Oct 26 session', () => {
  it('is the prototype runs.js table, value for value', () => {
    const src = readFileSync(new URL('../../../../reference/prototype/runs.js', import.meta.url), 'utf8');
    expect(JSON.stringify(RUNS)).toBe(src.trim().replace(/^const RUNS=/, '').replace(/;$/, ''));
  });

  it('has 40 runs, 31 successes and 9 failures', () => {
    expect(RUNS.length).toBe(40);
    expect(RUNS.filter((r) => r.o === 's').length).toBe(31);
    expect(RUNS.filter((r) => r.o === 'f').length).toBe(9);
  });

  it('fails exactly the nine rescued runs', () => {
    expect(RUNS.filter((r) => r.o === 'f').map((r) => r.e)).toEqual([1, 10, 15, 16, 17, 24, 26, 28, 38]);
    expect(RUNS.filter(isRescued).map((r) => r.e)).toEqual([1, 10, 15, 16, 17, 24, 26, 28, 38]);
  });

  it('has 3119 rescue frames', () => {
    expect(RUNS.reduce((a, r) => a + rescueFrames(r), 0)).toBe(3119);
  });

  it('runs from 08:36 to 09:07', () => {
    expect([RUNS[0].t, RUNS[39].t]).toEqual(['08:36', '09:07']);
  });
});

describe('seed packs', () => {
  it('lists the real session then the three examples', () => {
    expect(packs.map((p) => [p.model, p.planner ?? '', p.day, !!p.ex])).toEqual([
      ['pi0.5 LoRA v2', '', 'Oct 26', false],
      ['pi0.5 LoRA v2', 'Rules', 'Oct 26', true],
      ['pi0.5 LoRA v1b', '', 'Oct 25', true],
      ['pi0.5 LoRA v1', '', 'Oct 24', true],
    ]);
  });

  it('scores 31/40, 17/20, 10/20 and 14/20', () => {
    expect(packs.map((p) => `${successCount(p.runs)}/${p.runs.length}`)).toEqual(['31/40', '17/20', '10/20', '14/20']);
    expect(packs.map((p) => ratePercent(p.runs))).toEqual([78, 85, 50, 70]);
  });

  it('generates the same example runs from the fixed seeds every time', () => {
    const rules = fakeRuns(17, 20, '10:12', 5);
    expect(rules).toEqual(fakeRuns(17, 20, '10:12', 5));
    expect(rules.filter((r) => r.o === 'f').map((r) => r.e)).toEqual([8, 10, 17]);
    expect(rules[0]).toEqual({ e: 0, o: 's', n: 707, t: '10:14', s: [['b', 0, 707]], tr: false });
    expect(rules[8]).toEqual({ e: 8, o: 'f', n: 778, t: '10:27', s: [['b', 0, 489], ['e', 489, 289]], tr: false });
  });

  it('describes what each model trained on', () => {
    expect(packs.map((p) => [p.recipe, p.data, p.prompts])).toEqual([
      ['Teleop', '20 teleop demos', 'Task + 4 subtasks'],
      ['Teleop', '20 teleop demos', 'Task + 4 subtasks'],
      ['Teleop + DAgger', '8 teleop demos + 6 rescues', 'Task + 4 subtasks on 6 of 14 episodes'],
      ['Teleop', '8 teleop demos', 'Task only'],
    ]);
  });

  it('lets a planner steer only models trained with subtask prompts', () => {
    expect(subOK('pi0.5 LoRA v2', packs)).toBe(true);
    expect(subOK('pi0.5 LoRA v1', packs)).toBe(false);
    expect(subOK('smolvla_100', packs)).toBe(false);
  });
});

describe('auto-labeled first pass', () => {
  const run = (e: number): Run => ({ ...RUNS[e], tr: true });

  it('cuts subtasks at 22, 42 and 66 percent', () => {
    expect(autoLabel(run(0), ['reach', 'grasp', 'lift', 'hold']).task).toEqual([
      ['reach', 0, 74], ['grasp', 74, 142], ['lift', 142, 222], ['hold', 222, 337],
    ]);
  });

  it('marks the failure 40 frames before the takeover and guesses the reason from the subtask', () => {
    const labels = autoLabel(run(1), ['reach', 'grasp', 'lift', 'hold']);
    expect(labels.drive).toEqual([['b', 0, 428], ['e', 428, 685]]);
    expect(labels.fail).toBe(388);
    expect(labels.ftype).toBe('Grasp slip');
  });

  it('leaves a clean run without a failure marker', () => {
    expect(autoLabel(run(0), ['reach']).fail).toBeUndefined();
  });

  it('marks no failure on a run that did not fail, whoever drove', () => {
    const names = ['reach', 'grasp', 'lift', 'hold'];
    const helped = autoLabel({ ...run(1), o: 's' }, names);
    expect(helped.drive).toEqual([['b', 0, 428], ['e', 428, 685]]);
    expect([helped.fail, helped.ftype]).toEqual([undefined, undefined]);
    const aborted = autoLabel(run(1), names, false);
    expect([aborted.fail, aborted.ftype]).toEqual([undefined, undefined]);
  });

  it('makes one unlabeled segment when the task says nothing about subtasks, and guesses no reason under it', () => {
    expect(autoLabel(run(0), null).task).toEqual([['', 0, 337]]);
    const failed = autoLabel(run(1), null);
    expect([failed.task, failed.fail, failed.ftype]).toEqual([[['', 0, 685]], 388, undefined]);
  });

  it('keeps the marker and reason of all 28 failed seed runs', () => {
    const names = ['reach', 'grasp', 'lift', 'hold'];
    const all = seedPacks(4).flatMap((p) => p.runs);
    const marked = all.filter((r) => autoLabel(r, names).fail != null);
    expect([all.length, marked.length, marked.every((r) => r.o === 'f'), all.filter((r) => r.o === 'f').length]).toEqual([100, 28, true, 28]);
  });
});

describe('wilson', () => {
  it.each([
    [17, 20, '64.0', '94.8'],
    [16, 20, '58.4', '91.9'],
    [31, 40, '62.5', '87.7'],
  ])('%i of %i is %s to %s percent', (k, n, lo, hi) => {
    const rate = wilson(k, n);
    expect(rate.ok && [pct(rate.value.low), pct(rate.value.high)]).toEqual([lo, hi]);
  });
});

describe('train', () => {
  it('has 20 demos with 11610 frames', () => {
    expect(DEMO_LEN.length).toBe(20);
    expect(DEMO_LEN.reduce((a, n) => a + n, 0)).toBe(11610);
  });

  it('starts with every Oct 28 demo and every real rescue picked', () => {
    expect(sourceSummary('teleop', picked('teleop', packs, demos))).toBe('1 pack · 20 episodes');
    expect(sourceSummary('rec', picked('rec', packs, demos))).toBe('1 pack · 9 rescues');
    // A model run a person drove from the first frame to the last, as an imported dataset is, sits in this card as a demo, not a rescue.
    const imported = { ...packs[0], model: 'imported', runs: [0, 1].map((e) => ({ e, o: 's' as const, n: 225, t: '03:41', s: [['e', 0, 225]] as Seg[], tr: true })) };
    expect(sourceSummary('rec', picked('rec', [imported], demos))).toBe('1 pack · 2 demos');
    expect(sourceSummary('rec', picked('rec', [...packs, imported], demos))).toBe('2 packs · 9 rescues + 2 demos');
    expect(sourceSummary('rec', picked('rec', [{ ...imported, runs: imported.runs.slice(0, 1) }], demos))).toBe('1 pack · 1 demo');
    expect(trainSummary(packs, demos)).toBe('29 episodes · 14,729 frames · 10k steps');
  });

  it('lists one recoveries row per model pack with its rescued runs', () => {
    expect(picked('rec', packs, demos).rows.map((r) => r.runs.length)).toEqual([9, 3, 10, 6]);
  });

  it('suggests the next version in the family', () => {
    const models = seedModels();
    expect(trainName(models, 0, 'lora')).toBe('pi0.5 LoRA v3');
    expect(trainName(models, 0, 'full')).toBe('pi0.5 v1');
    expect(trainName(models, 3, 'lora')).toBe('SmolVLA LoRA v1');
  });
});

describe('results', () => {
  it('shows the range and rescued count under the rate', () => {
    expect(successCard(packs[0].runs)).toMatchObject({ k: 31, n: 40, percent: 78, rescued: 9, note: '95% range 62 to 88% · 9 rescued' });
    expect(successCard(packs[1].runs)?.note).toBe('95% range 64 to 95% · 3 rescued');
  });

  it('groups failures by subtask then reason', () => {
    const names = ['reach', 'grasp', 'lift', 'hold'];
    const runs = packs[0].runs.map((r) => ({ ...r, labels: autoLabel(r, names) }));
    expect(failureTable(runs, names)).toEqual({
      failed: 9,
      rows: [
        { subtask: 'grasp', swatch: 1, first: true, reason: 'No grasp', count: 1, example: { e: 16, seconds: 246 / 30 } },
        { subtask: 'lift', swatch: 2, first: true, reason: 'Grasp slip', count: 3, example: { e: 1, seconds: 388 / 30 } },
        { subtask: 'hold', swatch: 3, first: true, reason: 'Dropped after lift', count: 5, example: { e: 10, seconds: 861 / 30 } },
      ],
    });
  });

  it('writes run ids as ranges', () => {
    expect(ids([0, 1, 2, 3, 7, 9, 10])).toBe('#0–3, #7, #9–10');
  });

  it('prints the receipt of the v1b example', () => {
    expect(receipt(packs[2], packs, demos)).toEqual({
      planner: undefined,
      base: 'pi0.5',
      training: 'LoRA · 10k steps',
      recipe: 'Teleop + DAgger',
      prompts: 'Task + 4 subtasks on 6 of 14 episodes',
      sources: [
        { name: 'Leader arm demos', day: 'Oct 21', ex: true, count: '8 episodes', idsLine: 'Episodes #0–7', frames: '4,140 fr' },
        { name: 'pi0.5 LoRA v1', day: 'Oct 24', ex: true, count: '6 rescues', idsLine: 'Runs #2, #4–5, #12, #15, #18', frames: '1,626 fr' },
      ],
      total: '14 episodes · 5,766 frames',
    });
  });

  it('keeps seed order when nothing is pending', () => {
    expect(resultsOrder(packs)).toEqual([0, 1, 2, 3]);
  });
});

describe('run', () => {
  it('offers planners by setup', () => {
    expect(plannerOptions(seedPlanner())).toEqual([
      { value: '', label: 'No planner', disabled: false },
      { value: 'Rules', label: 'Planner: Rules', disabled: false },
      { value: 'Gemini Flash', label: 'Planner: Gemini Flash', disabled: false },
      { value: 'Claude Haiku', label: 'Planner: Claude Haiku · needs key', disabled: true },
      { value: 'GPT mini', label: 'Planner: GPT mini · needs key', disabled: true },
    ]);
  });

  it('names a run by model and planner', () => {
    expect(runName('smolvla_100', '')).toBe('smolvla_100');
    expect(runName('pi0.5 LoRA v2', 'Rules')).toBe('pi0.5 LoRA v2 + Rules');
  });

  it('shows the agreement the server counted for each rule, and no number before it has said', () => {
    const counted = [{ subtask: 'reach', agree: 31, total: 40 }, { subtask: 'hold', agree: 40, total: 40 }];
    expect(ruleLines(['reach', 'hold', 'carry'], counted).map((l) => l.agree)).toEqual(['31/40 runs', '40/40 runs', '0/0 runs']);
    expect(ruleLines(['reach', 'carry'], counted).map((l) => l.ends)).toEqual(['ends when the gripper is open and within 2 cm of the cap', 'ends when the gripper and joints settle for 0.5 s']);
    expect(ruleLines(['hold'], null)[0].agree).toBe('');
  });
});
