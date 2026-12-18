import { describe, expect, it } from 'vitest';
import type { ApiAbSession, ApiAbSlot, ApiStationResults, RunOutcome } from '../../lib/contract';
import {
  abCard, abPairs, autoLabel, blockLines, compareCard, failuresCard, compareChoices, compareCountsOf, completedSubtasks, completionSeconds, countedRuns, firstRescueSeconds, outcomeCountsOf, outcomesCard,
  packRate, pairedCountsOf, progressCard, progressInputOf, rateText, rescuePartsOf, rescuesCard, resultsOrder, roundsOf, seedPacks, seedTasks, smoothCard, stationsCard, variesBetween,
  type Card, type Pack, type Run, type Seg,
} from '../../lib/domain';

const NAMES = ['reach', 'grasp', 'lift', 'hold'];
/** A 400-frame run cut into four 100-frame subtasks. `rescue` is [start, length] of a takeover. */
function run(e: number, outcome: RunOutcome, rescue?: [number, number], over: Partial<Run> = {}): Run {
  const s: Seg[] = rescue ? [['b', 0, rescue[0]], ['e', rescue[0], rescue[1]], ...(rescue[0] + rescue[1] < 400 ? [['b', rescue[0] + rescue[1], 400 - rescue[0] - rescue[1]] as Seg] : [])] : [['b', 0, 400]];
  return {
    e, o: outcome === 'autonomous_success' || outcome === 'completed_with_help' ? 's' : 'f', outcome, n: 400, t: '10:00', s, tr: false,
    labels: { drive: s.map(([m, a, len]) => [m, a, a + len]), task: NAMES.map((name, i) => [name, i * 100, (i + 1) * 100]) },
    ...over,
  };
}
const pack = (runs: Run[], over: Partial<Pack> = {}): Pack => ({ model: 'm1', day: 'Nov 12', runs, base: 'base', recipe: 'Teleop', method: 'LoRA', data: '', prompts: '', ...over });
const text = (card: Card) => card.blocks.flatMap(blockLines);

const MIXED = [
  run(0, 'autonomous_success'),
  run(1, 'completed_with_help', [150, 60]),
  run(2, 'failed', [250, 150], { labels: { drive: [], task: NAMES.map((name, i) => [name, i * 100, (i + 1) * 100]), fail: 210 } }),
  run(3, 'failed', undefined, { labels: { drive: [], task: NAMES.map((name, i) => [name, i * 100, (i + 1) * 100]), fail: 90 } }),
  run(4, 'aborted', [30, 30]),
  // A person overrode the outcome of a run nobody took over.
  run(5, 'completed_with_help'),
];

describe('stored runs to counts', () => {
  it('counts each outcome once, and a run as intervened when it was helped or failed with a takeover', () => {
    expect(outcomeCountsOf(MIXED)).toEqual({ autonomous: 1, helped: 2, failed: 2, aborted: 1, intervened: 3 });
  });

  it('a comparison counts autonomous successes out of the runs that were not aborted', () => {
    expect(compareCountsOf(MIXED)).toEqual({ k: 1, n: 5 });
    expect(countedRuns(MIXED).map((r) => r.e)).toEqual([0, 1, 2, 3, 5]);
  });

  it('a run saved before the server answered has no four-value outcome and is read from its look and its drive lane', () => {
    const bare = [run(0, 'autonomous_success'), run(1, 'completed_with_help', [100, 50]), run(2, 'failed', [100, 50])].map((r) => ({ ...r, outcome: undefined }));
    expect(outcomeCountsOf(bare)).toEqual({ autonomous: 1, helped: 1, failed: 1, aborted: 0, intervened: 2 });
  });

  it('the headline rate is the autonomous rate with its Wilson range, and there is none without a counted run', () => {
    expect(rateText(packRate(MIXED)!)).toBe('1 of 5 · 20% · 95% range 4 to 62%');
    expect(packRate([run(0, 'aborted')])).toBeNull();
    expect(packRate([])).toBeNull();
  });
});

