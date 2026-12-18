// Results v2 (SPEC B6, B14, B15, B16, B18). Everything Results prints beyond the prototype's two cards is built here, from stored
// runs, as plain text and numbers. The screen and the exported report both draw these cards, so they cannot say different things.
import {
  compare, comparePaired, firstRescueTimes, funnel, humanSecondsPerAutonomousSuccess, outcomeRates, progressScore, rescueTrend, summarize, wilson,
  type Counts, type OutcomeCounts, type PairedCounts, type Rate, type Summary,
} from '@aftershock/stats';
import { isReplay, type AbArm, type ApiAbSession, type ApiStationResults, type RunOutcome } from '../contract';
import { capitalize, isRescued } from './labels';
import { pname } from './packs';
import { outcomeOf } from './review';
import { FPS, type Pack, type Run } from './types';

export type Tone = 'muted' | 'warn' | 'strong';

/** One thing a card shows. `text` is the whole sentence or number line; the screen adds a bar or a table grid, never words. */
export type Block =
  | { kind: 'rate'; label: string; text: string; rate: number; low: number; high: number }
  | { kind: 'dist'; label: string; text: string; summary: Summary }
  | { kind: 'line'; text: string; tone?: Tone }
  | { kind: 'table'; caption: string; head: string[]; rows: string[][]; swatches?: (number | null)[]; /** Per row: where its last cell goes, as a hash of this app. */ links?: (string | null)[] };

export type CardId = 'outcomes' | 'progress' | 'rescues' | 'failures' | 'compare' | 'ab' | 'smooth' | 'stations';
export interface Card {
  id: CardId;
  title: string;
  blocks: Block[];
}

const line = (text: string, tone?: Tone): Block => ({ kind: 'line', text, ...(tone ? { tone } : {}) });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const percent = (fraction: number) => Math.round(fraction * 100);
/** "31 of 40 · 78% · 95% range 62 to 88%": a rate never shows without its count and its range (SPEC B6). */
export const rateText = (r: Pick<Rate, 'k' | 'n' | 'rate' | 'low' | 'high'>) => `${r.k} of ${r.n} · ${percent(r.rate)}% · 95% range ${percent(r.low)} to ${percent(r.high)}%`;
const rateBlock = (label: string, r: Rate, note = ''): Block => ({ kind: 'rate', label, text: rateText(r) + note, rate: r.rate, low: r.low, high: r.high });
const points = (fraction: number) => `${percent(fraction) > 0 ? '+' : ''}${percent(fraction)}`.replace(/^-0$/, '0');
export const pText = (p: number) => (p < 0.001 ? 'below 0.001' : p.toFixed(p < 0.01 ? 3 : 2));
/** A probability never reads 0% or 100%: the runs cannot make it certain. */
export const probabilityText = (p: number) => (percent(p) >= 100 ? 'over 99%' : percent(p) <= 0 ? 'under 1%' : `${percent(p)}%`);
const seconds = (s: number) => `${s.toFixed(1)} s`;
const timesText = (e: number) => (e < 0.01 ? 'under 0.01' : e < 10 ? e.toFixed(2) : e < 1000 ? e.toFixed(1) : Math.round(e).toLocaleString('en-US'));

const OUTCOME_LABEL: Record<RunOutcome, string> = { autonomous_success: 'Autonomous success', completed_with_help: 'Completed with help', failed: 'Failed', aborted: 'Aborted' };

/** Runs that count: an aborted run was stopped for a reason that says nothing about the model, so it is in no rate. */
export const countedRuns = <R extends Pick<Run, 'o' | 's' | 'outcome'>>(runs: readonly R[]) => runs.filter((r) => outcomeOf(r) !== 'aborted');

/**
 * The counts outcomeRates takes. A run counts as intervened when it was completed with help, or failed with a takeover in its
 * drive lane. The stored outcome decides, not the lane: a person may override an outcome, and the override is what the team means.
 */
export function outcomeCountsOf(runs: readonly Pick<Run, 'o' | 's' | 'outcome'>[]): Required<OutcomeCounts> {
  const counts = { autonomous: 0, helped: 0, failed: 0, aborted: 0, intervened: 0 };
  for (const run of runs) {
    const outcome = outcomeOf(run);
    if (outcome === 'autonomous_success') counts.autonomous++;
    else if (outcome === 'completed_with_help') counts.helped++;
    else if (outcome === 'failed') counts.failed++;
    else counts.aborted++;
    if (outcome === 'completed_with_help' || (outcome === 'failed' && isRescued(run))) counts.intervened++;
  }
  return counts;
}

