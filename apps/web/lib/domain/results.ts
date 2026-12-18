import { FAILURE_EVENT_KINDS, type FailureEventKind } from '../contract';
import { FAILURE_EVENT_LABEL, autoLabel, capitalize, isRescued, spanAt } from './labels';
import { sectionOf, type Report, type ReportSection } from './report';
import { ids, pname, selFrames, sourcePack } from './packs';
import { countedRuns, outcomeCountsOf, packRate, percent, type Block, type Card } from './results-view';
import { outcomeOf } from './review';
import { FPS, type DemoPack, type Pack, type Run } from './types';

/**
 * List order on Results: model runs not run yet first, then by the day they ran, newest first, in list order within a day.
 * Never by rate: with different run counts a higher percent is not a better model (SPEC B6).
 */
// A model run made on this page a moment ago has no date until the server answers; it ran today.
const day = (p: Pack) => p.date ?? (p.day === 'Today' ? '9999' : '');
export const resultsOrder = (packs: readonly Pack[]) =>
  packs
    .map((_, i) => i)
    .sort((a, b) => Number(!!packs[b].pending) - Number(!!packs[a].pending) || day(packs[b]).localeCompare(day(packs[a])));

export interface SuccessCard {
  k: number;
  n: number;
  percent: number;
  /** Wilson 95 percent range as fractions. */
  range: [number, number];
  rescued: number;
  note: string;
}

/**
 * The headline card. A success is an autonomous success (B15): a run a person had to finish is counted apart, in the note here
 * and with its own range on the Outcomes card. Aborted runs are in no rate. Null when no run counts.
 */
export function successCard(runs: readonly Run[]): SuccessCard | null {
  const counts = outcomeCountsOf(runs);
  const rate = packRate(runs);
  if (!rate) return null;
  const rescued = countedRuns(runs).filter(isRescued).length;
  return {
    k: rate.k,
    n: rate.n,
    percent: percent(rate.rate),
    range: [rate.low, rate.high],
    rescued,
    note:
      `95% range ${percent(rate.low)} to ${percent(rate.high)}% · ${rescued} rescued` +
      (counts.helped ? ` · ${counts.helped} more completed with help` : '') +
      (counts.aborted ? ` · ${counts.aborted} aborted, left out` : ''),
  };
}

export interface FailureRow {
  subtask: string;
  /** Index on the purple subtask scale. */
  swatch: number;
  /** Only the first reason of a subtask shows the subtask cell. */
  first: boolean;
  reason: string;
  count: number;
  /** The first run of the group, which shows the failure: its number, its row id once it has one, and the second the marker is at. */
  example: { e: number; id?: string; seconds: number };
}

export const NO_MARKER = 'no failure marker';
export const NO_REASON = 'No reason set';

/** Failed runs grouped by the subtask under the failure marker, then by reason, most common first. An aborted run did not fail. */
export function failureTable(runs: readonly Run[], subtasks: readonly string[]): { failed: number; rows: FailureRow[] } {
  const fails = runs.filter((r) => outcomeOf(r) === 'failed');
  const by: Record<string, Record<string, { count: number; example: FailureRow['example'] }>> = {};
  fails.forEach((r) => {
    const labels = autoLabel(r, subtasks);
    // A run someone failed without placing the marker or picking a reason says so in words.
    const t = spanAt(labels.task, labels.fail)?.[0] || NO_MARKER;
    const why = labels.ftype ?? NO_REASON;
    const group = ((by[t] ??= {})[why] ??= { count: 0, example: { e: r.e, ...(r.id ? { id: r.id } : {}), seconds: (labels.fail ?? 0) / FPS } });
    group.count++;
  });
  const order = subtasks.filter((t) => by[t]).concat(Object.keys(by).filter((t) => !subtasks.includes(t)));
  const rows = order.flatMap((t) =>
    Object.entries(by[t])
      .sort((x, y) => y[1].count - x[1].count)
      .map(([reason, group], j): FailureRow => ({ subtask: t, swatch: Math.max(0, subtasks.indexOf(t)), first: j === 0, reason, ...group })),
  );
  return { failed: fails.length, rows };
}

export interface EventRow {
  kind: FailureEventKind;
  /** How many events of the kind the runs hold, and in how many runs. */
  events: number;
  runs: number;
  /** The first event of the kind, to look at. */
  example: { e: number; id?: string; seconds: number };
}

/**
 * B6. The failure events placed on the timelines of the runs, by kind, in the order SPEC B6 lists the kinds. A run can hold
 * several, and a run that did not fail can hold one: a drop that was picked up again is still a drop. Aborted runs are left out.
 */
export function eventTable(runs: readonly Run[]): { events: number; runs: number; rows: EventRow[] } {
  const counted = countedRuns(runs).filter((r) => r.review?.events?.length);
  const rows = FAILURE_EVENT_KINDS.flatMap((kind): EventRow[] => {
    const holding = counted.filter((r) => r.review!.events!.some((x) => x.kind === kind));
    if (!holding.length) return [];
    const first = holding[0];
    return [{
      kind, runs: holding.length, events: holding.reduce((n, r) => n + r.review!.events!.filter((x) => x.kind === kind).length, 0),
      example: { e: first.e, ...(first.id ? { id: first.id } : {}), seconds: first.review!.events!.find((x) => x.kind === kind)!.frame / FPS },
    }];
  });
  return { events: rows.reduce((n, row) => n + row.events, 0), runs: counted.length, rows };
}

