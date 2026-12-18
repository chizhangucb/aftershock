import {
  ACCOUNT, FTYPES, HARDWARE, RUN_MODELS, STATION_ID, autoLabel, isUnlabelled, outcomeOf, seedCrit, seedDemos, seedModels, seedPacks, seedPlanner, seedTasks,
  type CritGroup, type CritRow, type DemoPack, type EpisodeFlag, type HardwareCard, type Model, type Pack, type PlannerSetup, type PolicyHost,
  type RobotId, type Run, type Seg, type SubtaskAgreement, type Task, type TrainMethod,
} from '../domain';
import type { OutcomeCounts } from '../contract';
import type { WatchStart } from '../server/ingest/contract';

export const ROUTES = ['station', 'run', 'review', 'train', 'results', 'account'] as const;
export type Route = (typeof ROUTES)[number];
export const DEFAULT_ROUTE: Route = 'review';

/** "drive": AfterShock runs the control loop. "log" (shown as Watch): the customer's software runs it and the logger only records. */
export type Mode = 'drive' | 'log';
export const MODE_STORAGE_KEY = 'as_mode';

/** "system" follows the device; the other two are the viewer's own choice, kept in this browser. */
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_STORAGE_KEY = 'as_theme';
export const parseTheme = (stored: string | null): Theme => THEMES.find((t) => t === stored) ?? 'system';

/** What a hash asks for: a screen and, for Review, a run by its row id and a time in seconds: `#review/<runId>?t=12.4`. */
export interface Link {
  route: Route | null;
  run?: string;
  t?: number;
}

/** '' or '#' is the default route; an unknown hash shows no screen, as in the prototype. */
export function parseLink(hash: string): Link {
  const [, name, run, query] = /^#?([^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/.exec(hash || '#' + DEFAULT_ROUTE) ?? [];
  if (!(ROUTES as readonly string[]).includes(name)) return { route: null };
  const route = name as Route;
  if (route !== 'review' || !run) return { route };
  const t = Number(new URLSearchParams(query ?? '').get('t') ?? NaN);
  return { route, run, ...(Number.isFinite(t) && t >= 0 ? { t } : {}) };
}

export const parseRoute = (hash: string): Route | null => parseLink(hash).route;

/** The hash that opens a run at a time. Hundredths of a second are finer than a frame, so the frame survives the round trip. */
export const reviewHash = (run: string, seconds: number) => `#review/${run}?t=${Number(seconds.toFixed(2))}`;

/**
 * One live run on the Run screen.
 * Only Drive mode has one: in Watch mode Run shows what the logger sends and stays idle.
 * idle: nothing runs.
 * running: the policy or a human drives; `t` counts frames, `segs` grows with each tick.
 * ended: it waits for Success or Fail.
 */
export type LiveRun =
  | { phase: 'idle' }
  | { phase: 'running'; id: number; driver: 'policy' | 'human'; t: number; segs: Seg[]; len: number }
  | { phase: 'ended'; id: number; t: number; segs: Seg[]; len: number };

/** B15 and B7. The filter chips: every run, one of three outcomes, the suspect labels, the flagged episodes. */
export const REVIEW_FILTERS = ['all', 'autonomous', 'helped', 'failed', 'suspect', 'flagged'] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

/** What the server says about the open pack beyond its runs. Asked again after every save. */
export interface PackFacts {
  packId: string;
  counts: OutcomeCounts | null;
  /** Ids of the labelled runs where the detector and the labels disagree by more than 0.3 s. */
  suspects: string[];
  flagged: { runId: string; flags: EpisodeFlag[] }[];
}