describe('partial credit', () => {
  it.each([
    ['an autonomous success finished every subtask', run(0, 'autonomous_success'), 4],
    ['a takeover at frame 150 leaves the policy with reach', run(0, 'completed_with_help', [150, 60]), 1],
    ['a takeover exactly where grasp ends leaves reach and grasp', run(0, 'completed_with_help', [200, 60]), 2],
    ['a failure marked in lift, before the takeover, leaves reach and grasp: 2 of 4', MIXED[2], 2],
    ['a failure marked in reach leaves nothing', MIXED[3], 0],
    ['a failed run with no marker and no takeover is read to its end', run(0, 'failed'), 4],
    ['a success by override with no takeover counts what its labels show', MIXED[5], 4],
  ])('%s', (_name, r, expected) => {
    expect(completedSubtasks(r, NAMES)).toBe(expected);
  });

  it('a run whose labels name none of the task\'s subtasks has no score', () => {
    expect(completedSubtasks({ ...run(0, 'failed'), labels: { drive: [], task: [['', 0, 400]] } }, NAMES)).toBeNull();
    expect(completedSubtasks({ ...run(0, 'failed'), labels: undefined }, NAMES)).toBeNull();
  });

  it('a subtask labelled twice counts by its last segment, and a subtask the labels skip stops the count', () => {
    const twice = { ...run(0, 'completed_with_help', [250, 50]), labels: { drive: [], task: [['reach', 0, 100], ['grasp', 100, 150], ['reach', 150, 200], ['grasp', 200, 240], ['lift', 240, 400]] as [string, number, number][] } };
    expect(completedSubtasks(twice, NAMES)).toBe(2);
    const skipped = { ...run(0, 'failed'), labels: { drive: [], task: [['reach', 0, 200], ['lift', 200, 400]] as [string, number, number][] } };
    expect(completedSubtasks(skipped, NAMES)).toBe(1);
  });

  it('the library input leaves out aborted runs and counts the runs without subtask labels', () => {
    const unlabelled = { ...run(6, 'failed'), labels: { drive: [], task: [['', 0, 400]] as [string, number, number][] } };
    expect(progressInputOf([...MIXED, unlabelled], NAMES)).toEqual({ subtasks: 4, completed: [4, 1, 2, 0, 4], unlabelled: 1 });
  });
});

describe('times', () => {
  it('time to first rescue is the start of the first takeover in seconds at 30 fps, null without one, aborted runs left out', () => {
    expect(firstRescueSeconds(MIXED)).toEqual([null, 5, 250 / 30, null, null]);
  });
  it('completion time is the length of the runs that finished the task', () => {
    expect(completionSeconds(MIXED)).toEqual([400 / 30, 400 / 30, 400 / 30]);
  });
});

describe('recoveries and corrections (B16)', () => {
  it('counts each part under the subtask labelled where it begins, and sums the human seconds', () => {
    const runs = [
      run(0, 'completed_with_help', [150, 90], { review: { labelled: true, outcome: { source: 'human', state: 'confirmed' }, task: [], detector: null, quality: null, excluded: false, rescues: [{ start: 150, split: 210, end: 240 }] } }),
      run(1, 'failed', [320, 80], { review: { labelled: true, outcome: { source: 'human', state: 'confirmed' }, task: [], detector: null, quality: null, excluded: false, rescues: [{ start: 320, split: 320, end: 400 }] } }),
      run(2, 'aborted', [10, 10]),
    ];
    expect(rescuePartsOf(runs, NAMES)).toEqual({
      rows: [{ subtask: 'reach', recoveries: 0, corrections: 0 }, { subtask: 'grasp', recoveries: 1, corrections: 0 }, { subtask: 'lift', recoveries: 0, corrections: 1 }, { subtask: 'hold', recoveries: 0, corrections: 1 }],
      other: { recoveries: 0, corrections: 0 },
      rescues: 2,
      humanSeconds: 170 / 30,
    });
  });

  it('a run without the split counts its takeover as a correction, and a part under no subtask of the task is kept apart', () => {
    const odd = { ...run(0, 'failed', [100, 50]), labels: { drive: [], task: [['weld', 0, 400]] as [string, number, number][] } };
    expect(rescuePartsOf([odd], NAMES)).toMatchObject({ other: { recoveries: 0, corrections: 1 }, rescues: 1, humanSeconds: 50 / 30 });
  });
});

const names = seedTasks()[0].subtasks.map((s) => s.name);
const seed = seedPacks(4);
seed.forEach((p) => p.runs.forEach((r) => (r.labels = autoLabel(r, names))));

