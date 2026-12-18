import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, doublePrecision, foreignKey, index, integer, jsonb, pgEnum, pgSequence, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

/** B15. "completed_with_help" is a success that needed a human; "aborted" is a run stopped before any verdict. */
export const runOutcome = pgEnum('run_outcome', ['autonomous_success', 'completed_with_help', 'failed', 'aborted']);
/** B16. A rescue is a recovery (back to a familiar state) followed by a correction (finishing the subtask). */
export const segmentKind = pgEnum('segment_kind', ['policy', 'recovery', 'correction']);
/** auto = the first-pass labels of autoLabel(); human = touched by a Review edit. */
export const labelSource = pgEnum('label_source', ['auto', 'human']);
export const robotType = pgEnum('robot_type', ['so101', 'koch', 'piper', 'other']);
export const policyHost = pgEnum('policy_host', ['local', 'server', 'api']);
export const rulesSource = pgEnum('rules_source', ['agent', 'file', 'none']);
export const criterionGroup = pgEnum('criterion_group', ['cstep', 'cok']);
export const modelFamily = pgEnum('model_family', ['pi0.5', 'SmolVLA', 'Dream-1']);
export const trainMethod = pgEnum('train_method', ['full', 'lora']);
export const trainJobState = pgEnum('train_job_state', ['queued', 'preparing', 'training', 'done', 'failed']);
export const dataKind = pgEnum('data_kind', ['teleop', 'rec']);
export const trainBackend = pgEnum('train_backend', ['lerobot', 'openpi']);
/** B12. What an arm is doing, as the Run screen that drives it last said. */
export const armState = pgEnum('arm_state', ['idle', 'policy_running', 'needs_help', 'human_driving']);

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const company = pgTable('company', {
  id: id(),
  slug: text().notNull().unique('company_slug_unique'),
  name: text().notNull(),
  createdAt: createdAt(),
});

export const station = pgTable('station', {
  id: id(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  robot: robotType().notNull().default('so101'),
  policyHost: policyHost().notNull().default('local'),
  rules: rulesSource().notNull().default('agent'),
  /** B16. Whether a training pack takes the recovery part of each rescue, or only the correction. */
  trainIncludeRecovery: boolean().notNull().default(true),
  /** B12. The arm's state as the Run screen driving it reported it at `armStateAt`. A report that stops coming goes stale and reads as idle. */
  armState: armState().notNull().default('idle'),
  armStateAt: timestamp({ withTimezone: true }),
  /** B12. The one station of the company a person is taking over, or is about to. */
  takeoverTarget: boolean().notNull().default(false),
  /** B12. When Take over was last pressed for this station in the station list. The Run screen that drives the arm reads it and tells its runner; null once a person drives or the arm is idle. */
  takeoverRequestedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [unique('station_company_id_name_unique').on(t.companyId, t.name), uniqueIndex('station_one_takeover_target').on(t.companyId).where(sql`${t.takeoverTarget}`)]);

export const hardware = pgTable('hardware', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  title: text().notNull(),
  model: text().notNull(),
  img: text().notNull(),
  isArm: boolean().notNull(),
  driveDetail: text().notNull(),
  logDetail: text().notNull(),
  /** The name a logger gives this camera's stream, for example "top"; null for an arm. */
  camera: text(),
}, (t) => [unique('hardware_station_id_position_unique').on(t.stationId, t.position), check('hardware_position', sql`${t.position} >= 0`)]);

export const task = pgTable('task', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  name: text().notNull(),
  inUse: boolean().notNull().default(false),
  /** Media path without extension, '' when the task has no demo. */
  demo: text().notNull().default(''),
}, (t) => [
  unique('task_station_id_position_unique').on(t.stationId, t.position),
  uniqueIndex('task_one_in_use').on(t.stationId).where(sql`${t.inUse}`),
  check('task_position', sql`${t.position} >= 0`),
]);

export const subtask = pgTable('subtask', {
  id: id(),
  taskId: uuid().notNull().references(() => task.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  name: text().notNull(),
  description: text().notNull().default(''),
}, (t) => [unique('subtask_task_id_position_unique').on(t.taskId, t.position), check('subtask_position', sql`${t.position} >= 0`), check('subtask_name', sql`${t.name} <> ''`)]);

export const criterion = pgTable('criterion', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  group: criterionGroup().notNull(),
  position: integer().notNull(),
  name: text().notNull(),
  sentence: text().notNull(),
}, (t) => [unique('criterion_station_id_group_position_unique').on(t.stationId, t.group, t.position), check('criterion_position', sql`${t.position} >= 0`)]);