/** The runs of a pack that a filter chip lists, in list order. */
export function runsShown<R extends Pick<Run, 'id' | 'o' | 's' | 'outcome'>>(runs: readonly R[], filter: ReviewFilter, facts?: PackFacts | null): readonly R[] {
  switch (filter) {
    case 'all':
      return runs;
    case 'autonomous':
      return runs.filter((r) => outcomeOf(r) === 'autonomous_success');
    case 'helped':
      return runs.filter((r) => outcomeOf(r) === 'completed_with_help');
    case 'failed':
      return runs.filter((r) => outcomeOf(r) === 'failed');
    case 'suspect':
      return runs.filter((r) => r.id !== undefined && !!facts?.suspects.includes(r.id));
    case 'flagged':
      return runs.filter((r) => r.id !== undefined && !!facts?.flagged.some((f) => f.runId === r.id));
  }
}
export type Drag = { kind: 'fail' } | { kind: 'boundary'; lane: 'drive' | 'task'; i: number } | { kind: 'split'; rescue: number } | { kind: 'event'; id: string };
/** A drag in flight, with the frame it started from: letting go at that frame changed nothing. */
export type ActiveDrag = Drag & { from: number | null };

export interface AppState {
  /** False until the client has read the URL and saved mode. Every screen stays hidden until then. */
  ready: boolean;
  route: Route | null;
  mode: Mode;
  theme: Theme;
  tasks: Task[];
  station: {
    subSel: { task: number; sub: number } | null;
    /** The station's name as the database holds it, "so101-01". */
    name: string;
    /** True until the station has its first run or logger episode: nothing has connected to it yet. */
    fresh?: boolean;
    hardware: HardwareCard[];
    robot: RobotId;
    policyHost: PolicyHost;
    /** Detail line shown per hardware card, in card order. */
    hwOpen: boolean[];
    /** The line under the mode row, shared by the robot note and auto detect. */
    automsg: { hidden: boolean; text: string };
    /** Seconds left in auto detect, null when it is not running. */
    detectN: number | null;
    /** Record-a-demo countdowns in flight, one per task at most. */
    rec: { task: number; n: number }[];
  };
  crit: Record<CritGroup, CritRow[]>;
  planner: PlannerSetup;
  run: {
    models: string[];
    model: string;
    planner: string;
    refOpen: boolean;
    live: LiveRun;
    /** Bumped on each takeover so the auto-end timer can key on it. */
    takeovers: number;
    seq: number;
  };
  packs: Pack[];
  review: {
    pack: number;
    filter: ReviewFilter;
    /** Run id (`e`) of the open run inside the current pack. */
    cur: number;
    showInfo: boolean;
    editing: boolean;
    drag: ActiveDrag | null;
    /** Small screens: true shows the run, false the list. */
    detail: boolean;
    ftypes: string[];
    /** Bumped when the open run is replaced by the server's copy, so the stage draws it afresh. */
    rev: number;
    /** B7. Run numbers picked in the list for a bulk action, and the row a Shift-click measures its range from. */
    sel: number[];
    anchor: number | null;
    /** Row ids of the runs the last bulk action changed, which its Undo reverts; null once anything else was edited. */
    lastBulk: string[] | null;
    facts: PackFacts | null;
    /** B7. Per subtask, how many labelled runs the rules ended within 0.3 s of the label; null until the server has said. */
    agreement: SubtaskAgreement[] | null;
    /** A link asked the open run to show this time. `n` counts the requests, so asking for the same time twice is two requests. */
    seek: { n: number; t: number } | null;
  };
  train: {
    models: Model[];
    demos: DemoPack[];
    base: number;
    method: TrainMethod;
    /** null while the name follows the automatic suggestion. */
    name: string | null;
    /** Expanded data cards and packs: "teleop", "rec", "teleop0", "rec1". */
    open: string[];
    made: string | null;
  };
  results: {
    sel: number;
    receiptOpen: boolean;
    open: number[];
    detail: boolean;
  };
  /** `stations` is every station of the company by name; a state built without a server has the one. */
  account: { company: string; key: string; note: string; stations?: string[] };
  /**
   * What the logger has sent: the arrival number polling asks after, the station's last checked episode, and the run that just arrived, shown on Run's pill for a moment.
   */
  watch: WatchStart & { arrived: { n: number; text: string } | null };
}