export interface Receipt {
  planner?: string;
  base: string;
  training: string;
  recipe: string;
  prompts: string;
  sources: { name: string; day: string; ex: boolean; count: string; idsLine: string; frames: string }[];
  total: string;
}

/** What a model was trained on, source by source. */
export function receipt(p: Pack, packs: readonly Pack[], demos: readonly DemoPack[]): Receipt {
  const sel = p.sel ?? [];
  const tot = sel.reduce((a, x) => a + x.runs.length, 0);
  const fr = sel.reduce((a, x) => a + selFrames(x, packs, demos), 0);
  return {
    planner: p.planner,
    base: p.base,
    training: `${p.method} · 10k steps`,
    recipe: p.recipe,
    prompts: p.prompts,
    sources: sel.map((x) => {
      const src = sourcePack(x, packs, demos);
      return {
        name: pname(src),
        day: src.day,
        ex: !!src.ex,
        count: `${x.runs.length} ${x.k === 'teleop' ? 'episodes' : 'rescues'}`,
        idsLine: `${x.k === 'teleop' ? 'Episodes' : 'Runs'} ${ids(x.runs)}`,
        frames: `${selFrames(x, packs, demos).toLocaleString('en-US')} fr`,
      };
    }),
    total: `${tot} episodes · ${fr.toLocaleString('en-US')} frames`,
  };
}

/**
 * The failure table with a run to look at for each row (B6): the first run of the group, opened in Review at its failure marker.
 * `link` makes the hash of a run by its row id; a run the server has not answered for yet has no link.
 */
export function failuresCard(pack: Pack, subtasks: readonly string[], link: (runId: string, seconds: number) => string): Card {
  const { failed, rows } = failureTable(pack.runs, subtasks);
  const marked = eventTable(pack.runs);
  const blocks: Block[] = failed
    ? [
        { kind: 'line', text: `${failed} failed. Each row names one run to watch: it opens in Review at the failure marker.`, tone: 'muted' },
        {
          kind: 'table', caption: 'Failures by subtask and reason', head: ['Subtask', 'Reason', 'Runs', 'Example'],
          rows: rows.map((row) => [capitalize(row.subtask), row.reason, String(row.count), `#${row.example.e} at ${row.example.seconds.toFixed(1)} s`]),
          swatches: rows.map((row) => row.swatch),
          links: rows.map((row) => (row.example.id ? link(row.example.id, row.example.seconds) : null)),
        },
      ]
    : [{ kind: 'line', text: 'No failures.', tone: 'strong' }];
  // The events table shows once someone has placed an event; a model run without one reads as it did before.
  if (marked.events) {
    blocks.push(
      {
        kind: 'line', tone: 'muted',
        text: `${marked.events} failure ${marked.events === 1 ? 'event' : 'events'} placed on the ${marked.runs === 1 ? 'timeline of 1 run' : `timelines of ${marked.runs} runs`} in Review. A run can hold several, and a run that did not fail can hold one.`,
      },
      {
        kind: 'table', caption: 'Failure events by kind', head: ['Event', 'Events', 'Runs', 'Example'],
        rows: marked.rows.map((row) => [FAILURE_EVENT_LABEL[row.kind], String(row.events), String(row.runs), `#${row.example.e} at ${row.example.seconds.toFixed(1)} s`]),
        links: marked.rows.map((row) => (row.example.id ? link(row.example.id, row.example.seconds) : null)),
      },
    );
  }
  return { id: 'failures', title: 'Failures', blocks };
}

export interface ReportInput {
  pack: Pack;
  /** "Oct 26" or "Today" as the screen shows it. */
  cards: Card[];
  subtasks: readonly string[];
  crit: Record<'cstep' | 'cok', readonly (readonly [string, string])[]>;
  task: string;
  /** The address of this app, for the links of the failure table. */
  origin: string;
  /** "2026-11-13 15:04", the viewer's clock. */
  made: string;
}

/** The report of a model run: its criteria, the headline card and every card the screen has for it, in screen order. */
export function buildReport(input: ReportInput): Report {
  const { pack, cards, crit } = input;
  const success = successCard(pack.runs);
  const criteria = (title: string, rows: readonly (readonly [string, string])[]): Block[] => [{ kind: 'line', text: title, tone: 'strong' }, ...rows.map(([name, sentence]): Block => ({ kind: 'line', text: `${name}: ${sentence}` }))];
  return {
    title: 'AfterShock report',
    meta: [`Model run: ${pname(pack)} · ${pack.day}${pack.ex ? ' · example' : ''}`, `Task: ${input.task}`, `Made ${input.made}`],
    sections: [
      { title: 'Criteria', blocks: [...criteria('Success when', crit.cok), ...criteria('Step in when', crit.cstep)] },
      {
        title: 'Success rate',
        blocks: success
          ? [{ kind: 'rate', label: 'Autonomous success', text: `${success.percent}% · ${success.k} of ${success.n} runs · ${success.note}`, rate: success.k / success.n, low: success.range[0], high: success.range[1] }]
          : [{ kind: 'line', text: 'No counted runs yet.' }],
      },
      ...cards.map((card): ReportSection => {
        const links = card.blocks.flatMap((block) => (block.kind === 'table' && block.links ? block.rows.flatMap((row, i) => (block.links![i] ? [{ text: `Open ${row.at(-1)}`, url: input.origin + '/' + block.links![i] }] : [])) : []));
        return { ...sectionOf(card), ...(links.length ? { links } : {}) };
      }),
    ],
  };
}