describe('the cards of the seed model runs', () => {
  it('Outcomes: three outcomes and the intervention rate, each k of n with its range, and the setup guard rail', () => {
    expect(text(outcomesCard(seed[0]))).toEqual([
      'Autonomous success: 31 of 40 · 78% · 95% range 62 to 88%',
      'Completed with help: 0 of 40 · 0% · 95% range 0 to 9%',
      'Failed: 9 of 40 · 23% · 95% range 12 to 38%',
      'Intervention rate: 9 of 40 · 23% · 95% range 12 to 38% · runs with a takeover',
      "Not marked as one setup. If lighting or the object's start position changed between runs, the runs are not independent and every range here is too narrow.",
      'These ranges assume independent runs, a setup that does not drift and a number of runs decided before the batch started (research notes 1.4, the caveat of arXiv 2405.05439).',
    ]);
    expect(text(outcomesCard({ ...seed[0], sameSetup: true }))[4]).toBe("Marked as one setup: lighting and the object's start position stayed the same for every run.");
  });

  it('Outcomes: aborted runs are a count, few runs are called few, and a batch of aborted runs has no rate', () => {
    const lines = text(outcomesCard(pack(MIXED)));
    expect(lines.slice(0, 6)).toEqual([
      'Autonomous success: 1 of 5 · 20% · 95% range 4 to 62%',
      'Completed with help: 2 of 5 · 40% · 95% range 12 to 77%',
      'Failed: 2 of 5 · 40% · 95% range 12 to 77%',
      'Intervention rate: 3 of 5 · 60% · 95% range 23 to 88% · runs with a takeover',
      '1 aborted run left out of every rate.',
      'Not enough runs to say much: with 5 runs every range here is wide.',
    ]);
    expect(text(outcomesCard(pack([run(0, 'aborted'), run(1, 'aborted')])))[0]).toBe('All 2 runs were aborted, so there is no rate to show.');
  });

  it('Outcomes: replay runs carry the sentence that they are not the model\'s performance', () => {
    const replay = run(0, 'autonomous_success', undefined, { review: { labelled: true, outcome: { source: 'human', state: 'confirmed' }, task: [], detector: null, quality: null, excluded: false, rescues: [], replay: 'REPLAY x#0' } });
    expect(text(outcomesCard(pack([replay, run(1, 'failed')])))).toContain(
      "REPLAY: 1 of these 2 runs is a recording played back by a runner, not rollouts of this model. Their outcomes were marked by a person and are not this model's performance.",
    );
  });

  it('Subtask progress: the mean with its range and the funnel', () => {
    expect(text(progressCard(seed[0], names)).slice(1)).toEqual([
      'Mean progress: 3.6 of 4 subtasks · 91% · 95% range 79 to 97% · 40 runs',
      'Funnel: runs that got to each subtask and finished it',
      'Subtask | Reached | Finished',
      'Reach | 40 of 40 · 100% · 95% range 91 to 100% | 40 of 40 · 100% · 95% range 91 to 100%',
      'Grasp | 40 of 40 · 100% · 95% range 91 to 100% | 39 of 40 · 98% · 95% range 87 to 100%',
      'Lift | 39 of 40 · 98% · 95% range 87 to 100% | 36 of 40 · 90% · 95% range 77 to 96%',
      'Hold | 36 of 40 · 90% · 95% range 77 to 96% | 31 of 40 · 78% · 95% range 62 to 88%',
    ]);
    expect(text(progressCard(pack([{ ...run(0, 'failed'), labels: undefined }]), names))[1]).toBe('No run of this model run has subtask labels yet.');
  });

  it('Rescues: the rate, the two distributions, the parts per subtask and the human time per autonomous success', () => {
    expect(text(rescuesCard(seed[0], seed, names))).toEqual([
      'Rescue rate: 9 of 40 · 23% · 95% range 12 to 38% · runs with a takeover',
      'Time to first rescue: median 30.0 s · middle half 14.3 s to 30.0 s · range 9.5 s to 30.4 s · 9 rescued runs, 31 never rescued',
      'Completion time: median 13.2 s · middle half 10.4 s to 16.1 s · range 9.8 s to 28.8 s · 31 completed runs',
      'Recoveries and corrections by subtask',
      'Subtask | Recoveries | Corrections',
      'Reach | 0 | 0',
      'Grasp | 0 | 1',
      'Lift | 0 | 3',
      'Hold | 0 | 5',
      'Human time: 104.0 s of driving over 9 rescues · 3.4 s per autonomous success (31)',
      'Trend across rounds: this model has no earlier round with runs here, so there is no trend yet.',
    ]);
    const none = text(rescuesCard(pack([run(0, 'failed')]), [], NAMES));
    expect(none.slice(1, 4)).toEqual(['Time to first rescue: no run was rescued.', 'Completion time: no run finished the task.', 'Human time: 0.0 s of driving over 0 rescues · no autonomous success to divide by']);
  });

  it('Rescues: a model trained on another model\'s recoveries is the round after it, and the trend says what it can', () => {
    expect(roundsOf(seed[2], seed).map((r) => [r.label, r.runs.length, r.example])).toEqual([['pi0.5 LoRA v1', 20, true], ['pi0.5 LoRA v1b', 20, true]]);
    expect(roundsOf(seed[0], seed).map((r) => r.label)).toEqual(['pi0.5 LoRA v2']);
    expect(text(rescuesCard(seed[2], seed, names)).slice(-5)).toEqual([
      'Rescue rate by round, oldest first',
      'Round | Model run | Rescued',
      '1 | pi0.5 LoRA v1 · example | 6 of 20 · 30% · 95% range 15 to 52%',
      '2 | pi0.5 LoRA v1b · example | 10 of 20 · 50% · 95% range 30 to 70%',
      'Round 1 to round 2: +20 points · 95% range -10 to +45 points.',
    ].concat('No clear trend across rounds yet (trend test p = 0.20).').slice(-5));
  });

  it('Rescues: a model trained from a model with runs is the round after it, and a clear fall is called one', () => {
    const r1 = pack(Array.from({ length: 20 }, (_, e) => run(e, 'failed', [100, 50])), { model: 'r1' });
    const r2 = pack(Array.from({ length: 20 }, (_, e) => run(e, 'autonomous_success')), { model: 'r2', base: 'r1' });
    const lines = text(rescuesCard(r2, [r1, r2], NAMES));
    expect(lines.slice(-4)).toEqual([
      '1 | r1 | 20 of 20 · 100% · 95% range 84 to 100%',
      '2 | r2 | 0 of 20 · 0% · 95% range 0 to 16%',
      'Round 1 to round 2: -100 points · 95% range -100 to -77 points.',
      'Rescues are falling across rounds (trend test p = below 0.001): the corrections are paying off.',
    ]);
  });
});

