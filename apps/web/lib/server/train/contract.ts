// The wire contract of the runner protocol v1, plane A (training jobs), and of the Train routes the page calls.
import { z } from 'zod';
import type { RunOutcome, SegmentKind, TrainJobState } from '../../contract';

/** A claimed job is held this long after the claim and after every event. */
export const LEASE_S = 120;
export const MAX_LOG_LINES = 50;
const MAX_LOG_LINE_CHARS = 2000;
/** A job whose runners stopped reporting this many times is failed, not handed out again. */
export const MAX_CLAIMS = 5;
/** The sentence a runner reports when it stops a job on `cancel: true`. The server writes the same one when no runner holds the job. */
export const CANCELLED = 'The job was cancelled from AfterShock.';
export const GAVE_UP = `The job went back to the queue ${MAX_CLAIMS} times because the runner stopped reporting each time. It was not handed out again. Look at the runner's own log, then queue the job again.`;

export const BACKENDS = ['lerobot', 'openpi'] as const;
export type Backend = (typeof BACKENDS)[number];
export const EVENT_STATES = ['preparing', 'training', 'done', 'failed'] as const;
export type EventState = (typeof EVENT_STATES)[number];
export type WireFamily = 'smolvla' | 'pi05' | 'other';

/**
 * The job's life as events move it. `queued` with a lease is a job a runner took and has not reported on yet.
 * A lapsed lease moves any unfinished state back to `queued`; that is the queue's doing, not an event.
 */
export const TRANSITIONS: Record<TrainJobState, readonly EventState[]> = {
  queued: ['preparing', 'failed'],
  preparing: ['preparing', 'training', 'failed'],
  training: ['training', 'done', 'failed'],
  done: [],
  failed: [],
};
export const FINISHED: readonly TrainJobState[] = ['done', 'failed'];

const uuid = z.uuid();
const count = z.number().int().min(0);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const registerRequest = z.object({
  id: uuid,
  name: z.string().trim().min(1).max(200),
  host: z.string().max(300),
  gpus: z.array(z.object({ name: z.string().max(200), memory_total_gb: z.number().min(0), memory_free_gb: z.number().min(0) })).max(64),
  backends: z.array(z.enum(BACKENDS)).max(BACKENDS.length),
  version: z.string().max(100),
});
export type RegisterRequest = z.infer<typeof registerRequest>;

export const claimRequest = z.object({
  /** One per claim request. The same id again is answered with the same job. */
  id: uuid,
  runner_id: uuid,
});

export const builtDataset = z.object({ episodes: count, frames: count, heldout_episodes: count, heldout_frames: count, excluded_runs: count });
export type BuiltDataset = z.infer<typeof builtDataset>;

/** A refused event makes the runner drop the job, so only what cannot be applied is refused: long log lines are cut, unknown keys are ignored. */
export const eventRequest = z
  .object({
    id: uuid,
    seq: z.number().int().min(1),
    state: z.enum(EVENT_STATES),
    /** The claim the runner holds the job under. A runner that sends it cannot write into a later claim of the same job. */
    claim: uuid.optional(),
    step: count.optional(),
    total_steps: z.number().int().min(1).optional(),
    loss: z.number().optional(),
    eta_s: z.number().min(0).optional(),
    log_lines: z.array(z.string().transform((line) => line.slice(0, MAX_LOG_LINE_CHARS))).max(MAX_LOG_LINES).optional(),
    val_action_error: z.number().min(0).optional(),
    checkpoint: z.object({ uri: z.string().min(1).max(4000), size_bytes: count, sha256: sha256.optional() }).optional(),
    reason: z.string().trim().min(1).max(4000).optional(),
    dataset: builtDataset.optional(),
  })
  .superRefine((event, ctx) => {
    if (event.state === 'done' && !event.checkpoint) ctx.addIssue({ code: 'custom', path: ['checkpoint'], message: 'done needs a checkpoint with uri and size_bytes.' });
    if (event.state === 'failed' && !event.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'failed needs a reason.' });
  });
export type EventRequest = z.infer<typeof eventRequest>;