/** What a comparison counts as a success: an autonomous success, out of the runs that were not aborted. */
export function compareCountsOf(runs: readonly Pick<Run, 'o' | 's' | 'outcome'>[]): Counts {
  const { autonomous, helped, failed } = outcomeCountsOf(runs);
  return { k: autonomous, n: autonomous + helped + failed };
}

/** The headline rate of a model run for the list: autonomous successes of counted runs with the Wilson range; null with no counted run. */
export function packRate(runs: readonly Pick<Run, 'o' | 's' | 'outcome'>[]): Rate | null {
  const { k, n } = compareCountsOf(runs);
  const rate = wilson(k, n);
  return rate.ok ? rate.value : null;
}

/**
 * Partial credit (SPEC B6): how many of the task's subtasks the policy finished on its own, in order. The policy's part of a run
 * ends at the first takeover, or at the failure marker of a failed run, whichever comes first; a subtask counts when its last
 * labelled segment ends by then. Null for a run whose labels name none of the task's subtasks.
 */
export function completedSubtasks(run: Pick<Run, 'n' | 's' | 'o' | 'outcome' | 'labels'>, subtasks: readonly string[]): number | null {
  const spans = run.labels?.task.filter((span) => subtasks.includes(span[0])) ?? [];
  if (!spans.length) return null;
  const takeover = run.s.find((seg) => seg[0] === 'e')?.[1] ?? run.n;
  const failure = outcomeOf(run) === 'failed' ? (run.labels?.fail ?? run.n) : run.n;
  const end = Math.min(takeover, failure, run.n);
  let done = 0;
  for (const name of subtasks) {
    const last = spans.filter((span) => span[0] === name).at(-1);
    if (!last || last[2] > end) break;
    done++;
  }
  // A run that neither failed nor needed a takeover finished the task, whatever its last label says about the final frame.
  return outcomeOf(run) === 'autonomous_success' ? subtasks.length : done;
}

export function progressInputOf(runs: readonly Run[], subtasks: readonly string[]): { subtasks: number; completed: number[]; unlabelled: number } {
  const completed = countedRuns(runs).map((run) => completedSubtasks(run, subtasks));
  return { subtasks: subtasks.length, completed: completed.filter((c): c is number => c !== null), unlabelled: completed.filter((c) => c === null).length };
}

/** Seconds to the first takeover of each counted run; null for a run nobody took over. */
export const firstRescueSeconds = (runs: readonly Pick<Run, 'o' | 's' | 'outcome'>[]): (number | null)[] =>
  countedRuns(runs).map((run) => {
    const first = run.s.find((seg) => seg[0] === 'e');
    return first ? first[1] / FPS : null;
  });

/** Length in seconds of each run that finished the task, with or without help. */
export const completionSeconds = (runs: readonly Pick<Run, 'n' | 'o' | 's' | 'outcome'>[]): number[] =>
  runs.filter((run) => ['autonomous_success', 'completed_with_help'].includes(outcomeOf(run))).map((run) => run.n / FPS);

export interface RescueParts {
  /** Per subtask of the task, in order: how many rescues had a recovery part and a correction part that began in it. */
  rows: { subtask: string; recoveries: number; corrections: number }[];
  /** Parts that began under no subtask of the task. */
  other: { recoveries: number; corrections: number };
  rescues: number;
  humanSeconds: number;
}

/**
 * B16. Recovery and correction counted apart. A rescue runs from `start` to `end` with its recovery up to `split`; each part is
 * counted under the subtask labelled at the frame it begins. A run without the split (saved before T4) counts each rescue as a correction.
 */
export function rescuePartsOf(runs: readonly Run[], subtasks: readonly string[]): RescueParts {
  const rows = subtasks.map((subtask) => ({ subtask, recoveries: 0, corrections: 0 }));
  const other = { recoveries: 0, corrections: 0 };
  let rescues = 0;
  let frames = 0;
  for (const run of countedRuns(runs)) {
    const parts = run.review?.rescues ?? run.s.filter((seg) => seg[0] === 'e').map(([, start, length]) => ({ start, split: start, end: start + length }));
    const at = (frame: number) => rows.find((row) => row.subtask === run.labels?.task.find((span) => frame >= span[1] && frame < span[2])?.[0]) ?? other;
    for (const part of parts) {
      rescues++;
      frames += part.end - part.start;
      if (part.split > part.start) at(part.start).recoveries++;
      if (part.end > part.split) at(part.split).corrections++;
    }
  }
  return { rows, other, rescues, humanSeconds: frames / FPS };
}