export const plannerLlm = pgTable('planner_llm', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  name: text().notNull(),
  cost: text().notNull(),
  connected: boolean().notNull().default(false),
  /** sha256 of the provider key the user saved. The key itself is never stored. */
  keyHash: text(),
}, (t) => [
  unique('planner_llm_station_id_position_unique').on(t.stationId, t.position),
  unique('planner_llm_station_id_name_unique').on(t.stationId, t.name),
  check('planner_llm_key_means_connected', sql`${t.keyHash} is null or ${t.connected}`),
  check('planner_llm_key_hash', sql`${t.keyHash} is null or ${t.keyHash} ~ '^[0-9a-f]{64}$'`),
]);

export const model = pgTable('model', {
  id: id(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  family: modelFamily(),
  isBase: boolean().notNull().default(false),
  isCurrent: boolean().notNull().default(false),
  /** Order in Train's "Start from" list, null when the model is not offered there. Lower sorts first. */
  trainOrder: integer(),
  /** Order in Run's model list, null when the model is not offered there. Lower sorts first. */
  runOrder: integer(),
  createdAt: createdAt(),
}, (t) => [
  unique('model_company_id_name_unique').on(t.companyId, t.name),
  unique('model_company_id_train_order_unique').on(t.companyId, t.trainOrder),
  unique('model_company_id_run_order_unique').on(t.companyId, t.runOrder),
  uniqueIndex('model_one_current').on(t.companyId).where(sql`${t.isCurrent}`),
  check('model_name', sql`${t.name} <> ''`),
  check('model_train_needs_family', sql`${t.trainOrder} is null or ${t.family} is not null`),
]);

/** A model run: every run one model + planner pair did in one batch (B18 keys it by model, planner and planner version). */
export const pack = pgTable('pack', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  modelId: uuid().notNull().references(() => model.id, { onDelete: 'restrict' }),
  planner: text(),
  plannerVersion: text(),
  /** The day the batch ran, null until the first run. */
  day: date(),
  /** The name the team gave the batch, for example "round 2b"; null when it has none. */
  batch: text(),
  isExample: boolean().notNull().default(false),
  pending: boolean().notNull().default(false),
  /** B6. The team's word that every run of the batch had the same setup (lighting, start position). Null until someone says. */
  sameSetup: boolean(),
  createdAt: createdAt(),
}, (t) => [
  unique('pack_station_id_position_unique').on(t.stationId, t.position),
  unique('pack_batch').on(t.stationId, t.modelId, t.planner, t.plannerVersion, t.day, t.isExample).nullsNotDistinct(),
  index().on(t.modelId),
  check('pack_position', sql`${t.position} >= 0`),
  check('pack_planner', sql`${t.planner} <> ''`),
  check('pack_planner_version_needs_planner', sql`${t.plannerVersion} is null or ${t.planner} is not null`),
  check('pack_pending_has_no_day', sql`not ${t.pending} or ${t.day} is null`),
]);

export const run = pgTable('run', {
  id: id(),
  packId: uuid().notNull().references(() => pack.id, { onDelete: 'cascade' }),
  /** The run number inside its pack, shown as "#0". */
  index: integer().notNull(),
  name: text(),
  outcome: runOutcome().notNull(),
  /** auto = set at ingest from what the logger said and who drove; human = a person pressed it. */
  outcomeSource: labelSource().notNull().default('auto'),
  /** An auto outcome is a proposal until a person confirms it. */
  outcomeConfirmed: boolean().notNull().default(false),
  /** B3. A reviewer's 1 to 5 rating, null until rated. */
  quality: integer(),
  /** Left out of every training pack, whatever trainSelected says. */
  excluded: boolean().notNull().default(false),
  /** Length in frames at 30 fps. */
  frames: integer().notNull(),
  /** Station wall clock, no zone: the source logs "08:36" on "Oct 26". */
  startedAt: timestamp({ withTimezone: false, mode: 'string' }).notNull(),
  taskId: uuid().references(() => task.id, { onDelete: 'set null' }),
  /** Picked as training data on the Train screen. */
  trainSelected: boolean().notNull().default(false),
  createdAt: createdAt(),
}, (t) => [
  unique('run_pack_id_index_unique').on(t.packId, t.index),
  // Target of the segment tables' composite foreign keys, which carry the run length into their check constraints.
  unique('run_id_frames').on(t.id, t.frames),
  check('run_index', sql`${t.index} >= 0`),
  // 0 is a run ended the moment it began, which the Run screen saves like any other.
  check('run_frames', sql`${t.frames} >= 0`),
  check('run_name', sql`${t.name} <> ''`),
  check('run_outcome_human_is_confirmed', sql`${t.outcomeSource} = 'auto' or ${t.outcomeConfirmed}`),
  check('run_quality', sql`${t.quality} between 1 and 5`),
]);

