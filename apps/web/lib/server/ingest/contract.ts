// The wire contract of the ingest protocol v1 (/api/v1). The page imports types from here and values from lib/ingest.
import { z } from 'zod';
import { type EpisodeCheck } from '../../ingest';
import { EPISODE_DRIVERS, FAILURE_EVENT_KINDS, type ApiPack, type ApiRun, type EpisodeDriver, type FailureEventKind, type RunOutcome, type SegmentKind } from '../../contract';
import { MAX_FAILURE_EVENTS } from '../../domain';


export const EPISODE_OUTCOMES = ['success', 'failure', 'aborted'] as const;
export type EpisodeOutcome = (typeof EPISODE_OUTCOMES)[number];
export type { EpisodeDriver };
/** A logger repeats its driver report every 5 s while it records. After this long without one the station list stops naming a driver. */
export const DRIVER_STALE_S = 15;

const uuid = z.uuid();
const name = z.string().min(1).max(200);
const count = z.number().int().min(0);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** One file may be at most this large. Vercel Blob takes single PUTs far beyond it; the limit only keeps a wrong number out. */
export const MAX_FILE_BYTES = 20 * 1024 ** 3;

const camera = z.object({ name, width: z.number().int().min(1), height: z.number().int().min(1) });
export type Camera = z.infer<typeof camera>;

export const startEpisodeRequest = z.object({
  id: uuid,
  station: name,
  /** Absent or empty means the station's task in use. */
  task: z.string().max(2000).nullish(),
  fps: z.number().positive().max(1000),
  robot_type: z.string().max(200).nullish(),
  cameras: z.array(camera).max(16),
  /** `names` is what the dataset calls each element of a vector feature, as LeRobot's info.json lists them; Review names the joint charts with it. */
  features: z.record(z.string().max(200), z.object({ dtype: z.string().max(50), shape: z.array(z.number().int().min(0)).max(8), names: z.array(z.string().max(100)).max(64).nullish() })),
  started_at: z.iso.datetime({ offset: true }),
  source: z.enum(['logger', 'import']),
  source_ref: z.string().max(500).nullish(),
  model: z.string().min(1).max(200).nullish(),
  planner: z.string().min(1).max(200).nullish(),
});
export type StartEpisode = z.infer<typeof startEpisodeRequest>;

/** Who drives an open episode now. The logger sends it when its first frame is logged, when the driver changes, and every few seconds in between. */
export const driverReport = z.object({ driver: z.enum(EPISODE_DRIVERS) });

export const uploadsRequest = z.object({
  files: z
    .array(z.object({ name: z.string().max(300), size: z.number().int().min(1).max(MAX_FILE_BYTES), sha256, content_type: z.string().min(1).max(200) }))
    .min(1)
    .max(32),
});
export type UploadsRequest = z.infer<typeof uploadsRequest>;

/** A takeover: frames [start_frame, end_frame), the largest joint jump at the handover in degrees, and whether it was above the threshold in use. */
const correction = z.object({ start_frame: count, end_frame: count, jump_deg: z.number().min(0), flagged: z.boolean() });
export type Correction = z.infer<typeof correction>;
/** B6. A failure event the control loop marked on one frame of the episode. */
const failureEvent = z.object({ kind: z.enum(FAILURE_EVENT_KINDS), frame: count });

/**
 * The client's own account of the episode. The server never opens the parquet or the videos, so this is what it checks.
 * What the contract says is refused with reasons (a missing outcome, no camera, drivers with a gap) is left loose here and judged in check.ts.
 */
export const manifest = z.object({
  frames: count,
  fps_measured: z.object({ mean: z.number(), min: z.number(), max: z.number() }),
  duration_s: z.number().min(0),
  features_present: z.array(z.string().max(200)).max(500),
  cameras: z.array(z.object({ name, frames: count, width: z.number().int().min(1), height: z.number().int().min(1), codec: z.string().max(50) })).max(16),
  /** Run-length of the per-frame driver: [driver, start frame, length]. */
  drivers: z.array(z.tuple([z.enum(EPISODE_DRIVERS), count, count])).max(100_000),
  /**
   * Optional. Run-length of the per-frame `subtask_index` the control loop logged: [index, start frame, length], index null
   * where the loop named no subtask. Left out by a loop that never names one; the run is then cut by the rules detector.
   */
  subtasks: z.array(z.tuple([count.nullable(), count, count])).max(100_000).optional(),
  /**
   * Optional. The names the indices of `subtasks` count through, when the loop's subtask list is its own (a replayed
   * dataset's, a planner's). Without it an index is the place of a subtask in the station's task.
   */
  subtask_names: z.array(z.string().trim().min(1).max(200)).max(10_000).optional(),
  has_policy_action: z.boolean(),
  task: z.string().max(2000),
  files: z.array(z.object({ name: z.string().max(300), size: z.number().int().min(0), sha256 })).max(32),
  /**
   * Optional. Two numbers about the episode's motion that the client computes from the frames it wrote, which Review uses to
   * flag low-movement and jerky episodes: `movement_sum` is the sum over frames and joints of |state[t] - state[t-1]| in the
   * dataset's joint units, `jerk_rms` the root mean square of the third difference of the joint state per frame.
   * An episode without them is flagged on its length alone.
   */
  quality_stats: z.object({ movement_sum: z.number().min(0).optional(), jerk_rms: z.number().min(0).optional() }).optional(),
  /** B5. One entry per takeover a takeover-aware control loop measured. Left out by a logger that does not measure the jump. */
  corrections: z.array(correction).max(10_000).optional(),
  /** B6. The failure events the control loop marked. Left out by a loop that marked none. They land on the run's timeline as the ones placed in Review do. */
  failure_events: z.array(failureEvent).max(MAX_FAILURE_EVENTS).optional(),
});
export type Manifest = z.infer<typeof manifest>;

