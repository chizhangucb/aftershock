import { DEFAULT_DETECTOR, UNLABELED, detectorById, splitRescue, type Boundary, type Proposal, type Seg } from '../domain';
import { driverOfKind, type SegmentKind } from '../contract';

export interface LoggedSegment {
  kind: SegmentKind;
  start: number;
  end: number;
}

/** A stored proposal: the detector's answer with each boundary linked to the task's subtask of that name. */
export type StoredProposal = Omit<Proposal, 'boundaries'> & { boundaries: (Boundary & { subtaskId: string | null })[] };

/** The human stretches of a log, each split into recovery and correction; a log that already says "recovery" is kept as logged. */
function driveRows(segs: readonly LoggedSegment[], subtaskStarts: readonly number[]): LoggedSegment[] {
  if (segs.some((x) => x.kind === 'recovery')) return [...segs];
  const out: LoggedSegment[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].kind === 'policy') {
      out.push(segs[i]);
      continue;
    }
    const rescue = { start: segs[i].start, end: segs[i].end };
    while (segs[i + 1] && segs[i + 1].kind !== 'policy' && segs[i + 1].start === rescue.end) rescue.end = segs[++i].end;
    const split = splitRescue(rescue, subtaskStarts);
    if (split > rescue.start) out.push({ kind: 'recovery', start: rescue.start, end: split });
    out.push({ kind: 'correction', start: split, end: rescue.end });
  }
  return out;
}

/** What the control loop logged about subtasks: stretches of one index, and the names the indices count through when the loop gave them. */
export interface LoggedSubtasks {
  /** [index, start frame, length], covering the run; index null where the loop named no subtask. */
  runs: readonly (readonly [number | null, number, number])[];
  names?: readonly string[];
}

/**
 * The subtask lane as the loop logged it, one span per stretch. An index is a name of the loop's own list when it sent one,
 * and otherwise the place of a subtask in the run's task. A stretch without a name is an unlabeled span.
 * Null when the loop named no subtask on any frame, or indices by place have no task to count through.
 */
export function loggedSpans(logged: LoggedSubtasks | undefined, subtasks: readonly { id: string; name: string }[] | null): (Boundary & { subtaskId: string | null })[] | null {
  if (!logged || logged.runs.every(([index]) => index === null)) return null;
  if (!logged.names && !subtasks) return null;
  return logged.runs.filter(([, , length]) => length > 0).map(([index, start, length]) => {
    const label = index === null ? undefined : logged.names ? logged.names[index] : subtasks?.[index]?.name;
    return { label: label ?? UNLABELED, subtaskId: (label && subtasks?.find((x) => x.name === label)?.id) || null, start, end: start + length };
  });
}

/**
 * The rows of a new run's first pass: what the detector proposes, stored both as the run's labels and as the proposal that later
 * edits are compared with. The labels are proposals unless `confirmed` says a person already stands behind them.
 */
export async function firstPass(input: {
  runId: string;
  frames: number;
  segs: readonly LoggedSegment[];
  /** Those of the run's own task. Null when its task is not one the station lists: the lane is then one unlabeled segment. */
  subtasks: readonly { id: string; name: string }[] | null;
  /** Only a failed run gets a failure marker and reason. */
  failed: boolean;
  /** Failure reason ids by name. */
  reasons: ReadonlyMap<string, string>;
  confirmed?: boolean;
  detector?: string;
  /** B1. When the loop logged its subtasks, they are the run's labels; the detector's answer is still kept as its proposal. */
  logged?: LoggedSubtasks;
}) {
  const { runId, frames, segs, subtasks, failed, reasons, confirmed = false } = input;
  const detector = detectorById(input.detector ?? DEFAULT_DETECTOR);
  const proposed = await detector.propose({ frames, drive: segs.map((x): Seg => [driverOfKind(x.kind), x.start, x.end - x.start]), subtasks: subtasks?.map((x) => x.name) ?? null, failed });
  const proposal: StoredProposal = { ...proposed, boundaries: proposed.boundaries.map((b) => ({ ...b, subtaskId: subtasks?.find((x) => x.name === b.label)?.id ?? null })) };
  const key = { runId, runFrames: frames };
  const spans = loggedSpans(input.logged, subtasks) ?? (subtasks ? proposal.boundaries : [{ label: UNLABELED, subtaskId: null, start: 0, end: frames }]);
  return {
    // B16 splits a rescue where the subtask progresses again, which is a boundary of the labels the run gets.
    drive: driveRows(segs, spans.map((b) => b.start)).map((d, position) => ({ ...key, position, kind: d.kind, startFrame: d.start, endFrame: d.end })),
    // Every subtask gets its row, also the zero-length ones of a run too short to hold them: Review addresses rows by position.
    subtask: spans.map((b, position) => ({ ...key, position, label: b.label, subtaskId: b.subtaskId, startFrame: b.start, endFrame: b.end, source: 'auto' as const, confirmed })),
    failure: proposal.failure ? [{ ...key, frame: proposal.failure.frame, reasonId: reasons.get(proposal.failure.reason) ?? null, source: 'auto' as const, confirmed }] : [],
    proposal: { runId, detector: detector.id, proposal },
  };
}
export type FirstPass = Awaited<ReturnType<typeof firstPass>>;
