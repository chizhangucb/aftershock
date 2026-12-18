import { driverOfKind, type FailureEvent, type LabelSource, type RunOutcome, type SegmentKind } from '../contract';
import type { ReviewEdit } from './contract';
import { MAX_FAILURE_EVENTS, failFrame, firstPassFailure, midFrame, sortEvents, type Span } from '../domain';

export type { LabelSource };
export interface DriveRow { id: string; kind: SegmentKind; start: number; end: number }
/** `confirmed` is false only on an auto label nobody has looked at: a proposal. */
export interface SubtaskRow { id: string; label: string; subtaskId: string | null; start: number; end: number; source: LabelSource; confirmed: boolean }
/** What Review knows about a failure. `frame` is null while the run has a reason but no marker yet, as a run failed with no takeover starts out. */
export interface FailureRow { frame: number | null; reasonId: string | null; source: LabelSource; confirmed: boolean }

/** Everything a Review edit can change on one run. An edit maps a RunDoc to a RunDoc; undo and redo write an earlier or later one back. */
export interface RunDoc {
  name: string | null;
  outcome: RunOutcome;
  outcomeSource: LabelSource;
  outcomeConfirmed: boolean;
  quality: number | null;
  excluded: boolean;
  drive: DriveRow[];
  subtask: SubtaskRow[];
  failure: FailureRow | null;
  /** B6. The failure events on the timeline, in frame order. */
  events: FailureEvent[];
}

export interface EditContext {
  /** The run number, for the default name "Run #1". */
  index: number;
  frames: number;
  /** Subtasks of the task in use, in order. */
  subtasks: { id: string; name: string }[];
  reasons: { id: string; name: string }[];
  newId: () => string;
}

export class EditError extends Error {}

export const NEW_SEGMENT_LABEL = 'new subtask';

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const byHand = { source: 'human', confirmed: true } as const;

/**
 * A stretch one driver held, as the T1 lanes draw it. A human lane is one rescue: recovery from `start` to `split`, correction
 * from `split` to `end` (B16). The ids are those of the rows the lane was read from, so writing it back keeps them.
 */
export interface Lane {
  human: boolean;
  start: number;
  end: number;
  split: number;
  ids: Partial<Record<SegmentKind, string>>;
}

/** Neighbouring human rows are one rescue; every policy row is its own lane. */
export function lanesOf(rows: readonly DriveRow[]): Lane[] {
  const lanes: Lane[] = [];
  for (const row of rows) {
    const last = lanes.at(-1);
    if (row.kind !== 'policy' && last?.human && last.end === row.start) {
      last.end = row.end;
      if (row.kind === 'recovery') last.split += row.end - row.start;
      last.ids[row.kind] ??= row.id;
    } else {
      lanes.push({ human: row.kind !== 'policy', start: row.start, end: row.end, split: row.kind === 'recovery' ? row.end : row.start, ids: { [row.kind]: row.id } });
    }
  }
  return lanes;
}

function rowsOf(lanes: readonly Lane[], newId: () => string): DriveRow[] {
  return lanes.flatMap((lane): DriveRow[] => {
    if (!lane.human) return [{ id: lane.ids.policy ?? newId(), kind: 'policy', start: lane.start, end: lane.end }];
    const split = clamp(lane.split, lane.start, lane.end);
    return [
      ...(split > lane.start ? [{ id: lane.ids.recovery ?? newId(), kind: 'recovery' as const, start: lane.start, end: split }] : []),
      ...(split < lane.end ? [{ id: lane.ids.correction ?? newId(), kind: 'correction' as const, start: split, end: lane.end }] : []),
    ];
  });
}

/** True when there is nothing left for confirm_labels to confirm. */
const allConfirmed = (doc: RunDoc) => doc.outcomeConfirmed && doc.subtask.every((x) => x.confirmed) && (doc.failure?.confirmed ?? true);

/**
 * Applies one Review edit, with the rules of the T1 reducer. Returns null when the edit changes nothing
 * (deleting the only segment, splitting one too short to split, confirming what is confirmed), and throws EditError when it cannot apply.
 * Whatever an edit touches becomes a human label, which is always confirmed.
 */
