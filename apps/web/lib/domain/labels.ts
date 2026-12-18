import type { FailureEvent, FailureEventKind } from '../contract';
import { FPS, type Run, type RunLabels, type Span } from './types';
import { FTYPES, FTYPE_BY_SUBTASK } from './seed';

export const fs = (frames: number) => (frames / FPS).toFixed(1) + ' s';

/** Where the prototype's prep() cuts a run of four subtasks, as fractions of its length. */
const CUTS = [0, 0.22, 0.42, 0.66, 1];

/**
 * The first-pass cut points of a run of `frames` frames with `count` subtasks: `count + 1` frames from 0 to `frames`, never
 * going back. The four-subtask curve is read at `count` even steps, so four subtasks get exactly the prototype's cuts,
 * fewer get every other part of them, and more get points in between.
 */
export function firstPassCuts(count: number, frames: number): number[] {
  return Array.from({ length: count + 1 }, (_, i) => {
    const at = (i * (CUTS.length - 1)) / count;
    const lo = Math.min(CUTS.length - 2, Math.floor(at));
    return Math.round((CUTS[lo] + (CUTS[lo + 1] - CUTS[lo]) * (at - lo)) * frames);
  });
}
/** The label of a subtask segment nobody has named: a run whose task says nothing about subtasks is one such segment. */
export const UNLABELED = '';
const FAIL_LEAD_FRAMES = 40;

/**
 * The first pass at where and why a run failed: the marker 40 frames before the takeover, the reason guessed from the
 * subtask under the marker. Null for a run nobody took over. Auto-labeled.
 */
export function firstPassFailure(drive: readonly Span[], task: readonly Span[]): { fail: number; ftype?: string } | null {
  const take = drive.find((d) => d[0] === 'e');
  if (!take) return null;
  const fail = Math.max(1, take[1] - FAIL_LEAD_FRAMES);
  const under = spanAt(task, fail)?.[0];
  // Under an unlabeled segment there is no subtask to guess a reason from.
  return under === UNLABELED ? { fail } : { fail, ftype: FTYPE_BY_SUBTASK[under ?? ''] || FTYPES[0] };
}

/**
 * The agent's first pass over a run: drive lanes from the log, subtask cuts at fixed fractions, and on a failed run the
 * failure of firstPassFailure(). A run that did not fail gets no failure, also when a human took over: the prototype's
 * prep() only ever saw takeovers on failed runs. `failed` is false for an aborted run, which the two-value look draws as failed.
 * `subtasks` null means the run's task says nothing about subtasks: the lane is then one unlabeled segment, and no other task lends its own.
 * These labels are auto-labeled; a run that already has labels keeps them.
 */
export function autoLabel(run: Run, subtasks: readonly string[] | null, failed: boolean = run.o === 'f'): RunLabels {
  if (run.labels) return run.labels;
  const cuts = firstPassCuts(subtasks?.length ?? 0, run.n);
  const labels: RunLabels = {
    drive: run.s.map(([m, a, len]) => [m, a, a + len]),
    task: subtasks ? subtasks.map((nm, i): Span => [nm, cuts[i], cuts[i + 1]]) : [[UNLABELED, 0, run.n]],
  };
  return failed ? { ...labels, ...firstPassFailure(labels.drive, labels.task) } : labels;
}

/**
 * What typing a subtask's name changes, keystroke by keystroke as the prototype does it: the subtask takes the typed name,
 * and when its task is the one in use, every run label that reads the old name reads the new one. Labels are matched by name,
 * so a name typed through another subtask's name takes that subtask's labels along. Null when the typed text is blank.
 */
export function subtaskRename(task: { inUse: boolean }, old: string, typed: string): { name: string; relabel: { from: string; to: string } | null } | null {
  const name = typed.trim().toLowerCase();
  if (!name) return null;
  return { name, relabel: task.inUse && old !== name ? { from: old, to: name } : null };
}

/** The frame a failure marker may sit on: inside the run, and frame 0 of a run that has no frames. */
export const failFrame = (frame: number, frames: number) => Math.max(0, Math.min(frames - 1, frame));
/** Where Fail puts the marker of a run that has none. */
export const midFrame = (frames: number) => Math.round(frames / 2);

export const spanAt = (spans: readonly Span[], frame: number | undefined) =>
  frame == null ? undefined : spans.find((d) => frame >= d[1] && frame < d[2]);

/** Name of the subtask the failure marker falls in, '' when there is none. */
export const failSubtask = (labels: RunLabels) => spanAt(labels.task, labels.fail)?.[0] ?? '';

export const isRescued = (run: Pick<Run, 's'>) => run.s.some((s) => s[0] === 'e');
export const rescueFrames = (run: Pick<Run, 's'>) => run.s.filter((s) => s[0] === 'e').reduce((a, s) => a + s[2], 0);

export const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** B6. The failure events of SPEC B6 as the screens name them. */
export const FAILURE_EVENT_LABEL: Record<FailureEventKind, string> = { drop: 'Drop', wrong_grasp: 'Wrong grasp', collision: 'Collision' };
/** A run holds at most this many failure events: more than a timeline can show apart. */
export const MAX_FAILURE_EVENTS = 50;
const KIND_ORDER: FailureEventKind[] = ['drop', 'wrong_grasp', 'collision'];
/** Failure events in the order every screen lists them: by frame, then by kind, then by id, so the page and the server agree. */
export const sortEvents = (events: readonly FailureEvent[]): FailureEvent[] =>
  [...events].sort((a, b) => a.frame - b.frame || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