export const driveSegment = pgTable('drive_segment', {
  id: id(),
  runId: uuid().notNull(),
  runFrames: integer().notNull(),
  position: integer().notNull(),
  kind: segmentKind().notNull(),
  startFrame: integer().notNull(),
  endFrame: integer().notNull(),
}, (t) => [
  foreignKey({ columns: [t.runId, t.runFrames], foreignColumns: [run.id, run.frames] }).onDelete('cascade').onUpdate('cascade'),
  unique('drive_segment_run_id_position_unique').on(t.runId, t.position),
  check('drive_segment_position', sql`${t.position} >= 0`),
  check('drive_segment_order', sql`${t.startFrame} >= 0 and ${t.endFrame} > ${t.startFrame}`),
  check('drive_segment_within_run', sql`${t.endFrame} <= ${t.runFrames}`),
]);

export const subtaskSegment = pgTable('subtask_segment', {
  id: id(),
  runId: uuid().notNull(),
  runFrames: integer().notNull(),
  position: integer().notNull(),
  /** The name shown on the lane. It stays when its subtask is removed from the task. '' is a segment nobody has named yet. */
  label: text().notNull(),
  subtaskId: uuid().references(() => subtask.id, { onDelete: 'set null' }),
  startFrame: integer().notNull(),
  endFrame: integer().notNull(),
  source: labelSource().notNull(),
  /** B7. An auto label is a proposal until a person confirms it; a human label is always confirmed. */
  confirmed: boolean().notNull().default(false),
}, (t) => [
  foreignKey({ columns: [t.runId, t.runFrames], foreignColumns: [run.id, run.frames] }).onDelete('cascade').onUpdate('cascade'),
  unique('subtask_segment_run_id_position_unique').on(t.runId, t.position),
  check('subtask_segment_human_is_confirmed', sql`${t.source} = 'auto' or ${t.confirmed}`),
  index().on(t.subtaskId),
  check('subtask_segment_position', sql`${t.position} >= 0`),
  // The first pass gives every subtask a row; in a run too short for all of them some are zero frames long.
  check('subtask_segment_order', sql`${t.startFrame} >= 0 and ${t.endFrame} >= ${t.startFrame}`),
  check('subtask_segment_within_run', sql`${t.endFrame} <= ${t.runFrames}`),
]);

/**
 * B7. What a label detector proposed for a run, kept as proposed so later edits can be compared with it.
 * `detector` is an id of the registry in lib/domain/detectors.ts; `proposal` is that detector's answer: {outcome?, boundaries, failure?}.
 */
export const labelProposal = pgTable('label_proposal', {
  runId: uuid().notNull().references(() => run.id, { onDelete: 'cascade' }),
  detector: text().notNull(),
  proposal: jsonb().notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.runId, t.detector] }), check('label_proposal_detector', sql`${t.detector} <> ''`)]);

/** B15. Every change of a run's outcome made by hand, with who and when. */
export const outcomeOverride = pgTable('outcome_override', {
  id: id(),
  runId: uuid().notNull().references(() => run.id, { onDelete: 'cascade' }),
  fromOutcome: runOutcome().notNull(),
  toOutcome: runOutcome().notNull(),
  at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** 'gate-user' until accounts exist. */
  by: text().notNull().default('gate-user'),
}, (t) => [index().on(t.runId, t.at), check('outcome_override_changes', sql`${t.fromOutcome} <> ${t.toOutcome}`), check('outcome_override_by', sql`${t.by} <> ''`)]);