export function applyEdit(doc: RunDoc, edit: ReviewEdit, ctx: EditContext): RunDoc | null {
  const next: RunDoc = structuredClone(doc);
  switch (edit.type) {
    case 'rename': {
      const name = edit.name.trim();
      next.name = name && name !== `Run #${ctx.index}` ? name : null;
      return next;
    }

    case 'set_outcome':
      next.outcome = edit.outcome;
      next.outcomeSource = 'human';
      next.outcomeConfirmed = true;
      if (edit.outcome === 'failed' && next.failure?.frame == null) {
        // The first pass a failed run gets when it is made, auto-labeled and so a proposal; a run nobody took over gets a marker to drag, in its middle.
        const first = firstPassFailure(
          next.drive.map((d): Span => [driverOfKind(d.kind), d.start, d.end]),
          next.subtask.map((x): Span => [x.label, x.start, x.end]),
        );
        const reasonId = next.failure?.reasonId ?? ctx.reasons.find((r) => r.name === first?.ftype)?.id ?? null;
        next.failure = { frame: first?.fail ?? midFrame(ctx.frames), reasonId, ...(first && !next.failure ? { source: 'auto', confirmed: false } : byHand) };
      }
      return next;

    case 'move_boundary': {
      if (edit.lane === 'drive') {
        const lanes = lanesOf(next.drive);
        const after = lanes[edit.index];
        const before = lanes[edit.index - 1];
        if (!after) throw new EditError(`the drive lane has no boundary ${edit.index}`);
        const frame = clamp(edit.frame, before.start + 1, after.end - 1);
        // A rescue with no recovery part, or with nothing else, stays that way when its edge moves.
        if (after.split === after.start) after.split = frame;
        if (before.split === before.end) before.split = frame;
        before.end = after.start = frame;
        next.drive = rowsOf(lanes, ctx.newId);
        return next;
      }
      const after = next.subtask[edit.index];
      const before = next.subtask[edit.index - 1];
      if (!after) throw new EditError(`the subtask lane has no boundary ${edit.index}`);
      before.end = after.start = clamp(edit.frame, before.start + 1, after.end - 1);
      Object.assign(before, byHand);
      Object.assign(after, byHand);
      return next;
    }

    case 'move_split': {
      const lanes = lanesOf(next.drive);
      const rescue = lanes.filter((lane) => lane.human)[edit.rescue];
      if (!rescue) throw new EditError(`the run has no rescue ${edit.rescue}`);
      const split = clamp(edit.frame, rescue.start, rescue.end);
      if (split === rescue.split) return null;
      rescue.split = split;
      next.drive = rowsOf(lanes, ctx.newId);
      return next;
    }

    case 'add_subtask_segment': {
      const last = next.subtask.at(-1);
      if (!last || last.end - last.start < 2) return null;
      const mid = Math.round((last.start + last.end) / 2);
      const used = new Set(next.subtask.map((s) => s.label));
      const free = ctx.subtasks.find((s) => !used.has(s.name));
      next.subtask.push({ id: ctx.newId(), label: free?.name ?? NEW_SEGMENT_LABEL, subtaskId: free?.id ?? null, start: mid, end: last.end, ...byHand });
      last.end = mid;
      Object.assign(last, byHand);
      return next;
    }

    case 'delete_subtask_segment': {
      const rows = next.subtask;
      const i = edit.index;
      if (!rows[i]) throw new EditError(`the run has no subtask segment ${i}`);
      if (rows.length < 2) return null;
      // The deleted segment's time goes to the one before it, or after it for the first one.
      const heir = i > 0 ? rows[i - 1] : rows[1];
      if (i > 0) heir.end = rows[i].end;
      else heir.start = rows[i].start;
      Object.assign(heir, byHand);
      rows.splice(i, 1);
      return next;
    }

    case 'relabel_subtask_segment': {
      const row = next.subtask[edit.index];
      if (!row) throw new EditError(`the run has no subtask segment ${edit.index}`);
      row.label = edit.label;
      row.subtaskId = ctx.subtasks.find((s) => s.name === edit.label)?.id ?? null;
      Object.assign(row, byHand);
      return next;
    }

    case 'set_subtask_segments': {
      const spans = edit.segments;
      const covers = spans.length > 0 && spans.every((x, i) => x.start === (i ? spans[i - 1].end : 0) && x.end >= x.start) && spans.at(-1)!.end === ctx.frames;
      if (!covers) throw new EditError('the subtask segments must cover the run from frame 0 to its last frame with no gap');
      next.subtask = spans.map((x, i) => ({
        id: doc.subtask[i]?.id ?? ctx.newId(), label: x.label, subtaskId: ctx.subtasks.find((s) => s.name === x.label)?.id ?? null, start: x.start, end: x.end, ...byHand,
      }));
      return next;
    }

    case 'move_failure':
      next.failure = { frame: failFrame(edit.frame, ctx.frames), reasonId: next.failure?.reasonId ?? null, ...byHand };
      return next;

    case 'set_failure_reason': {
      const reason = ctx.reasons.find((r) => r.name === edit.reason);
      if (!reason) throw new EditError(`unknown failure reason "${edit.reason}"`);
      next.failure = { frame: next.failure?.frame ?? null, reasonId: reason.id, ...byHand };
      return next;
    }

    case 'add_failure_event':
      // The same edit sent again finds its event placed.
      if (next.events.some((x) => x.id === edit.eventId)) return null;
      if (next.events.length >= MAX_FAILURE_EVENTS) throw new EditError(`a run holds at most ${MAX_FAILURE_EVENTS} failure events`);
      next.events = sortEvents([...next.events, { id: edit.eventId, kind: edit.kind, frame: failFrame(edit.frame, ctx.frames) }]);
      return next;

    case 'move_failure_event': {
      const event = next.events.find((x) => x.id === edit.eventId);
      if (!event) throw new EditError('the run has no such failure event');
      const frame = failFrame(edit.frame, ctx.frames);
      if (frame === event.frame) return null;
      event.frame = frame;
      next.events = sortEvents(next.events);
      return next;
    }

    case 'delete_failure_event':
      if (!next.events.some((x) => x.id === edit.eventId)) return null;
      next.events = next.events.filter((x) => x.id !== edit.eventId);
      return next;

    case 'confirm_labels':
      if (allConfirmed(next)) return null;
      next.outcomeConfirmed = true;
      next.subtask.forEach((x) => (x.confirmed = true));
      if (next.failure) next.failure.confirmed = true;
      return next;

    case 'set_quality':
      if (next.quality === edit.quality) return null;
      next.quality = edit.quality;
      return next;

    case 'set_excluded':
      if (next.excluded === edit.excluded) return null;
      next.excluded = edit.excluded;
      return next;

    case 'add_reason':
      // The reason list belongs to the company, not the run; the repository adds it before this runs.
      return null;
  }
}