describe('failures', () => {
  it('a failed run with no marker and no reason is listed as such, never as "undefined", and an aborted run is not a failure', () => {
    const bare = { ...run(0, 'failed'), id: 'r0', labels: { drive: [], task: NAMES.map((name, i) => [name, i * 100, (i + 1) * 100] as [string, number, number]) } };
    const marked = { ...MIXED[2], id: 'r2', labels: { ...MIXED[2].labels!, ftype: 'Grasp slip' } };
    const card = failuresCard(pack([bare, marked, run(3, 'aborted')]), NAMES, (id, seconds) => `#review/${id}?t=${seconds}`);
    expect(text(card).slice(1)).toEqual([
      'Failures by subtask and reason',
      'Subtask | Reason | Runs | Example',
      'Lift | Grasp slip | 1 | #2 at 7.0 s',
      'No failure marker | No reason set | 1 | #0 at 0.0 s',
    ]);
    expect(card.blocks[1]).toMatchObject({ links: ['#review/r2?t=7', '#review/r0?t=0'] });
    expect(text(failuresCard(pack([run(0, 'autonomous_success')]), NAMES, () => ''))).toEqual(['No failures.']);
  });
});

describe('failure events on Results (SPEC B6)', () => {
  const link = (id: string, seconds: number) => `#review/${id}?t=${seconds}`;
  const held = (e: number, outcome: RunOutcome, events: [string, 'drop' | 'wrong_grasp' | 'collision', number][]) =>
    run(e, outcome, undefined, { id: `r${e}`, review: { labelled: true, outcome: { source: 'human', state: 'confirmed' }, task: [], detector: null, quality: null, excluded: false, rescues: [], events: events.map(([id, kind, frame]) => ({ id, kind, frame })) } });

  it('counts the events by kind and the runs that hold them, names a run to watch for each kind, and leaves aborted runs out', () => {
    const runs = [
      held(0, 'autonomous_success', [['a', 'drop', 60], ['b', 'drop', 240]]),
      held(1, 'failed', [['c', 'collision', 90], ['d', 'drop', 150], ['e', 'wrong_grasp', 30]]),
      held(2, 'aborted', [['f', 'collision', 10]]),
      run(3, 'autonomous_success'),
    ];
    const card = failuresCard(pack(runs), NAMES, link);
    expect(text(card).slice(-6)).toEqual([
      '5 failure events placed on the timelines of 2 runs in Review. A run can hold several, and a run that did not fail can hold one.',
      'Failure events by kind',
      'Event | Events | Runs | Example',
      'Drop | 3 | 2 | #0 at 2.0 s',
      'Wrong grasp | 1 | 1 | #1 at 1.0 s',
      'Collision | 1 | 1 | #1 at 3.0 s',
    ]);
    expect(card.blocks.at(-1)).toMatchObject({ links: ['#review/r0?t=2', '#review/r1?t=1', '#review/r1?t=3'] });
  });

  it('shows the events of a model run with no failed run under the line that says so, and one event on one run in the singular', () => {
    expect(text(failuresCard(pack([held(0, 'completed_with_help', [['a', 'wrong_grasp', 45]])]), NAMES, link))).toEqual([
      'No failures.',
      '1 failure event placed on the timeline of 1 run in Review. A run can hold several, and a run that did not fail can hold one.',
      'Failure events by kind',
      'Event | Events | Runs | Example',
      'Wrong grasp | 1 | 1 | #0 at 1.5 s',
    ]);
  });
});