/**
 * The rounds behind a model run, oldest first, ending with the model run itself. The round before a model is the model it was
 * trained from when that model has runs here, else the model its recovery data was collected on. Each round pools the counted
 * runs of that model with the same planner.
 */
export function roundsOf(pack: Pack, packs: readonly Pack[]): { model: string; label: string; example: boolean; runs: Run[] }[] {
  const chain: string[] = [];
  let model: string | undefined = pack.model;
  while (model && !chain.includes(model)) {
    chain.unshift(model);
    const header: Pack | undefined = packs.find((p) => p.model === model && p.sel) ?? packs.find((p) => p.model === model);
    const trainedFrom: string | undefined = header && header.base !== model && packs.some((p) => p.model === header.base && p.runs.length) ? header.base : undefined;
    const recoveredOn: string | undefined = header?.sel?.filter((x) => x.k === 'rec').map((x) => packs[x.pack]?.model).find((m) => m && m !== model);
    model = trainedFrom ?? recoveredOn;
  }
  return chain
    .map((name) => {
      const own = packs.filter((p) => p.model === name && (p.planner ?? '') === (pack.planner ?? '') && !p.pending);
      const used = own.length ? own : packs.filter((p) => p.model === name && !p.pending);
      return { model: name, label: used.length ? pname(used[0]) : name, example: used.some((p) => p.ex), runs: used.flatMap((p) => countedRuns(p.runs)) };
    })
    .filter((round) => round.runs.length > 0);
}

export const REPLAY_SENTENCE = (replays: number, runs: number) =>
  `REPLAY: ${replays} of these ${runs} runs ${replays === 1 ? 'is a recording' : 'are recordings'} played back by a runner, not rollouts of this model. Their outcomes were marked by a person and are not this model's performance.`;
export const REPLAY_COMPARISON = 'REPLAY: this comparison is built on recordings played back by a runner, not on rollouts. These outcomes were marked by a person and are not the models\' performance.';
export const EVIDENCE_RULE =
  'We name a winner only when the runs so far are at least 20 times more likely if the models differ than if they are the same; you can check after every run and the chance of a false winner stays under 5 percent.';
export const SMALL_N = 10;

const replayCount = (runs: readonly Run[]) => runs.filter(isReplay).length;

export function outcomesCard(pack: Pack): Card {
  const counts = outcomeCountsOf(pack.runs);
  const rates = outcomeRates(counts);
  const blocks: Block[] = [];
  if (!rates.ok) {
    blocks.push(line(counts.aborted === 1 ? 'The only run was aborted, so there is no rate to show.' : counts.aborted ? `All ${counts.aborted} runs were aborted, so there is no rate to show.` : 'No runs yet.', 'strong'));
  } else {
    const r = rates.value;
    blocks.push(rateBlock(OUTCOME_LABEL.autonomous_success, r.autonomous), rateBlock(OUTCOME_LABEL.completed_with_help, r.helped), rateBlock(OUTCOME_LABEL.failed, r.failed));
    blocks.push(rateBlock('Intervention rate', r.intervention, ' · runs with a takeover'));
    if (r.aborted) blocks.push(line(`${plural(r.aborted, 'aborted run')} left out of every rate.`));
    if (r.n < SMALL_N) blocks.push(line(`Not enough runs to say much: with ${plural(r.n, 'run')} every range here is wide.`, 'warn'));
  }
  const replays = replayCount(pack.runs);
  if (replays) blocks.push(line(REPLAY_SENTENCE(replays, pack.runs.length), 'strong'));
  blocks.push(
    pack.sameSetup
      ? line('Marked as one setup: lighting and the object\'s start position stayed the same for every run.')
      : line('Not marked as one setup. If lighting or the object\'s start position changed between runs, the runs are not independent and every range here is too narrow.', 'warn'),
    line('These ranges assume independent runs, a setup that does not drift and a number of runs decided before the batch started (research notes 1.4, the caveat of arXiv 2405.05439).', 'muted'),
  );
  return { id: 'outcomes', title: 'Outcomes', blocks };
}