/** B8, B16 and B5: which frames of the picked runs train, and with what weight. Stored on the job as part of its receipt. */
export const dataOptions = z.object({
  /** Drop the policy-driven frames this many seconds before each takeover. */
  trim_before_takeover_s: z.number().min(0).max(600).default(0),
  /** Human-driven frames weigh this much; every other frame weighs 1. */
  rescue_weight: z.number().positive().max(1000).default(1),
  include_recovery: z.boolean().default(true),
  /** Leave the `intervention` column out of the built dataset. */
  drop_intervention: z.boolean().default(false),
  /** Leave out corrections whose handover jump was above the threshold. */
  exclude_flagged_corrections: z.boolean().default(true),
});
export type DataOptions = z.infer<typeof dataOptions>;

const jobConfig = {
  /** Name of the model to start from. */
  base: z.string().min(1).max(2000),
  method: z.enum(['full', 'lora']),
  /** Leave out to train with the backend the base model's family needs. */
  backend: z.enum(BACKENDS).optional(),
  steps: z.number().int().min(1).max(10_000_000).optional(),
  batch_size: z.number().int().min(1).max(4096).optional(),
  holdout_fraction: z.number().min(0).max(0.9).optional(),
  /** Leave `run_ids` and `pack_ids` out to train on the runs ticked on the Train screen. */
  data: z
    .object({ run_ids: z.array(uuid).max(20_000).optional(), pack_ids: z.array(uuid).max(2000).optional(), options: dataOptions.partial().optional() })
    .optional(),
};
export const trainJobRequest = z.object({
  id: uuid,
  ...jobConfig,
  /** Leave out to take the next free version name. */
  name: z.string().max(2000).optional(),
});
export type TrainJobInput = Omit<z.infer<typeof trainJobRequest>, 'id'>;
export const trainEstimateRequest = z.object(jobConfig);
export const jobActionRequest = z.object({ id: uuid });

/** The job as a runner gets it from a claim. */
export interface WireJob {
  id: string;
  /** The name of the model the job makes. */
  model: string;
  base: { name: string; family: WireFamily; hub_path?: string };
  method: 'full' | 'lora';
  steps: number;
  batch_size: number;
  holdout_fraction: number;
  data: { pack_ids: string[]; demo_dataset_ids: string[]; options: DataOptions };
  export: { url: string };
}

export interface WireCorrection {
  start_frame: number;
  end_frame: number;
  jump_deg: number;
  flagged: boolean;
}

export interface WireEpisode {
  run_id: string;
  task: string;
  outcome: RunOutcome;
  /** What the logger said when the episode ended. */
  episode_outcome: 'success' | 'failure' | 'aborted' | null;
  robot_type: string | null;
  fps: number;
  frames: number;
  drive: { kind: SegmentKind; start: number; end: number }[];
  subtask: { label: string; start: number; end: number; subtask_index: number | null; source: 'auto' | 'human' }[];
  fail?: { frame: number | null; reason: string | null; source: 'auto' | 'human' };
  /** Marked in Review as left out of every training pack. The runner skips it and counts it. */
  excluded: boolean;
  /** A human drove every frame: a teleop demonstration. The validation holdout is taken from these. */
  demo: boolean;
  /** "jump" when a correction of the run was flagged. */
  flags: string[];
  corrections: WireCorrection[];
  /** Frame ranges [start, end) the job's options leave out of training: the flagged corrections, unless the job keeps them. */
  drop: { start: number; end: number }[];
  files: { name: string; size: number; sha256: string; url: string }[];
}

export interface DatasetListing {
  episodes: WireEpisode[];
  options: DataOptions;
  /** Picked runs that have no stored files and so are not listed. */
  without_files: number;
}

export interface Bound {
  /** Null when the number is not known. `reason` then says what is missing. */
  value: number | null;
  reason: string;
}

/** What Train shows before a job starts. Every number names where it comes from; a number nobody measured is null. */
export interface Estimates {
  /** The picked runs that have stored files. Only these can train. */
  episodes: number;
  frames: number;
  /** Picked runs and demo episodes without stored files. */
  without_files: number;
  /**
   * B8. What the data options leave of those runs: the runs not excluded in Review, and the frames that stay after the trim, the
   * recovery choice and the corrections flagged for a jump. Missing on a receipt written before the options were counted.
   */
  after_options?: { episodes: number; frames: number; excluded_runs: number };
  gpu_memory_gb: { min: number | null; max: number | null; reason: string };
  wall_clock_s: Bound;
  seconds_per_step: Bound;
  /** Why the backend cannot run this job, or null. The Train screen disables the choice with this sentence. */
  unsupported: string | null;
}
