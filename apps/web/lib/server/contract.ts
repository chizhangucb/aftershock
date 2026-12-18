// The request schemas of the data API. Server only: the page imports its types and nothing else from here.
import { z } from 'zod';
import { STATION_NAME, STATION_NAME_RULE } from '../domain';
import { ARM_STATES, FAILURE_EVENT_KINDS, RUN_OUTCOMES, SEGMENT_KINDS } from '../contract';

const uuid = z.uuid();
const frame = z.number().int().min(0);
const text = z.string().max(2000);
const index = z.number().int().min(0);

export const reviewEdit = z.discriminatedUnion('type', [
  z.object({ type: z.literal('rename'), name: text }),
  z.object({ type: z.literal('set_outcome'), outcome: z.enum(RUN_OUTCOMES) }),
  z.object({ type: z.literal('move_boundary'), lane: z.enum(['drive', 'subtask']), index: z.number().int().min(1), frame }),
  z.object({ type: z.literal('add_subtask_segment') }),
  z.object({ type: z.literal('delete_subtask_segment'), index }),
  z.object({ type: z.literal('relabel_subtask_segment'), index, label: text.trim().min(1) }),
  z.object({ type: z.literal('move_failure'), frame: z.number().int() }),
  z.object({ type: z.literal('set_failure_reason'), reason: text.trim().min(1) }),
  z.object({ type: z.literal('add_reason'), name: text.trim().min(1) }),
  /** B7. Confirms the outcome and every proposed label of the run as they are. */
  z.object({ type: z.literal('confirm_labels') }),
  /** B7. Replaces the subtask lane. The segments must cover the run from frame 0 to its last frame with no gap. */
  z.object({ type: z.literal('set_subtask_segments'), segments: z.array(z.object({ label: text.trim().min(1), start: frame, end: frame })).min(1).max(64) }),
  /** B3. The 1 to 5 rating, null to clear it. */
  z.object({ type: z.literal('set_quality'), quality: z.number().int().min(1).max(5).nullable() }),
  /** B3. Leaves the run out of training packs, or takes it back in. */
  z.object({ type: z.literal('set_excluded'), excluded: z.boolean() }),
  /** B6. Places a failure event on the timeline. `eventId` is made by the page, so the same edit sent twice places one event. */
  z.object({ type: z.literal('add_failure_event'), eventId: uuid, kind: z.enum(FAILURE_EVENT_KINDS), frame: z.number().int() }),
  z.object({ type: z.literal('move_failure_event'), eventId: uuid, frame: z.number().int() }),
  z.object({ type: z.literal('delete_failure_event'), eventId: uuid }),
  /** B16. Moves the frame where rescue number `rescue` (0 for the run's first) turns from recovery into correction. */
  z.object({ type: z.literal('move_split'), rescue: index, frame }),
]);
export type ReviewEdit = z.infer<typeof reviewEdit>;
export const reviewEditRequest = z.object({ id: uuid, edit: reviewEdit });
export const undoRequest = z.object({ id: uuid });
export const redoRequest = undoRequest;
export const confirmRequest = undoRequest;

const runIds = z.array(uuid).min(1).max(1000).refine((ids) => new Set(ids).size === ids.length, 'a run id is listed twice');
/** The edits one request may apply to many runs. 's' and 'f' are the T1 Success and Fail presses, resolved per run by who drove it. */
export const bulkEdit = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_outcome'), outcome: z.enum([...RUN_OUTCOMES, 's', 'f']) }),
  z.object({ type: z.literal('confirm_labels') }),
  z.object({ type: z.literal('set_quality'), quality: z.number().int().min(1).max(5).nullable() }),
  z.object({ type: z.literal('set_excluded'), excluded: z.boolean() }),
]);
export type BulkEdit = z.infer<typeof bulkEdit>;
export const bulkEditRequest = z.object({ id: uuid, runIds, edit: bulkEdit });
/** The T1-shaped bulk route: one outcome for a list of runs. */
export const bulkOutcomeRequest = z.object({ id: uuid, runIds, outcome: z.enum([...RUN_OUTCOMES, 's', 'f']) });

export const applyRangeRequest = z
  .object({
    id: uuid,
    /** The run whose labels are applied. The targets are the runs of its pack numbered `from` to `to`, both included. */
    sourceRunId: uuid,
    from: index,
    to: index,
    apply: z.discriminatedUnion('type', [
      /** The source's subtask boundaries, scaled to each target's length. The source itself is skipped. */
      z.object({ type: z.literal('boundaries') }),
      /** One relabel, applied to every target that has a segment at `index`. */
      z.object({ type: z.literal('relabel'), index, label: text.trim().min(1) }),
    ]),
  })
  .refine((x) => x.from <= x.to, 'from must not be past to');