export function progressCard(pack: Pack, subtasks: readonly string[]): Card {
  const input = progressInputOf(pack.runs, subtasks);
  const score = progressScore(input);
  const steps = funnel(input);
  const blocks: Block[] = [line('Partial credit: the subtasks the policy finished on its own, in order, before a failure or the first takeover.', 'muted')];
  if (!score.ok || !steps.ok) {
    blocks.push(line('No run of this model run has subtask labels yet.', 'strong'));
  } else {
    const s = score.value;
    blocks.push({
      kind: 'rate', label: 'Mean progress', rate: s.mean, low: s.low, high: s.high,
      text: `${s.meanSubtasks.toFixed(1)} of ${s.subtasks} subtasks · ${percent(s.mean)}% · 95% range ${percent(s.low)} to ${percent(s.high)}% · ${plural(s.n, 'run')}`,
    });
    blocks.push({
      kind: 'table', caption: 'Funnel: runs that got to each subtask and finished it', head: ['Subtask', 'Reached', 'Finished'],
      rows: steps.value.steps.map((step) => [capitalize(subtasks[step.index]), rateText(step.reached), rateText(step.completed)]),
      swatches: steps.value.steps.map((step) => step.index),
    });
    if (input.unlabelled) blocks.push(line(`${plural(input.unlabelled, 'run has', 'runs have')} no subtask labels and ${input.unlabelled === 1 ? 'is' : 'are'} left out.`));
  }
  return { id: 'progress', title: 'Subtask progress', blocks };
}

const distText = (s: Summary, tail: string) => `median ${seconds(s.median)} · middle half ${seconds(s.q1)} to ${seconds(s.q3)} · range ${seconds(s.min)} to ${seconds(s.max)} · ${tail}`;

export function rescuesCard(pack: Pack, packs: readonly Pack[], subtasks: readonly string[]): Card {
  const counts = outcomeCountsOf(pack.runs);
  const rates = outcomeRates(counts);
  const blocks: Block[] = [];
  if (!rates.ok) return { id: 'rescues', title: 'Rescues', blocks: [line('No counted runs yet.', 'strong')] };
  blocks.push(rateBlock('Rescue rate', rates.value.intervention, ' · runs with a takeover'));

  const first = firstRescueTimes(firstRescueSeconds(pack.runs));
  if (first.ok && first.value.summary.ok) {
    const s = first.value.summary.value;
    blocks.push({ kind: 'dist', label: 'Time to first rescue', summary: s, text: distText(s, `${plural(s.n, 'rescued run')}, ${first.value.never} never rescued`) });
  } else {
    blocks.push(line('Time to first rescue: no run was rescued.'));
  }
  const done = summarize(completionSeconds(pack.runs));
  if (done.ok) blocks.push({ kind: 'dist', label: 'Completion time', summary: done.value, text: distText(done.value, plural(done.value.n, 'completed run')) });
  else blocks.push(line('Completion time: no run finished the task.'));

  const parts = rescuePartsOf(pack.runs, subtasks);
  const partRows = [...parts.rows, ...(parts.other.recoveries + parts.other.corrections ? [{ subtask: 'unlabelled', ...parts.other }] : [])];
  if (parts.rescues) {
    blocks.push({
      kind: 'table', caption: 'Recoveries and corrections by subtask', head: ['Subtask', 'Recoveries', 'Corrections'],
      rows: partRows.map((row) => [capitalize(row.subtask), String(row.recoveries), String(row.corrections)]),
      swatches: partRows.map((row) => (subtasks.includes(row.subtask) ? subtasks.indexOf(row.subtask) : null)),
    });
  }
  const perSuccess = humanSecondsPerAutonomousSuccess({ humanSeconds: parts.humanSeconds, autonomousSuccesses: counts.autonomous });
  blocks.push(
    line(
      `Human time: ${seconds(parts.humanSeconds)} of driving over ${plural(parts.rescues, 'rescue')} · ` +
        (perSuccess.ok ? `${seconds(perSuccess.value.secondsPerSuccess)} per autonomous success (${counts.autonomous})` : 'no autonomous success to divide by'),
    ),
  );

  const rounds = roundsOf(pack, packs);
  const trend = rescueTrend(rounds.map((round) => ({ rescued: outcomeCountsOf(round.runs).intervened, n: round.runs.length })));
  if (!trend.ok) {
    blocks.push(line('Trend across rounds: this model has no earlier round with runs here, so there is no trend yet.', 'muted'));
  } else {
    const t = trend.value;
    blocks.push({
      kind: 'table', caption: 'Rescue rate by round, oldest first', head: ['Round', 'Model run', 'Rescued'],
      rows: t.rounds.map((r, i) => [String(i + 1), rounds[i].label + (rounds[i].example ? ' · example' : ''), rateText(r)]),
    });
    blocks.push(line(`Round 1 to round ${t.rounds.length}: ${points(t.change.estimate)} points · 95% range ${points(t.change.low)} to ${points(t.change.high)} points.`));
    const p = t.trend.ok ? ` (trend test p = ${pText(t.trend.value.p)})` : '';
    blocks.push(
      line(t.direction === 'falling' ? `Rescues are falling across rounds${p}: the corrections are paying off.` : t.direction === 'rising' ? `Rescues are rising across rounds${p}.` : `No clear trend across rounds yet${p}.`, 'strong'),
    );
  }
  return { id: 'rescues', title: 'Rescues', blocks };
}

