// What the page and the data API say to each other: plain types and the outcome rules, with nothing that only a server needs.
// The request schemas live in lib/server/contract.ts, so zod stays out of the browser.
import type { BuiltDataset, DataOptions, Estimates } from './server/train/contract';
import type { CritGroup, CritRow, DemoPack, Driver, HardwareCard, Model, Outcome, Pack, PolicyHost, RobotId, RulesSource, Run, Task } from './domain';

/**
 * The header a page sends with the name of the station it was loaded for. The station cookie is shared by every tab of the
 * browser, so the arm routes refuse a page of a station the browser has left since.
 */
export const PAGE_STATION_HEADER = 'x-aftershock-station';

export const RUN_OUTCOMES = ['autonomous_success', 'completed_with_help', 'failed', 'aborted'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];
export const SEGMENT_KINDS = ['policy', 'recovery', 'correction'] as const;
export type SegmentKind = (typeof SEGMENT_KINDS)[number];
/** B6. The kinds of failure event on the timeline of a run, placed by a person in Review or sent by a logger. */
export const FAILURE_EVENT_KINDS = ['drop', 'wrong_grasp', 'collision'] as const;
export type FailureEventKind = (typeof FAILURE_EVENT_KINDS)[number];
/** One failure event of a run. The id is made by the page that placed it, or by the server for one a logger sent. */
export interface FailureEvent {
  id: string;
  kind: FailureEventKind;
  frame: number;
}
/** Who chooses the action the robot is sent, as a logger says it per frame and while it records. */
export const EPISODE_DRIVERS = ['policy', 'human'] as const;
export type EpisodeDriver = (typeof EPISODE_DRIVERS)[number];
/** B12. What an arm is doing, as the station list says it. */
export const ARM_STATES = ['idle', 'policy_running', 'needs_help', 'human_driving'] as const;
export type ArmState = (typeof ARM_STATES)[number];
/**
 * B12. What the station list asks of the Run screen that drives a station's arm. `id` names one press of Take over:
 * the screen tells its runner once per id, so a command read twice moves the arm once.
 */
export interface ArmCommand {
  kind: 'takeover';
  id: string;
}

/** The T1 two-value look of a four-value outcome: both kinds of success show as success. */
export const outcomeLook = (outcome: RunOutcome): Outcome =>
  outcome === 'autonomous_success' || outcome === 'completed_with_help' ? 's' : 'f';

/** The four-value outcome a T1 Success or Fail press means. A success a human helped with is not autonomous. */
export const outcomeFromLook = (look: Outcome, rescued: boolean): RunOutcome =>
  look === 'f' ? 'failed' : rescued ? 'completed_with_help' : 'autonomous_success';

/** The T1 lane a segment draws on: recovery and correction are both the orange rescue lane. */
export const driverOfKind = (kind: SegmentKind): Driver => (kind === 'policy' ? 'b' : 'e');
/** A T1 rescue stretch is a correction; the first pass then splits its recovery part off (B16, splitRescue). */
export const kindOfDriver = (driver: Driver): SegmentKind => (driver === 'b' ? 'policy' : 'correction');

export type WithId<T> = T & { id: string };

export type LabelSource = 'auto' | 'human';
/** B7. A label a detector or the logger made is "proposed" until a person confirms or edits it. */
export type LabelState = 'proposed' | 'confirmed';
export interface LabelMark {
  source: LabelSource;
  state: LabelState;
}