export const NO_LOGGER: WatchStart = { cursor: 0, last: null };

export const activeTask = (tasks: readonly Task[]) => tasks.find((t) => t.inUse) ?? tasks[0];
export const subtaskNames = (tasks: readonly Task[]) => activeTask(tasks).subtasks.map((s) => s.name);

/** The part of the state the database holds. The server's PersistedState is this with a row id on every task, pack, run and demo pack. */
export interface Persisted {
  tasks: Task[];
  station: Pick<AppState['station'], 'name' | 'fresh' | 'robot' | 'policyHost' | 'hardware'>;
  crit: AppState['crit'];
  planner: Pick<PlannerSetup, 'llm' | 'rules'>;
  run: Pick<AppState['run'], 'models'>;
  packs: Pack[];
  review: Pick<AppState['review'], 'ftypes'>;
  train: Pick<AppState['train'], 'models' | 'demos'>;
  account: AppState['account'];
}

/** What the database holds on a fresh seed, built from the same lib/domain data the seed script loads. Tests start from it. */
function seedPersisted(): Persisted {
  const tasks = seedTasks();
  const names = subtaskNames(tasks);
  const packs = seedPacks(names.length);
  packs[0].runs.forEach((r) => (r.labels = autoLabel(r, names)));
  const { llm, rules } = seedPlanner();
  return {
    tasks,
    station: { name: STATION_ID, robot: 'so101', policyHost: 'local', hardware: HARDWARE.map((card) => ({ ...card })) },
    crit: seedCrit(),
    planner: { llm, rules },
    run: { models: [...RUN_MODELS] },
    packs,
    review: { ftypes: [...FTYPES] },
    train: { models: seedModels(), demos: seedDemos() },
    account: { company: ACCOUNT.company, key: ACCOUNT.key, note: ACCOUNT.keyNote },
  };
}

/** The state a page starts in: what the database holds, plus the screen state nothing persists at its starting values. */
export function initialState(persisted: Persisted = seedPersisted(), watch: WatchStart = NO_LOGGER, agreement: SubtaskAgreement[] | null = null): AppState {
  const { tasks, packs } = persisted;
  // B3. Review opens on the most recent unlabelled run of the packs that are not examples; with none, on the first failed run of the first pack.
  const open = packs
    .flatMap((p, pack) => (p.ex || p.pending ? [] : p.runs.filter(isUnlabelled).map((run) => ({ pack, run, at: `${p.date ?? ''} ${run.t}` }))))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.run.e - a.run.e))[0];
  const first = packs[open?.pack ?? 0]?.runs ?? [];
  return {
    ready: false,
    route: null,
    mode: 'drive',
    theme: 'system',
    tasks,
    station: {
      subSel: null,
      ...persisted.station,
      hwOpen: persisted.station.hardware.map(() => false),
      automsg: { hidden: true, text: '' },
      detectN: null,
      rec: [],
    },
    crit: persisted.crit,
    planner: { ...persisted.planner, keyFor: null, gen: false },
    run: { models: persisted.run.models, model: persisted.run.models[0], planner: '', refOpen: false, live: { phase: 'idle' }, takeovers: 0, seq: 0 },
    packs,
    review: {
      pack: open?.pack ?? 0, filter: 'all', cur: (open?.run ?? first.find((r) => r.o === 'f') ?? first[0])?.e ?? 0, showInfo: false, editing: false, drag: null, detail: false,
      ftypes: persisted.review.ftypes, rev: 0, sel: [], anchor: null, lastBulk: null, facts: null, agreement, seek: null,
    },
    train: { ...persisted.train, base: 0, method: 'lora', name: null, open: [], made: null },
    results: { sel: 0, receiptOpen: false, open: [], detail: false },
    account: persisted.account,
    watch: { ...watch, arrived: null },
  };
}