/** B18. What differs between two model runs, so a comparison says which variable it isolates. */
export type Varies = 'planner' | 'model' | 'both' | 'batch';
export function variesBetween(a: Pick<Pack, 'model' | 'planner' | 'plannerVersion'>, b: Pick<Pack, 'model' | 'planner' | 'plannerVersion'>): Varies {
  const samePlanner = (a.planner ?? '') === (b.planner ?? '') && (a.plannerVersion ?? '') === (b.plannerVersion ?? '');
  return a.model === b.model ? (samePlanner ? 'batch' : 'planner') : samePlanner ? 'model' : 'both';
}
const plannerText = (p: Pick<Pack, 'planner' | 'plannerVersion'>) => (p.planner ? p.planner + (p.plannerVersion ? ` ${p.plannerVersion}` : '') : 'no planner');
const VARIES_LINE: Record<Varies, (a: Pack, b: Pack) => string> = {
  planner: (a, b) => `Same model (${a.model}), different planner (${plannerText(a)} against ${plannerText(b)}): this comparison isolates the planner.`,
  model: (a) => `Same planner (${plannerText(a)}), different model: this comparison isolates the model.`,
  both: () => 'The model and the planner both differ, so this comparison cannot tell which of the two made the difference.',
  batch: () => 'Same model and planner, two batches: a difference here is drift between batches, not a better model.',
};

export interface CompareChoice {
  /** Index in `packs`. */
  pack: number;
  label: string;
  varies: Varies;
}

/** The model runs a model run can be compared with (B6): ones with counted runs, examples only when asked for. */
export function compareChoices(packs: readonly Pack[], sel: number, includeExamples: boolean): CompareChoice[] {
  const a = packs[sel];
  const order: Varies[] = ['planner', 'model', 'batch', 'both'];
  return packs
    .map((p, pack) => ({ p, pack }))
    .filter(({ p, pack }) => pack !== sel && !p.pending && compareCountsOf(p.runs).n > 0 && (includeExamples || !p.ex))
    .map(({ p, pack }): CompareChoice => ({ pack, label: `${pname(p)} · ${p.day}${p.ex ? ' · example' : ''}${replayCount(p.runs) ? ' · REPLAY' : ''}`, varies: variesBetween(a, p) }))
    .sort((x, y) => order.indexOf(x.varies) - order.indexOf(y.varies));
}

const sideLine = (letter: 'A' | 'B', p: Pack) => `${letter}: ${pname(p)} · ${p.day}${p.ex ? ' · example' : ''}${replayCount(p.runs) ? ' · REPLAY' : ''}`;