/** What Review pro knows about a run beyond the T1 store shape. Additive: the T1 screens never read it. */
export interface RunReview {
  /** True when the outcome and every label are confirmed. */
  labelled: boolean;
  outcome: LabelMark;
  /** One mark per span of `labels.task`, in the same order. */
  task: LabelMark[];
  /** The failure marker's mark; missing when the run has no failure row. */
  fail?: LabelMark;
  /** Id of the detector whose proposal is stored for the run, null when none is. */
  detector: string | null;
  /** B3. The reviewer's 1 to 5 rating. */
  quality: number | null;
  /** Left out of training packs. */
  excluded: boolean;
  /**
   * B16. One entry per rescue, in the order of the 'e' stretches of `s`: recovery runs from `start` to `split`, correction from
   * `split` to `end`. `split` equals `start` when the rescue has no recovery part.
   */
  rescues: { start: number; split: number; end: number }[];
  /**
   * B5. Where the episode says it came from, when that is a replay: the text starts with "REPLAY". A replayed run is a recording
   * played back as if it were the robot, so its outcome says nothing about the model it is filed under.
   */
  replay?: string;
  /** B13. The Hub dataset and episode an imported run came from, which a deep-dive viewer opens by name. */
  source?: { dataset: string; episode: number };
  /** B6. The failure events placed on the run's timeline, in frame order; missing when it has none. */
  events?: FailureEvent[];
  /** B5. The takeovers the runner measured, in frame order. `flagged`: the jump at the handover was above the threshold in use. */
  corrections?: { start: number; end: number; jumpDeg: number; flagged: boolean }[];
}

/** True for a run that is a recording played back, not a rollout. */
export const isReplay = (run: { review?: Pick<RunReview, 'replay'> }): boolean => run.review?.replay !== undefined;

/** A run as the store holds it, plus its row id, four-value outcome and Review pro state. */
export type ApiRun = WithId<Run> & { outcome: RunOutcome; review?: RunReview };

/** B15. The filter chips of one pack. `all` is the sum of the four outcomes. */
export interface OutcomeCounts {
  packId: string;
  all: number;
  autonomous: number;
  helped: number;
  failed: number;
  aborted: number;
}
export type ApiPack = WithId<Omit<Pack, 'runs'>> & { runs: ApiRun[] };

/** The persisted part of the store's AppState, slice for slice. */
export interface PersistedState {
  tasks: WithId<Task>[];
  station: { name: string; fresh?: boolean; robot: RobotId; policyHost: PolicyHost; hardware: HardwareCard[] };
  crit: Record<CritGroup, CritRow[]>;
  planner: { llm: { name: string; connected: boolean; cost: string }[]; rules: RulesSource };
  run: { models: string[] };
  packs: ApiPack[];
  review: { ftypes: string[] };
  train: { models: Model[]; demos: WithId<DemoPack>[] };
  account: { company: string; key: string; note: string; stations?: string[] };
}

export interface Bootstrap {
  company: { id: string; name: string };
  station: { id: string; name: string };
  hardware: HardwareCard[];
  /** False while the account shows the seed key look and no key exists yet. */
  hasApiKey: boolean;
  state: PersistedState;
}

export type StationSlices = Pick<PersistedState, 'tasks' | 'station' | 'crit' | 'planner'>;

export type TrainJobState = 'queued' | 'preparing' | 'training' | 'done' | 'failed';

/** A training job as the Train and Results screens read it. */
export interface ApiTrainJob {
  id: string;
  model: string;
  base: string;
  method: 'full' | 'lora';
  state: TrainJobState;
  steps: number;
  recipe: string;
  data: string;
  prompts: string;
  createdAt: string;
  sources: { kind: 'teleop' | 'rec'; source: string; runs: number[] }[];
  /** Null on a seeded receipt, which never went through the queue. */
  backend: 'lerobot' | 'openpi' | null;
  batchSize: number | null;
  holdoutFraction: number;
  /** The B8 data options the job was started with. Empty on a seeded receipt. */
  options: Partial<DataOptions>;
  estimates: Estimates | null;
  /** A runner holds the job right now. `queued` with `leased` is a job a runner took and has not reported on yet. */
  leased: boolean;
  leaseExpiresAt: string | null;
  /** How often the job went back to the queue because its runner stopped reporting. */
  requeued: number;
  /** The runner that holds the job, or held it last. */
  runner: { id: string; name: string; host: string } | null;
  /** Cancel was pressed and the runner has not confirmed it yet. */
  cancelRequested: boolean;
  /** The job failed because it was cancelled. */
  cancelled: boolean;
  /** Why no runner can take the job as it stands, or null. */
  blockedReason: string | null;
  progress: { step: number | null; totalSteps: number; loss: number | null; etaS: number | null; dataset: BuiltDataset | null };
  checkpoint: { uri: string; sizeBytes: number; sha256: string | null } | null;
  valActionError: number | null;
  failureReason: string | null;
  secondsPerStep: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** B4 lineage: which round of training this model is, and what built it. */
  lineage: {
    /** 1 for a model trained from a base model, one more for each trained model before it. */
    round: number;
    /** Demo packs of the Train screen, and model runs whose picked runs a human drove from start to end (an imported dataset). */
    demoPacks: { id: string; name: string; episodes: number }[];
    /** Runs a policy drove at least part of. `model` is the model they were collected on. */
    recoveryPacks: { id: string; model: string; planner: string | null; day: string | null; runs: number }[];
  };
}