/** Failure reasons a company picks from in Review. */
export const failureReason = pgTable('failure_reason', {
  id: id(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  name: text().notNull(),
}, (t) => [unique('failure_reason_company_id_position_unique').on(t.companyId, t.position), unique('failure_reason_company_id_name_unique').on(t.companyId, t.name), check('failure_reason_name', sql`${t.name} <> ''`)]);

/**
 * What Review holds about a run's failure: the marker and the reason. It outlives a flip back to success, as in the prototype.
 * A run failed with no takeover has no marker until Fail is pressed in Review, and may take a reason before that.
 */
export const failure = pgTable('failure', {
  runId: uuid().primaryKey(),
  runFrames: integer().notNull(),
  /** Null while the failure has a reason and no marker. */
  frame: integer(),
  reasonId: uuid().references(() => failureReason.id, { onDelete: 'set null' }),
  source: labelSource().notNull(),
  confirmed: boolean().notNull().default(false),
}, (t) => [
  foreignKey({ columns: [t.runId, t.runFrames], foreignColumns: [run.id, run.frames] }).onDelete('cascade').onUpdate('cascade'),
  check('failure_human_is_confirmed', sql`${t.source} = 'auto' or ${t.confirmed}`),
  check('failure_within_run', sql`${t.frame} >= 0 and ${t.frame} < greatest(${t.runFrames}, 1)`),
]);

/** B6. What went wrong at one moment of a run. A run can hold any number of these, whatever its outcome. */
export const failureEventKind = pgEnum('failure_event_kind', ['drop', 'wrong_grasp', 'collision']);

/**
 * B6. Failure events on the timeline of a run: placed by a person in Review, or marked by the control loop and sent in the episode's manifest. They are apart from `failure`, which is the one
 * marker and reason of a failed run: code from before this table never reads or writes them.
 */
export const failureEvent = pgTable('failure_event', {
  /** Made by the page that placed the event, so a retried edit finds its own row. */
  id: uuid().primaryKey(),
  runId: uuid().notNull(),
  runFrames: integer().notNull(),
  frame: integer().notNull(),
  kind: failureEventKind().notNull(),
}, (t) => [
  foreignKey({ columns: [t.runId, t.runFrames], foreignColumns: [run.id, run.frames] }).onDelete('cascade').onUpdate('cascade'),
  index().on(t.runId, t.frame),
  check('failure_event_within_run', sql`${t.frame} >= 0 and ${t.frame} < greatest(${t.runFrames}, 1)`),
]);

/** A pack of teleop demos. */
export const dataset = pgTable('dataset', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  name: text().notNull(),
  day: date().notNull(),
  /** Episodes carry subtask labels, so training can use subtask prompts. */
  labeled: boolean().notNull().default(false),
  isExample: boolean().notNull().default(false),
}, (t) => [unique('dataset_station_id_position_unique').on(t.stationId, t.position), check('dataset_position', sql`${t.position} >= 0`)]);

export const datasetEpisode = pgTable('dataset_episode', {
  id: id(),
  datasetId: uuid().notNull().references(() => dataset.id, { onDelete: 'cascade' }),
  index: integer().notNull(),
  frames: integer().notNull(),
  trainSelected: boolean().notNull().default(false),
}, (t) => [unique('dataset_episode_dataset_id_index_unique').on(t.datasetId, t.index), check('dataset_episode_index', sql`${t.index} >= 0`), check('dataset_episode_frames', sql`${t.frames} > 0`)]);