describe('the list', () => {
  it('lists model runs not run yet first, then by day, newest first, never by rate', () => {
    const packs = [pack([run(0, 'failed')], { date: '2026-10-24' }), pack([run(0, 'autonomous_success')], { date: '2026-10-26' }), pack([], { pending: true }), pack([run(0, 'failed')], { date: '2026-10-26' })];
    expect(resultsOrder(packs)).toEqual([2, 1, 3, 0]);
    expect(resultsOrder(seed)).toEqual([0, 1, 2, 3]);
  });
});

describe('compare (B6, B18)', () => {
  it('the prototype\'s own numbers: 31 of 40 against 17 of 20', () => {
    expect(text(compareCard(seed, 0, 1, true))).toEqual([
      'A: pi0.5 LoRA v2 · Oct 26',
      'B: pi0.5 LoRA v2 + Rules · Oct 26 · example',
      'A · autonomous success: 31 of 40 · 78% · 95% range 62 to 88%',
      'B · autonomous success: 17 of 20 · 85% · 95% range 64 to 95%',
      'Difference, B minus A: +7 points · 95% range -16 to +25 points.',
      'Probability that B beats A: 72%, from these runs with no prior preference for either.',
      'Fisher exact test: p = 0.73. It is honest for one look at a number of runs fixed in advance.',
      'A planned test would need about 424 runs per model to tell a gap this size at 80 percent power: about 384 more for A and about 404 more for B.',
      'Evidence so far: the runs are 0.04 times as likely if the models differ as if they are the same. A winner is named at 20 times.',
      'Not enough runs to tell: the difference is not clear yet, and about 404 more runs per model would tell.',
      'We name a winner only when the runs so far are at least 20 times more likely if the models differ than if they are the same; you can check after every run and the chance of a false winner stays under 5 percent. Looking after every run is safe.',
      'Same model (pi0.5 LoRA v2), different planner (no planner against Rules): this comparison isolates the planner.',
      'At least one side is an example model run with generated runs, not runs of a robot.',
    ]);
  });

  it('a clear winner is named, and equal rates need no number of runs', () => {
    const lose = pack(Array.from({ length: 20 }, (_, e) => run(e, 'failed')), { model: 'lose' });
    const win = pack(Array.from({ length: 20 }, (_, e) => run(e, 'autonomous_success')), { model: 'win' });
    const lines = text(compareCard([lose, win], 0, 1, false));
    expect(lines).toContain('B is better than A at 95 percent.');
    expect(lines).toContain('A planned test for a gap this size would use about 2 runs per model at 80 percent power.');
    expect(lines).toContain('Probability that B beats A: over 99%, from these runs with no prior preference for either.');
    expect(lines).toContain('Same planner (no planner), different model: this comparison isolates the model.');
    const same = text(compareCard([lose, { ...lose, model: 'again' }], 0, 1, false));
    expect(same).toContain('The two rates are equal, so no number of runs separates them.');
    expect(same).toContain('Not enough runs to tell: the difference is not clear yet.');
  });

  it('examples are left out of the choices unless asked for, and the choices that hold one variable fixed come first', () => {
    expect(compareChoices(seed, 0, false)).toEqual([]);
    expect(compareChoices(seed, 0, true).map((c) => [c.pack, c.varies, c.label])).toEqual([
      [1, 'planner', 'pi0.5 LoRA v2 + Rules · Oct 26 · example'],
      [2, 'model', 'pi0.5 LoRA v1b · Oct 25 · example'],
      [3, 'model', 'pi0.5 LoRA v1 · Oct 24 · example'],
    ]);
    expect(text(compareCard(seed, 0, null, false))).toEqual(['There is no other model run with runs to compare with yet. Example model runs are left out.']);
    expect(text(compareCard(seed, 1, null, false))[0]).toBe('This is an example model run with generated runs. Examples are left out of comparisons unless you include them.');
    const pending = [...seed, pack([], { pending: true, model: 'new' }), pack([run(0, 'aborted')], { model: 'aborted only' })];
    expect(compareChoices(pending, 0, true).map((c) => c.pack)).toEqual([1, 2, 3]);
  });

  it('says which variable a pair of model runs holds fixed', () => {
    const p = (model: string, planner?: string, plannerVersion?: string) => ({ model, planner, plannerVersion });
    expect(variesBetween(p('a'), p('a', 'Rules'))).toBe('planner');
    expect(variesBetween(p('a', 'Rules', 'v1'), p('a', 'Rules', 'v2'))).toBe('planner');
    expect(variesBetween(p('a', 'Rules'), p('b', 'Rules'))).toBe('model');
    expect(variesBetween(p('a'), p('b', 'Rules'))).toBe('both');
    expect(variesBetween(p('a', 'Rules'), p('a', 'Rules'))).toBe('batch');
  });
});