/**
 * A doc read back from the edit log. One logged before Review pro has no confirmed flags, quality or exclusion: those it never
 * knew stay as the run has them now, and a label it carries is confirmed when a person made it or the same row is confirmed now.
 * One logged before failure events, or by code that does not know them, leaves the run's events as they are.
 */
export function restoredDoc(logged: Partial<RunDoc> & Pick<RunDoc, 'name' | 'outcome' | 'drive' | 'subtask' | 'failure'>, current: RunDoc): RunDoc {
  const confirmedNow = new Map(current.subtask.map((x) => [x.id, x.confirmed]));
  return {
    name: logged.name,
    outcome: logged.outcome,
    outcomeSource: logged.outcomeSource ?? current.outcomeSource,
    outcomeConfirmed: logged.outcomeConfirmed ?? current.outcomeConfirmed,
    quality: logged.quality === undefined ? current.quality : logged.quality,
    excluded: logged.excluded ?? current.excluded,
    drive: logged.drive,
    subtask: logged.subtask.map((x) => ({ ...x, confirmed: x.confirmed ?? (x.source === 'human' || (confirmedNow.get(x.id) ?? false)) })),
    failure: logged.failure ? { ...logged.failure, confirmed: logged.failure.confirmed ?? (logged.failure.source === 'human' || (current.failure?.confirmed ?? false)) } : null,
    events: logged.events ?? current.events,
  };
}