/** A machine running `aftershock-runner train`. It registers on every start and takes jobs from the queue. */
export const runner = pgTable('runner', {
  /** Made once by the runner and kept on its machine, so registering again is the same runner. */
  id: uuid().primaryKey(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  host: text().notNull(),
  /** [{name, memory_total_gb, memory_free_gb}] as the runner measured them when it registered. */
  gpus: jsonb().notNull(),
  /** The backends usable on that machine: "lerobot", "openpi". */
  backends: jsonb().notNull(),
  version: text().notNull(),
  createdAt: createdAt(),
  /** The last register, claim or event from this runner. */
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [index().on(t.companyId), check('runner_name', sql`${t.name} <> ''`)]);

/**
 * One training job and the receipt of what it trained on. The job's output model exists from the start; a failed job never reaches Run.
 *
 * A job is held by a runner while `claimId` is set and `leaseExpiresAt` is ahead; every event renews the lease.
 * Nothing sweeps lapsed leases: the queue puts a lapsed job back to queued when it is next claimed from or read.
 */
export const trainJob = pgTable('train_job', {
  id: id(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  modelId: uuid().notNull().unique('train_job_model_id_unique').references(() => model.id, { onDelete: 'cascade' }),
  /** B4 lineage: the model this one started from. */
  baseModelId: uuid().notNull().references(() => model.id, { onDelete: 'restrict' }),
  method: trainMethod().notNull(),
  state: trainJobState().notNull().default('queued'),
  steps: integer().notNull().default(10000),
  recipe: text().notNull(),
  /** The source mix in words, e.g. "20 teleop demos". */
  data: text().notNull(),
  prompts: text().notNull(),
  /** Null on a seeded receipt, which never went through the queue. */
  backend: trainBackend(),
  batchSize: integer(),
  /** The share of demo episodes the runner keeps out of training and validates on. */
  holdoutFraction: doublePrecision().notNull().default(0.1),
  /** B8 and B16: {trim_before_takeover_s, rescue_weight, include_recovery, drop_intervention, exclude_flagged_corrections}. Part of the receipt. */
  options: jsonb().notNull().default({}),
  /** What Train showed before the job started: GPU memory, wall clock and where each number comes from. Null on a seeded receipt. */
  estimates: jsonb(),
  /** The runner that holds the job, or held it last. */
  runnerId: uuid().references(() => runner.id, { onDelete: 'set null' }),
  /** The claim that holds the job now. Events count from 1 inside one claim. */
  claimId: uuid(),
  leaseExpiresAt: timestamp({ withTimezone: true }),
  /** The seq of the last event of the current claim. */
  lastSeq: integer().notNull().default(0),
  /** How often a runner took the job. Above 1, the job went back to the queue at least once. */
  claims: integer().notNull().default(0),
  step: integer(),
  loss: doublePrecision(),
  etaS: integer(),
  /** {episodes, frames, heldout_episodes, heldout_frames, excluded_runs} as the runner built the training data. */
  datasetBuilt: jsonb(),
  /** The last 50 log lines the runner sent. */
  logTail: jsonb().notNull().default([]),
  /** Measured between the first and the last step the runner reported. The next job's wall-clock estimate reads it. */
  secondsPerStep: doublePrecision(),
  /** A path on the runner's machine, or a Hub reference. The server never holds the weights. */
  checkpointUri: text(),
  checkpointSizeBytes: bigint({ mode: 'number' }),
  checkpointSha256: text(),
  /** Mean absolute one-step action error on the held-out demos, in the dataset's action units. */
  valActionError: doublePrecision(),
  /** One plain sentence, set exactly when the job failed. */
  failureReason: text(),
  cancelRequestedAt: timestamp({ withTimezone: true }),
  /** Why no runner can take the job as it stands, in one sentence. A job with a reason here waits in the queue and is never handed out. */
  blockedReason: text(),
  startedAt: timestamp({ withTimezone: true }),
  finishedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  index().on(t.companyId, t.state, t.createdAt),
  check('train_job_steps', sql`${t.steps} > 0`),
  check('train_job_not_its_own_base', sql`${t.modelId} <> ${t.baseModelId}`),
  check('train_job_batch_size', sql`${t.batchSize} > 0`),
  check('train_job_holdout_fraction', sql`${t.holdoutFraction} >= 0 and ${t.holdoutFraction} < 1`),
  check('train_job_lease', sql`(${t.claimId} is null) = (${t.leaseExpiresAt} is null) and (${t.claimId} is null or ${t.runnerId} is not null)`),
  check('train_job_finished_holds_no_lease', sql`${t.state} not in ('done', 'failed') or ${t.claimId} is null`),
  check('train_job_failed_has_reason', sql`(${t.state} = 'failed') = (${t.failureReason} is not null)`),
  check('train_job_checkpoint_sha256', sql`${t.checkpointSha256} ~ '^[0-9a-f]{64}$'`),
  check('train_job_checkpoint', sql`${t.checkpointUri} is null or (${t.state} = 'done' and ${t.checkpointSizeBytes} >= 0)`),
]);

/** One claim request of a runner and what it was answered, so a claim whose answer was lost gets the same job again. */
export const trainJobClaim = pgTable('train_job_claim', {
  /** Made by the runner, one per claim request. */
  id: uuid().primaryKey(),
  runnerId: uuid().notNull().references(() => runner.id, { onDelete: 'cascade' }),
  /** Null when no job was waiting. */
  jobId: uuid().references(() => trainJob.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, (t) => [index().on(t.jobId)]);

/** Every event a runner sent about a job, as it was applied. The loss curve and the job's history are read from here. */
export const trainJobEvent = pgTable('train_job_event', {
  /** Made by the runner. A replayed event finds its row here and changes nothing. */
  id: uuid().primaryKey(),
  jobId: uuid().notNull().references(() => trainJob.id, { onDelete: 'cascade' }),
  claimId: uuid().notNull(),
  seq: integer().notNull(),
  state: trainJobState().notNull(),
  body: jsonb().notNull(),
  /** What the event was answered, replayed to a retry. */
  cancel: boolean().notNull(),
  receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('train_job_event_job_id_claim_id_seq_unique').on(t.jobId, t.claimId, t.seq),
  index().on(t.jobId, t.receivedAt),
  check('train_job_event_seq', sql`${t.seq} >= 1`),
  check('train_job_event_state', sql`${t.state} <> 'queued'`),
]);

export const trainJobSource = pgTable('train_job_source', {
  id: id(),
  jobId: uuid().notNull().references(() => trainJob.id, { onDelete: 'cascade' }),
  kind: dataKind().notNull(),
  episodeId: uuid().references(() => datasetEpisode.id, { onDelete: 'restrict' }),
  runId: uuid().references(() => run.id, { onDelete: 'restrict' }),
}, (t) => [
  unique('train_job_source_job_id_episode_id_unique').on(t.jobId, t.episodeId),
  unique('train_job_source_job_id_run_id_unique').on(t.jobId, t.runId),
  check('train_job_source_one_target', sql`(${t.kind} = 'teleop' and ${t.episodeId} is not null and ${t.runId} is null) or (${t.kind} = 'rec' and ${t.runId} is not null and ${t.episodeId} is null)`),
]);

export const apiKey = pgTable('api_key', {
  id: id(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  /** sha256 of the key in hex. The key itself is returned once and never stored. */
  keyHash: text().notNull().unique('api_key_key_hash_unique'),
  /** Last 4 characters, for the "aftr_••••••••3f9c" display. */
  suffix: text().notNull(),
  createdAt: createdAt(),
  revokedAt: timestamp({ withTimezone: true }),
}, (t) => [
  uniqueIndex('api_key_one_active').on(t.companyId).where(sql`${t.revokedAt} is null`),
  check('api_key_hash', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
  check('api_key_suffix', sql`length(${t.suffix}) = 4`),
]);

/**
 * Review edits of a run, newest last. `inverse` is the run's labels before the edit; undo writes them back and keeps the labels
 * it replaced in `forward`, which redo writes back. A new edit discards the undone ones: they can no longer be redone.
 */
export const editLog = pgTable('edit_log', {
  id: id(),
  runId: uuid().notNull().references(() => run.id, { onDelete: 'cascade' }),
  /** Client-supplied; a replayed edit finds its row here and changes nothing. */
  editId: uuid().notNull().unique('edit_log_edit_id_unique'),
  seq: integer().notNull().generatedAlwaysAsIdentity(),
  edit: jsonb().notNull(),
  inverse: jsonb().notNull(),
  createdAt: createdAt(),
  undoneAt: timestamp({ withTimezone: true }),
  /** Client-supplied id of the undo request that reverted this edit. */
  undoId: uuid().unique('edit_log_undo_id_unique'),
  forward: jsonb(),
  discardedAt: timestamp({ withTimezone: true }),
}, (t) => [
  index().on(t.runId, t.seq),
  check('edit_log_undo', sql`(${t.undoneAt} is null) = (${t.undoId} is null)`),
  check('edit_log_discarded_was_undone', sql`${t.discardedAt} is null or ${t.undoneAt} is not null`),
]);

/** Ids of client mutations already applied outside Review, so a retried request changes nothing. */
export const clientMutation = pgTable('client_mutation', {
  id: uuid().notNull(),
  companyId: uuid().notNull().references(() => company.id, { onDelete: 'cascade' }),
  kind: text().notNull(),
  /** What the first request answered, replayed to a retry. Never holds a key. */
  result: jsonb(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.companyId, t.id] })]);

export const episodeSource = pgEnum('episode_source', ['logger', 'import']);
export const episodeStatus = pgEnum('episode_status', ['open', 'complete']);
/** Who chooses the action the robot is sent. */
export const episodeDriver = pgEnum('episode_driver', ['policy', 'human']);
/** What the client said when the episode ended. The run keeps the four-value outcome made from it and from who drove. */
export const episodeOutcome = pgEnum('episode_outcome', ['success', 'failure', 'aborted']);
/** The order episodes completed in, one number per completed episode. A page in Watch mode asks for the runs after the last one it saw. */
export const episodeArrival = pgSequence('episode_arrival_seq');

/** One episode sent through the ingest protocol (/api/v1/episodes). It is open while its files upload and becomes a run when it ends. */
export const episode = pgTable('episode', {
  /** Made by the client, so a retried request finds its own row. */
  id: uuid().primaryKey(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  task: text().notNull(),
  fps: doublePrecision().notNull(),
  robotType: text(),
  /** [{name, width, height}] as declared when the episode started. */
  cameras: jsonb().notNull(),
  /** {<feature name>: {dtype, shape}} as declared when the episode started. */
  features: jsonb().notNull(),
  source: episodeSource().notNull(),
  sourceRef: text(),
  model: text(),
  planner: text(),
  startedAt: timestamp({ withTimezone: true }).notNull(),
  /** The date and time as the client wrote them, without the zone: the station's wall clock, which the run and its pack are filed under. */
  startedWall: timestamp({ withTimezone: false, mode: 'string' }).notNull(),
  /** sha256 of the start request. A replay with the same id must carry the same request. */
  requestHash: text().notNull(),
  status: episodeStatus().notNull().default('open'),
  /** The client's manifest from the end request; null on the seeded episode, which has no files. */
  manifest: jsonb(),
  outcome: episodeOutcome(),
  /** {ok, fields, reasons}: what the Station "Check" line shows. A refused end request leaves its check here too, and the episode stays open. */
  check: jsonb(),
  /** When the last end request was checked, accepted or refused. */
  checkedAt: timestamp({ withTimezone: true }),
  runId: uuid().unique('episode_run_id_unique').references(() => run.id, { onDelete: 'set null' }),
  endedAt: timestamp({ withTimezone: true }),
  arrival: bigint({ mode: 'number' }).unique('episode_arrival_unique'),
  /** Who drives now, as the logger last said while it records; null from a logger that does not say. Only read while the episode is open. */
  driver: episodeDriver(),
  /** When the logger last said who drives. It repeats the report while it records, so an old time means it stopped. */
  driverAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  index().on(t.stationId, t.checkedAt),
  // An import is one episode per station and source_ref, so importing a dataset episode twice cannot make two runs.
  uniqueIndex('episode_import_ref').on(t.stationId, t.sourceRef).where(sql`${t.source} = 'import'`),
  check('episode_task', sql`${t.task} <> ''`),
  check('episode_fps', sql`${t.fps} > 0`),
  check('episode_request_hash', sql`${t.requestHash} ~ '^[0-9a-f]{64}$'`),
  check('episode_checked', sql`(${t.check} is null) = (${t.checkedAt} is null)`),
  check('episode_driver_said', sql`(${t.driver} is null) = (${t.driverAt} is null)`),
  check('episode_complete', sql`(${t.status} = 'complete') = (${t.endedAt} is not null and ${t.arrival} is not null) and (${t.status} <> 'complete' or (${t.check} is not null and ${t.outcome} is not null))`),
]);

/** A file of an episode: asked for when its upload URL is signed, stored once the bytes are in the blob store with this size and hash. */
export const episodeFile = pgTable('episode_file', {
  id: id(),
  episodeId: uuid().notNull().references(() => episode.id, { onDelete: 'cascade' }),
  /** "frames.parquet" or "videos/<camera>.mp4". */
  name: text().notNull(),
  size: bigint({ mode: 'number' }).notNull(),
  sha256: text().notNull(),
  contentType: text().notNull(),
  storageKey: text().notNull().unique('episode_file_storage_key_unique'),
  storedAt: timestamp({ withTimezone: true }),
}, (t) => [
  unique('episode_file_episode_id_name_unique').on(t.episodeId, t.name),
  check('episode_file_size', sql`${t.size} > 0`),
  check('episode_file_sha256', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
]);

/**
 * B5. One takeover of a run as the runner measured it: `jumpDeg` is the largest joint difference between the human's first command
 * and the follower's state at that moment, `flagged` whether it was above the threshold in use. A flagged correction is left out of training by default.
 */
export const runCorrection = pgTable('run_correction', {
  id: id(),
  runId: uuid().notNull(),
  runFrames: integer().notNull(),
  position: integer().notNull(),
  startFrame: integer().notNull(),
  endFrame: integer().notNull(),
  jumpDeg: doublePrecision().notNull(),
  flagged: boolean().notNull(),
}, (t) => [
  foreignKey({ columns: [t.runId, t.runFrames], foreignColumns: [run.id, run.frames] }).onDelete('cascade').onUpdate('cascade'),
  unique('run_correction_run_id_position_unique').on(t.runId, t.position),
  check('run_correction_position', sql`${t.position} >= 0`),
  check('run_correction_order', sql`${t.startFrame} >= 0 and ${t.endFrame} > ${t.startFrame}`),
  check('run_correction_within_run', sql`${t.endFrame} <= ${t.runFrames}`),
  check('run_correction_jump', sql`${t.jumpDeg} >= 0`),
]);

export const abArm = pgEnum('ab_arm', ['A', 'B']);

/**
 * B14. One A/B session: two model + planner pairs run back to back, pair by pair, in an order drawn from `seed`.
 * What SPEC B14 asks to keep with a session is here: who evaluated, the day, the lighting note, the criteria as they read then, and the order.
 */
export const abSession = pgTable('ab_session', {
  id: id(),
  stationId: uuid().notNull().references(() => station.id, { onDelete: 'cascade' }),
  modelAId: uuid().notNull().references(() => model.id, { onDelete: 'restrict' }),
  plannerA: text(),
  modelBId: uuid().notNull().references(() => model.id, { onDelete: 'restrict' }),
  plannerB: text(),
  pairs: integer().notNull(),
  /** The 32-bit seed of @aftershock/stats abSchedule; the same seed and pair count give the same order. */
  seed: bigint({ mode: 'number' }).notNull(),
  evaluator: text().notNull(),
  lightingNote: text().notNull().default(''),
  /** The first 8 hex digits of the sha256 of `criteria`. */
  criteriaVersion: text().notNull(),
  /** {cstep: [[name, sentence]], cok: [[name, sentence]]} as the station held them when the session started. */
  criteria: jsonb().notNull(),
  /** The station's local day the session started on. */
  day: date().notNull(),
  endedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  index().on(t.stationId, t.createdAt),
  check('ab_session_pairs', sql`${t.pairs} between 1 and 200`),
  check('ab_session_seed', sql`${t.seed} between 0 and 4294967295`),
  check('ab_session_evaluator', sql`${t.evaluator} <> ''`),
  check('ab_session_planners', sql`${t.plannerA} <> '' and ${t.plannerB} <> ''`),
  check('ab_session_two_arms', sql`${t.modelAId} <> ${t.modelBId} or ${t.plannerA} is distinct from ${t.plannerB}`),
]);

/** One run slot of an A/B session, made with the session, so the stored rows are the run order. `position` 0 runs first on the pair's reset. */
export const abRun = pgTable('ab_run', {
  sessionId: uuid().notNull().references(() => abSession.id, { onDelete: 'cascade' }),
  pair: integer().notNull(),
  position: integer().notNull(),
  arm: abArm().notNull(),
  /** Null until the run is saved and attached. */
  runId: uuid().unique('ab_run_run_id_unique').references(() => run.id, { onDelete: 'set null' }),
  /** B14. The scene as the run started: a JPEG in base64, small enough for a row. Null when none was taken. */
  photoJpeg: text(),
}, (t) => [
  primaryKey({ columns: [t.sessionId, t.pair, t.position] }),
  unique('ab_run_one_arm_per_pair').on(t.sessionId, t.pair, t.arm),
  check('ab_run_pair', sql`${t.pair} >= 0`),
  check('ab_run_position', sql`${t.position} in (0, 1)`),
  check('ab_run_photo_size', sql`length(${t.photoJpeg}) <= 400000`),
]);