export const endEpisodeRequest = z.object({
  /** Left loose: a missing or unknown outcome is refused with a sentence, not as a schema error. */
  outcome: z.string().max(50).nullish(),
  manifest,
});
export type EndEpisode = z.infer<typeof endEpisodeRequest>;


/** The last episode a station's logger tried to end, accepted or refused. `ended_at` is null for a refused one, which stays open. */
export interface LastEpisode {
  id: string;
  status: 'open' | 'complete';
  ended_at: string | null;
  checked_at: string;
  check: EpisodeCheck;
}

export interface UploadGrant {
  name: string;
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expires_at: string;
}
export type UploadAnswer = UploadGrant | { name: string; stored: true };

export interface EndAnswer {
  status: 'complete';
  run: { id: string; pack_id: string; index: number };
  check: EpisodeCheck;
}

export interface V1Pack {
  id: string;
  model: string;
  planner: string | null;
  /** "2026-10-26", null for a model that has not run yet. */
  day: string | null;
  batch: string | null;
  example: boolean;
  runs: { id: string; index: number; outcome: RunOutcome }[];
}

export interface V1Station {
  name: string;
  /** The task in use, which an episode started without a task gets; null when the station has none. */
  task: string | null;
  /** Camera names a logger episode may use. */
  cameras: string[];
}

export interface V1Run {
  id: string;
  pack_id: string;
  index: number;
  name: string | null;
  /** The episode this run was ingested as; null for a run recorded in the browser or seeded. */
  episode_id: string | null;
  task: string | null;
  robot_type: string | null;
  /** Frames per second of the episode; 30 for a run without one. Segment frames count at this rate. */
  fps: number;
  frames: number;
  started_at: string;
  outcome: RunOutcome;
  /** What the logger said when the episode ended; null for a run without an episode. */
  episode_outcome: EpisodeOutcome | null;
  drive: { kind: SegmentKind; start: number; end: number }[];
  /** `subtask_index` is the place of the label among the task's subtasks, null for a label the task does not have. */
  subtask: { label: string; start: number; end: number; subtask_index: number | null; source: 'auto' | 'human' }[];
  /** `frame` is null for a failure nobody has marked on the timeline. */
  fail?: { frame: number | null; reason: string | null; source: 'auto' | 'human' };
  /** B5. The takeovers the runner measured, in frame order; empty for a run nobody measured. */
  corrections: Correction[];
  /** B6. The failure events on the run's timeline as Review left them, in frame order: the ones a logger sent and the ones placed by hand. */
  events: { kind: FailureEventKind; frame: number }[];
}

export interface V1File {
  name: string;
  size: number;
  sha256: string;
  url: string;
}

/** The four-value outcome of an ingested episode: a success with any human frame is a success with help. */
export const fourValue = (outcome: EpisodeOutcome, humanFrames: boolean): RunOutcome =>
  outcome === 'success' ? (humanFrames ? 'completed_with_help' : 'autonomous_success') : outcome === 'failure' ? 'failed' : 'aborted';


/** A run that arrived from the logger, as a page in Watch mode gets it. */
export interface Arrival {
  /** The pack the run landed in, without its runs. */
  pack: Omit<ApiPack, 'runs'>;
  run: ApiRun;
}
export interface WatchAnswer {
  /** The arrival number to ask after next time. */
  cursor: number;
  last: LastEpisode | null;
  arrivals: Arrival[];
}
/** What a page knows about the logger when it loads. */
export type WatchStart = Pick<WatchAnswer, 'cursor' | 'last'>;

export { FRAMES_FILE, VIDEO_FILE, cameraKey, videoFile, type EpisodeCheck } from '../../ingest';