export function compareCard(packs: readonly Pack[], sel: number, other: number | null, includeExamples: boolean): Card {
  const a = packs[sel];
  const b = other === null ? undefined : packs[other];
  const blocks: Block[] = [];
  if (a.ex && !includeExamples) blocks.push(line('This is an example model run with generated runs. Examples are left out of comparisons unless you include them.', 'warn'));
  if (!b) {
    blocks.push(line(includeExamples ? 'There is no other model run with runs to compare with yet.' : 'There is no other model run with runs to compare with yet. Example model runs are left out.', 'strong'));
    return { id: 'compare', title: 'Compare', blocks };
  }
  const result = compare(compareCountsOf(a.runs), compareCountsOf(b.runs));
  blocks.push(line(sideLine('A', a)), line(sideLine('B', b)));
  if (!result.ok) {
    blocks.push(line('Not enough runs to tell: one of the two has no counted run.', 'strong'));
    return { id: 'compare', title: 'Compare', blocks };
  }
  const c = result.value;
  blocks.push(rateBlock('A · autonomous success', c.a), rateBlock('B · autonomous success', c.b));
  blocks.push(line(`Difference, B minus A: ${points(c.difference.estimate)} points · 95% range ${points(c.difference.low)} to ${points(c.difference.high)} points.`));
  blocks.push(line(`Probability that B beats A: ${probabilityText(c.probabilityBBeatsA)}, from these runs with no prior preference for either.`));
  blocks.push(line(`Fisher exact test: p = ${pText(c.fisherP)}. It is honest for one look at a number of runs fixed in advance.`));
  if (c.runsNeeded.ok) {
    const need = c.runsNeeded.value;
    blocks.push(
      line(
        c.evidence.decided
          ? `A planned test for a gap this size would use about ${need.perModel.toLocaleString('en-US')} runs per model at 80 percent power.`
          : `A planned test would need about ${need.perModel.toLocaleString('en-US')} runs per model to tell a gap this size at 80 percent power: about ${need.moreForA.toLocaleString('en-US')} more for A and about ${need.moreForB.toLocaleString('en-US')} more for B.`,
      ),
    );
  } else {
    blocks.push(line('The two rates are equal, so no number of runs separates them.'));
  }
  blocks.push(line(`Evidence so far: the runs are ${timesText(c.evidence.eValue)} times as likely if the models differ as if they are the same. A winner is named at ${c.evidence.threshold} times.`));
  blocks.push(
    line(
      c.verdict === 'not_clear'
        ? `Not enough runs to tell: the difference is not clear yet${c.runsNeeded.ok ? `, and about ${Math.max(c.runsNeeded.value.moreForA, c.runsNeeded.value.moreForB).toLocaleString('en-US')} more runs per model would tell` : ''}.`
        : `${c.verdict === 'b_better' ? 'B' : 'A'} is better than ${c.verdict === 'b_better' ? 'A' : 'B'} at 95 percent.`,
      'strong',
    ),
  );
  blocks.push(line(`${EVIDENCE_RULE} Looking after every run is safe.`, 'muted'));
  blocks.push(line(VARIES_LINE[variesBetween(a, b)](a, b)));
  if (replayCount(a.runs) || replayCount(b.runs)) blocks.push(line(REPLAY_COMPARISON, 'strong'));
  if (a.ex || b.ex) blocks.push(line('At least one side is an example model run with generated runs, not runs of a robot.', 'warn'));
  const aborted = outcomeCountsOf(a.runs).aborted + outcomeCountsOf(b.runs).aborted;
  if (aborted) blocks.push(line(`${plural(aborted, 'aborted run')} left out.`));
  return { id: 'compare', title: 'Compare', blocks };
}

export interface AbPair {
  pair: number;
  order: 'AB' | 'BA';
  a: { outcome: RunOutcome | null; runIndex: number | null };
  b: { outcome: RunOutcome | null; runIndex: number | null };
}

export const abPairs = (session: ApiAbSession): AbPair[] =>
  session.order.map((order, pair) => {
    const slot = (arm: AbArm) => {
      const found = session.slots.find((x) => x.pair === pair && x.arm === arm);
      return { outcome: found?.outcome ?? null, runIndex: found?.runIndex ?? null };
    };
    return { pair, order, a: slot('A'), b: slot('B') };
  });

/**
 * The paired counts comparePaired takes (B14). A pair counts when both of its runs have an outcome and neither was aborted;
 * a success is an autonomous success, as in every other comparison.
 */
export function pairedCountsOf(session: ApiAbSession): PairedCounts & { leftOut: number } {
  const counts = { both: 0, onlyA: 0, onlyB: 0, neither: 0, leftOut: 0 };
  for (const { a, b } of abPairs(session)) {
    if (!a.outcome || !b.outcome || a.outcome === 'aborted' || b.outcome === 'aborted') {
      if (a.outcome || b.outcome) counts.leftOut++;
      continue;
    }
    const okA = a.outcome === 'autonomous_success';
    const okB = b.outcome === 'autonomous_success';
    counts[okA ? (okB ? 'both' : 'onlyA') : okB ? 'onlyB' : 'neither']++;
  }
  return counts;
}