export type ApplyRange = z.infer<typeof applyRangeRequest>;

export const trainOptionsRequest = z.object({ id: uuid, includeRecovery: z.boolean() });
export const packQuery = uuid.optional();

/** The Station and Run setup actions of the store that persist, with the store's own names and index addressing. */
export const stationAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task/rename'), task: index, name: text }),
  z.object({ type: z.literal('task/use'), task: index }),
  z.object({ type: z.literal('task/add') }),
  z.object({ type: z.literal('task/setDemo'), task: index, demo: text }),
  z.object({ type: z.literal('subtask/rename'), task: index, sub: index, name: text }),
  z.object({ type: z.literal('subtask/describe'), task: index, sub: index, desc: text }),
  z.object({ type: z.literal('subtask/add'), task: index }),
  z.object({ type: z.literal('subtask/remove'), task: index, sub: index }),
  z.object({ type: z.literal('station/setRobot'), robot: z.enum(['so101', 'koch', 'piper', 'other']) }),
  z.object({ type: z.literal('station/setPolicyHost'), host: z.enum(['local', 'server', 'api']) }),
  z.object({ type: z.literal('crit/edit'), group: z.enum(['cstep', 'cok']), row: index, field: z.union([z.literal(0), z.literal(1)]), text }),
  z.object({ type: z.literal('crit/add'), group: z.enum(['cstep', 'cok']) }),
  z.object({ type: z.literal('planner/saveKey'), llm: index, key: z.string().min(1).max(500) }),
  z.object({ type: z.literal('planner/importRules') }),
  z.object({ type: z.literal('planner/regenerated') }),
]);
export type StationAction = z.infer<typeof stationAction>;
export const stationActionRequest = z.object({ id: uuid, action: stationAction });
export const stationCreateRequest = z.object({ id: uuid, name: z.string().regex(STATION_NAME, STATION_NAME_RULE) });
export const stationSwitchRequest = z.object({ station: uuid });
export const armReportRequest = z.object({ state: z.enum(ARM_STATES) });
export const trainSelectionRequest = z.object({
  id: uuid,
  kind: z.enum(['teleop', 'rec']),
  /** The dataset id for teleop, the pack id for rec. */
  source: uuid,
  /** One episode or run number; leave out to set the whole source. */
  run: index.optional(),
  on: z.boolean(),
});

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const day = z.iso.date();
export const saveRunRequest = z.object({
  id: uuid,
  model: text.min(1),
  /** '' for no planner. */
  planner: text,
  /** The four-value outcome, or the T1 letter, which the server resolves with outcomeFromLook. */
  outcome: z.enum([...RUN_OUTCOMES, 's', 'f']),
  /** 0 for a run ended the moment it began. */
  frames: frame,
  /** [kind or T1 driver letter, start frame, length in frames]. Zero-length stretches are dropped. */
  segs: z.array(z.tuple([z.enum([...SEGMENT_KINDS, 'b', 'e']), frame, frame])),
  clock,
  /** The station's local date. Leave out to use the server's. */
  date: day.optional(),
  /** The pack open in Review, which the run joins when it matches the model and planner. */
  currentPackId: uuid.optional(),
});

export const todayQuery = day.optional();

/** B6. The "same setup" box of a model run. */
export const packSetupRequest = z.object({ id: uuid, sameSetup: z.boolean() });

const side = z.object({ model: text.min(1), planner: text });
/** B14. Starts an A/B session. `id` is the session's own id, so a repeat finds the session it made. */
export const abSessionRequest = z.object({
  id: uuid,
  a: side,
  b: side,
  pairs: z.number().int().min(1).max(200),
  /** Leave out to let the server draw one. Kept with the session either way. */
  seed: z.number().int().min(0).max(4294967295).optional(),
  evaluator: text.trim().min(1).max(200),
  lightingNote: text.trim().max(500).default(''),
  date: day.optional(),
});
export const abAttachRequest = z.object({ id: uuid, pair: index, position: z.union([z.literal(0), z.literal(1)]), runId: uuid });
export const abPhotoRequest = z.object({
  id: uuid,
  pair: index,
  position: z.union([z.literal(0), z.literal(1)]),
  /** A JPEG in base64, with no data: prefix. */
  jpeg: z.string().min(16).max(400000).regex(/^[A-Za-z0-9+/]+=*$/),
});
export const abEndRequest = z.object({ id: uuid });
