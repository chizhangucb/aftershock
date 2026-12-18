import type { RunOutcome, RunReview } from '../contract';

export const FPS = 30;

/** Who drives a stretch of a run: b = policy, e = human rescue. */
export type Driver = 'b' | 'e';
export type Outcome = 's' | 'f';

/** Drive segment as logged: [driver, start frame, length in frames]. */
export type Seg = [Driver, number, number];
/** Labeled span: [name, start frame, end frame]. */
export type Span<N extends string = string> = [N, number, number];

export interface SeedRun {
  e: number;
  o: Outcome;
  n: number;
  t: string;
  s: Seg[];
}

/** First-pass labels are auto-labeled by autoLabel(); Review edits them in place afterwards. */
export interface RunLabels {
  drive: Span<Driver>[];
  task: Span[];
  fail?: number;
  ftype?: string;
}

export interface Run extends SeedRun {
  /** Row id in the database; missing on a run just saved here until the server has answered. */
  id?: string;
  /** Picked as training data on the Train screen. */
  tr: boolean;
  name?: string;
  labels?: RunLabels;
  /** The four-value outcome (B15); missing on a run saved here until the server has answered. */
  outcome?: RunOutcome;
  /** What Review pro knows about the run: proposed or confirmed, quality, exclusion, the recovery and correction split. */
  review?: RunReview;
  /** Cameras whose video is stored for this run, in the order the logger declared them; missing on a run without files. */
  cams?: string[];
}

export type DataKind = 'teleop' | 'rec';

/** One training-data source: `pack` indexes demos for teleop and packs for rec. */
export interface DataSel {
  k: DataKind;
  pack: number;
  runs: number[];
}

export interface Pack {
  /** Row id in the database; missing on a pack just made here until the server has answered. */
  id?: string;
  model: string;
  planner?: string;
  /** As shown: "Oct 26", "Today" or "Not run yet". */
  day: string;
  /** The day the batch ran, "2026-10-26"; missing until the first run. */
  date?: string;
  /** The name the team gave the batch; missing when it has none. */
  batch?: string;
  runs: Run[];
  ex?: boolean;
  pending?: boolean;
  /** B6. The team said every run of the batch had the same setup (true) or did not (false); missing until someone says. */
  sameSetup?: boolean;
  /** B18. The version of the planner the batch ran with; missing when it has none. */
  plannerVersion?: string;
  base: string;
  recipe: string;
  method: string;
  data: string;
  prompts: string;
  sel?: DataSel[];
}

export interface DemoEpisode {
  e: number;
  n: number;
  tr: boolean;
}

export interface DemoPack {
  /** Row id in the database. */
  id?: string;
  model: string;
  day: string;
  lab?: boolean;
  ex?: boolean;
  runs: DemoEpisode[];
}

export interface Subtask {
  name: string;
  desc: string;
}

export interface Task {
  name: string;
  inUse: boolean;
  /** Media path without extension, '' when the task has no demo. */
  demo: string;
  subtasks: Subtask[];
}

export interface Model {
  name: string;
  fam: ModelFamily;
  cur?: boolean;
  base?: boolean;
}

export type ModelFamily = 'pi0.5' | 'SmolVLA' | 'Dream-1';
export type TrainMethod = 'full' | 'lora';
export type RobotId = 'so101' | 'koch' | 'piper' | 'other';
export type PolicyHost = 'local' | 'server' | 'api';
export type CritGroup = 'cstep' | 'cok';
export type CritRow = [name: string, sentence: string];
export type RulesSource = 'agent' | 'file' | '';

export interface PlannerSetup {
  llm: { name: string; connected: boolean; cost: string }[];
  keyFor: number | null;
  rules: RulesSource;
  gen: boolean;
}