const sideName = (side: { model: string; planner: string }) => side.model + (side.planner ? ` + ${side.planner}` : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayText = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

/** The blocks of one A/B session: what B14 keeps with it, the pairs as they ran, and the paired result. */
export function abSessionBlocks(session: ApiAbSession): Block[] {
  const pairs = abPairs(session);
  const cell = (side: AbPair['a']) => (side.outcome ? `${OUTCOME_LABEL[side.outcome]} (#${side.runIndex})` : 'Not run yet');
  const counts = pairedCountsOf(session);
  const blocks: Block[] = [
    line(`A: ${sideName(session.a)} · B: ${sideName(session.b)}`, 'strong'),
    line(
      `${dayText(session.day)} · evaluator ${session.evaluator} · lighting: ${session.lightingNote || 'no note'} · criteria version ${session.criteriaVersion} · seed ${session.seed} · ${session.ended ? 'ended' : 'open'}`,
    ),
    line(`Run order: ${session.order.map((o) => (o === 'AB' ? 'A then B' : 'B then A')).join(', ')}.`),
    { kind: 'table', caption: 'Pairs, each on one reset', head: ['Pair', 'Order', 'A', 'B'], rows: pairs.map((p) => [String(p.pair + 1), p.order === 'AB' ? 'A then B' : 'B then A', cell(p.a), cell(p.b)]) },
  ];
  const paired = comparePaired(counts);
  if (!paired.ok) {
    blocks.push(line('Not enough runs to tell: no pair has both of its runs yet.', 'strong'));
  } else {
    const r = paired.value;
    blocks.push(rateBlock('A · autonomous success in pairs', r.a), rateBlock('B · autonomous success in pairs', r.b));
    blocks.push(line(`${plural(r.pairs, 'pair')}: both succeeded ${counts.both}, only A ${counts.onlyA}, only B ${counts.onlyB}, neither ${counts.neither}.`));
    blocks.push(line(`Exact McNemar test on the ${plural(r.discordant, 'pair')} where one model succeeded and the other did not: p = ${pText(r.mcnemarP)}.`));
    blocks.push(line(`Evidence so far: ${timesText(r.evidence.eValue)} times as likely if the models differ as if they are the same. A winner is named at ${r.evidence.threshold} times.`));
    blocks.push(line(r.verdict === 'not_clear' ? 'Not enough pairs to tell: the difference is not clear yet.' : `${r.verdict === 'b_better' ? 'B' : 'A'} is better than ${r.verdict === 'b_better' ? 'A' : 'B'} at 95 percent.`, 'strong'));
  }
  if (counts.leftOut) blocks.push(line(`${plural(counts.leftOut, 'pair')} left out: one of its runs is missing or was aborted.`));
  if (session.slots.some((x) => x.replay)) blocks.push(line(REPLAY_COMPARISON, 'strong'));
  return blocks;
}

const onSide = (side: { model: string; planner: string }, pack: Pick<Pack, 'model' | 'planner'>) => side.model === pack.model && side.planner === (pack.planner ?? '');

export function abCard(pack: Pack, sessions: readonly ApiAbSession[]): Card {
  const own = sessions.filter((x) => onSide(x.a, pack) || onSide(x.b, pack));
  const blocks = own.length
    ? [line('Two models run back to back on the same reset, in an order drawn from a seed. The pairs are compared as pairs.', 'muted'), ...own.flatMap(abSessionBlocks)]
    : [line('No A/B session includes this model and planner. Start one on Run: pick "A/B session" in the Model list.', 'strong')];
  return { id: 'ab', title: 'A/B sessions', blocks };
}

/** B6. Smoothness per run, measured in the browser from the stored joint positions; `ldlj` null for a run that could not be measured. */
export interface SmoothRun {
  e: number;
  ldlj: number | null;
  why?: string;
}

export function smoothCard(pack: Pack, measured: readonly SmoothRun[] | null): Card {
  const stored = pack.runs.filter((r) => r.cams !== undefined || measured?.some((m) => m.e === r.e));
  const blocks: Block[] = [line('Log dimensionless jerk of the joint positions of each run. Closer to zero is smoother. Compare runs recorded at the same frame rate.', 'muted')];
  if (!measured) {
    blocks.push(line(stored.length ? `Measuring ${plural(stored.length, 'run')} with stored files.` : 'No run of this model run has stored joint positions, so there is nothing to measure.', 'strong'));
    return { id: 'smooth', title: 'Smoothness', blocks };
  }
  const values = measured.filter((m): m is SmoothRun & { ldlj: number } => m.ldlj !== null);
  const summary = summarize(values.map((m) => m.ldlj));
  if (summary.ok) {
    const s = summary.value;
    blocks.push(line(`Median ${s.median.toFixed(2)} · middle half ${s.q1.toFixed(2)} to ${s.q3.toFixed(2)} · range ${s.min.toFixed(2)} to ${s.max.toFixed(2)} · ${plural(s.n, 'run')} measured, ${pack.runs.length - s.n} without stored joint positions.`, 'strong'));
    blocks.push({ kind: 'table', caption: 'Smoothness per run', head: ['Run', 'Log dimensionless jerk'], rows: measured.map((m) => [`#${m.e}`, m.ldlj === null ? `not measured: ${m.why ?? 'no stored joint positions'}` : m.ldlj.toFixed(2)]) });
  } else {
    blocks.push(line('No run of this model run has stored joint positions, so there is nothing to measure.', 'strong'));
  }
  return { id: 'smooth', title: 'Smoothness', blocks };
}

const NO_COUNTED_RUN = 'no counted run';

/**
 * B12. One model and planner across the stations of the company: all stations together, then each on its own. `rows` is what the
 * server counted for every station, null while it is being read or when the read failed. A station pools every batch it ran of the model and planner.
 */
export function stationsCard(pack: Pack, rows: readonly ApiStationResults[] | null, failed = false): Card {
  const card = (blocks: Block[]): Card => ({ id: 'stations', title: 'Stations', blocks });
  if (pack.ex) return card([line('This is an example model run with generated runs. Examples are not counted across stations.', 'strong')]);
  if (!rows) return card([line(failed ? 'The runs of the stations could not be read. Open this tab again to try once more.' : 'Reading the runs of every station.', 'strong')]);
  const own = rows.filter((row) => row.model === pack.model && (row.planner ?? '') === (pack.planner ?? '') && (row.plannerVersion ?? '') === (pack.plannerVersion ?? ''));
  if (!own.length) return card([line('No station has saved runs of this model and planner yet.', 'strong')]);

  const sum = (pick: (row: ApiStationResults) => number) => own.reduce((total, row) => total + pick(row), 0);
  const all = { autonomous: sum((r) => r.autonomous), helped: sum((r) => r.helped), failed: sum((r) => r.failed), aborted: sum((r) => r.aborted), intervened: sum((r) => r.intervened) };
  const pooled = outcomeRates(all);
  const several = own.length > 1;
  const blocks: Block[] = [line(`Every saved run of ${pname(pack)} on each station of the company, all of its batches together. Example model runs are left out.`, 'muted')];
  if (pooled.ok && several) {
    blocks.push(rateBlock('All stations · autonomous success', pooled.value.autonomous), rateBlock('All stations · intervention rate', pooled.value.intervention, ' · runs with a takeover'));
  }
  blocks.push({
    kind: 'table', caption: 'By station', head: ['Station', 'Autonomous success', 'Intervention rate'],
    rows: [...own, ...(several ? [{ station: 'All stations', current: false, ...all }] : [])].map((row) => {
      const rates = outcomeRates(row);
      return [row.station + (row.current ? ' · this station' : ''), rates.ok ? rateText(rates.value.autonomous) : NO_COUNTED_RUN, rates.ok ? rateText(rates.value.intervention) : NO_COUNTED_RUN];
    }),
  });
  if (!several) blocks.push(line(`Only ${own[0].station} has runs of this model and planner, so there is nothing to split or pool yet.`, 'strong'));
  else blocks.push(line('Stations differ in arm, cameras and lighting. The range for all stations treats their runs as one setup, so it is too narrow if the stations differ.', 'warn'));
  if (all.aborted) blocks.push(line(`${plural(all.aborted, 'aborted run')} left out of every rate.`));
  const replays = sum((r) => r.replays);
  if (replays) blocks.push(line(REPLAY_SENTENCE(replays, all.autonomous + all.helped + all.failed + all.aborted), 'strong'));
  return card(blocks);
}

/** The plain text of a block, as the report prints it and as a screen reader hears it. */
export function blockLines(block: Block): string[] {
  switch (block.kind) {
    case 'rate':
    case 'dist':
      return [`${block.label}: ${block.text}`];
    case 'line':
      return [block.text];
    case 'table':
      return [block.caption, block.head.join(' | '), ...block.rows.map((row) => row.join(' | '))];
  }
}