describe('A/B sessions (B14)', () => {
  const slot = (pair: number, position: 0 | 1, arm: 'A' | 'B', outcome: RunOutcome | null, replay = false): ApiAbSlot => ({ pair, position, arm, runId: outcome ? `run-${pair}-${arm}` : null, runIndex: outcome ? pair * 2 + position : null, outcome, replay, hasPhoto: false });
  const session: ApiAbSession = {
    id: 's1', a: { model: 'm1', planner: '' }, b: { model: 'm2', planner: 'Rules' }, pairs: 5, seed: 7, order: ['BA', 'AB', 'BA', 'AB', 'AB'],
    evaluator: 'Chi', lightingNote: 'blind down', criteriaVersion: '1a2b3c4d', criteria: { cstep: [], cok: [] }, day: '2026-11-13', ended: false,
    slots: [
      slot(0, 0, 'B', 'autonomous_success'), slot(0, 1, 'A', 'failed'),
      slot(1, 0, 'A', 'autonomous_success'), slot(1, 1, 'B', 'autonomous_success'),
      slot(2, 0, 'B', 'completed_with_help'), slot(2, 1, 'A', 'failed'),
      slot(3, 0, 'A', 'aborted'), slot(3, 1, 'B', 'autonomous_success'),
      slot(4, 0, 'A', 'autonomous_success'), slot(4, 1, 'B', null),
    ],
  };

  it('pairs the two arms of each reset whatever order they ran in', () => {
    expect(abPairs(session).map((p) => [p.order, p.a.outcome, p.b.outcome])).toEqual([
      ['BA', 'failed', 'autonomous_success'], ['AB', 'autonomous_success', 'autonomous_success'], ['BA', 'failed', 'completed_with_help'], ['AB', 'aborted', 'autonomous_success'], ['AB', 'autonomous_success', null],
    ]);
  });

  it('counts a pair when both runs have an outcome and neither was aborted; a success is an autonomous success', () => {
    expect(pairedCountsOf(session)).toEqual({ both: 1, onlyA: 0, onlyB: 1, neither: 1, leftOut: 2 });
  });

  it('the card shows what B14 keeps, the pairs as they ran and the paired result', () => {
    expect(text(abCard(pack([], { model: 'm2', planner: 'Rules' }), [session])).slice(1)).toEqual([
      'A: m1 · B: m2 + Rules',
      'Nov 13, 2026 · evaluator Chi · lighting: blind down · criteria version 1a2b3c4d · seed 7 · open',
      'Run order: B then A, A then B, B then A, A then B, A then B.',
      'Pairs, each on one reset',
      'Pair | Order | A | B',
      '1 | B then A | Failed (#1) | Autonomous success (#0)',
      '2 | A then B | Autonomous success (#2) | Autonomous success (#3)',
      '3 | B then A | Failed (#5) | Completed with help (#4)',
      '4 | A then B | Aborted (#6) | Autonomous success (#7)',
      '5 | A then B | Autonomous success (#8) | Not run yet',
      'A · autonomous success in pairs: 1 of 3 · 33% · 95% range 6 to 79%',
      'B · autonomous success in pairs: 2 of 3 · 67% · 95% range 21 to 94%',
      '3 pairs: both succeeded 1, only A 0, only B 1, neither 1.',
      'Exact McNemar test on the 1 pair where one model succeeded and the other did not: p = 1.00.',
      'Evidence so far: 1.00 times as likely if the models differ as if they are the same. A winner is named at 20 times.',
      'Not enough pairs to tell: the difference is not clear yet.',
      '2 pairs left out: one of its runs is missing or was aborted.',
    ]);
  });

  it('a session on replay runs says so, a session of another model is not shown, and no session says how to start one', () => {
    const replayed = { ...session, slots: session.slots.map((x) => ({ ...x, replay: true })) };
    expect(text(abCard(pack([], { model: 'm1' }), [replayed])).at(-1)).toBe("REPLAY: this comparison is built on recordings played back by a runner, not on rollouts. These outcomes were marked by a person and are not the models' performance.");
    expect(text(abCard(pack([], { model: 'm1', planner: 'Rules' }), [session]))).toEqual(['No A/B session includes this model and planner. Start one on Run: pick "A/B session" in the Model list.']);
    const empty = { ...session, slots: session.slots.map((x) => ({ ...x, outcome: null, runId: null, runIndex: null })) };
    expect(text(abCard(pack([], { model: 'm1' }), [empty]))).toContain('Not enough runs to tell: no pair has both of its runs yet.');
  });
});