/** One job with what the progress card draws. */
export interface ApiTrainJobDetail {
  job: ApiTrainJob;
  /** The last 50 log lines the runner sent. */
  log: string[];
  /** Loss per step of the newest claim, in step order. */
  loss: { step: number; loss: number }[];
  /** The newest events, oldest first. */
  events: { seq: number; state: TrainJobState; step: number | null; loss: number | null; receivedAt: string }[];
}

export interface ApiRunner {
  id: string;
  name: string;
  host: string;
  gpus: { name: string; memory_total_gb: number; memory_free_gb: number }[];
  backends: string[];
  version: string;
  lastSeenAt: string;
}

export type AbArm = 'A' | 'B';
export type AbOrder = 'AB' | 'BA';

/** B14. One run slot of an A/B session. `position` 0 runs first on the pair's reset. */
export interface ApiAbSlot {
  pair: number;
  position: 0 | 1;
  arm: AbArm;
  /** Null until the run is saved and attached. */
  runId: string | null;
  /** The run number inside its model run, as "#3" shows it. */
  runIndex: number | null;
  outcome: RunOutcome | null;
  replay: boolean;
  hasPhoto: boolean;
}

export interface AbSide {
  model: string;
  /** '' for no planner. */
  planner: string;
}

/** B14. An A/B session with what SPEC B14 keeps: evaluator, day, lighting note, criteria version and run order. */
export interface ApiAbSession {
  id: string;
  a: AbSide;
  b: AbSide;
  pairs: number;
  seed: number;
  /** The order of each pair, as abSchedule drew it from the seed. */
  order: AbOrder[];
  evaluator: string;
  lightingNote: string;
  criteriaVersion: string;
  criteria: Record<CritGroup, CritRow[]>;
  /** "2026-11-13". */
  day: string;
  ended: boolean;
  /** Every slot in run order. */
  slots: ApiAbSlot[];
}

/**
 * B12. The runs one model and planner did at one station, every batch together, as counts. Example model runs and model runs
 * not run yet are not in it. `intervened` counts runs completed with help and failed runs with a takeover.
 */
export interface ApiStationResults {
  stationId: string;
  station: string;
  /** The station this browser works on. */
  current: boolean;
  model: string;
  planner: string | null;
  plannerVersion: string | null;
  autonomous: number;
  helped: number;
  failed: number;
  aborted: number;
  intervened: number;
  /** How many of the runs are recordings played back by a runner. */
  replays: number;
}

/** A station of the company as the header menu lists it. */
export interface ApiStation {
  id: string;
  name: string;
  robot: string;
  /** What the server can see: a logger has an episode open now, or nothing is running. */
  state: 'idle' | 'recording';
  /** Who drives the episode a logger has open, as that logger last said; null when the station is idle or its logger does not say. */
  driver: EpisodeDriver | null;
  /** B12. What the Run screen driving this station's arm last reported; idle once the reports stop. */
  arm: ArmState;
  /** B12. The one station of the company a person is taking over or driving. At most one station has it. */
  takeoverTarget: boolean;
  runs: number;
  /** The task in use; null when the station has none. */
  task: string | null;
  current: boolean;
}