describe('smoothness', () => {
  it('says what was measured, run by run, and what could not be', () => {
    const p = pack([run(0, 'autonomous_success', undefined, { cams: ['top'] }), run(1, 'failed', undefined, { cams: ['top'] }), run(2, 'failed')]);
    expect(text(smoothCard(p, null))[1]).toBe('Measuring 2 runs with stored files.');
    expect(text(smoothCard(p, [{ e: 0, ldlj: -9.123 }, { e: 1, ldlj: null, why: 'the arm did not move' }])).slice(1)).toEqual([
      'Median -9.12 · middle half -9.12 to -9.12 · range -9.12 to -9.12 · 1 run measured, 2 without stored joint positions.',
      'Smoothness per run',
      'Run | Log dimensionless jerk',
      '#0 | -9.12',
      '#1 | not measured: the arm did not move',
    ]);
    expect(text(smoothCard(pack([run(0, 'failed')]), null))[1]).toBe('No run of this model run has stored joint positions, so there is nothing to measure.');
  });
});

describe('results by station (SPEC B12)', () => {
  const row = (station: string, counts: Partial<ApiStationResults>, over: Partial<ApiStationResults> = {}): ApiStationResults => ({
    stationId: station, station, current: false, model: 'm1', planner: null, plannerVersion: null, autonomous: 0, helped: 0, failed: 0, aborted: 0, intervened: 0, replays: 0, ...counts, ...over,
  });
  const p = pack([run(0, 'autonomous_success')]);

  it('pools every station of the model and planner and splits them, each rate with its count and range', () => {
    const rows = [
      row('so101-01', { autonomous: 31, failed: 9, intervened: 9 }, { current: true }),
      row('so101-02', { autonomous: 17, helped: 1, failed: 2, aborted: 1, intervened: 3 }),
      // Another model, and the same model with a planner, are other model runs.
      row('so101-02', { autonomous: 5 }, { model: 'm2' }),
      row('so101-01', { autonomous: 5 }, { planner: 'Rules' }),
    ];
    expect(text(stationsCard(p, rows))).toEqual([
      'Every saved run of m1 on each station of the company, all of its batches together. Example model runs are left out.',
      'All stations · autonomous success: 48 of 60 · 80% · 95% range 68 to 88%',
      'All stations · intervention rate: 12 of 60 · 20% · 95% range 12 to 32% · runs with a takeover',
      'By station',
      'Station | Autonomous success | Intervention rate',
      'so101-01 · this station | 31 of 40 · 78% · 95% range 62 to 88% | 9 of 40 · 23% · 95% range 12 to 38%',
      'so101-02 | 17 of 20 · 85% · 95% range 64 to 95% | 3 of 20 · 15% · 95% range 5 to 36%',
      'All stations | 48 of 60 · 80% · 95% range 68 to 88% | 12 of 60 · 20% · 95% range 12 to 32%',
      'Stations differ in arm, cameras and lighting. The range for all stations treats their runs as one setup, so it is too narrow if the stations differ.',
      '1 aborted run left out of every rate.',
    ]);
  });

  it('keys a model run by model, planner and planner version', () => {
    const rules = pack([run(0, 'autonomous_success')], { planner: 'Rules', plannerVersion: 'v2' });
    const rows = [row('a', { autonomous: 1 }, { planner: 'Rules', plannerVersion: 'v2' }), row('b', { autonomous: 1 }, { planner: 'Rules', plannerVersion: 'v1' }), row('c', { autonomous: 1 })];
    expect(text(stationsCard(rules, rows)).slice(1)).toEqual([
      'By station',
      'Station | Autonomous success | Intervention rate',
      'a | 1 of 1 · 100% · 95% range 21 to 100% | 0 of 1 · 0% · 95% range 0 to 79%',
      'Only a has runs of this model and planner, so there is nothing to split or pool yet.',
    ]);
  });

  it('says so when one station ran it, when a station has only aborted runs, when replays are counted, and before the server has answered', () => {
    expect(text(stationsCard(p, [row('so101-01', { aborted: 2 }), row('so101-02', { autonomous: 1, replays: 1 })])).slice(1)).toEqual([
      'All stations · autonomous success: 1 of 1 · 100% · 95% range 21 to 100%',
      'All stations · intervention rate: 0 of 1 · 0% · 95% range 0 to 79% · runs with a takeover',
      'By station',
      'Station | Autonomous success | Intervention rate',
      'so101-01 | no counted run | no counted run',
      'so101-02 | 1 of 1 · 100% · 95% range 21 to 100% | 0 of 1 · 0% · 95% range 0 to 79%',
      'All stations | 1 of 1 · 100% · 95% range 21 to 100% | 0 of 1 · 0% · 95% range 0 to 79%',
      'Stations differ in arm, cameras and lighting. The range for all stations treats their runs as one setup, so it is too narrow if the stations differ.',
      '2 aborted runs left out of every rate.',
      "REPLAY: 1 of these 3 runs is a recording played back by a runner, not rollouts of this model. Their outcomes were marked by a person and are not this model's performance.",
    ]);
    expect(text(stationsCard(p, null))).toEqual(['Reading the runs of every station.']);
    expect(text(stationsCard(p, null, true))).toEqual(['The runs of the stations could not be read. Open this tab again to try once more.']);
    expect(text(stationsCard(p, [row('so101-01', { autonomous: 3 }, { model: 'other' })]))).toEqual(['No station has saved runs of this model and planner yet.']);
    expect(text(stationsCard(pack([run(0, 'failed')], { ex: true }), [row('so101-01', { autonomous: 3 })]))).toEqual(['This is an example model run with generated runs. Examples are not counted across stations.']);
  });
});
