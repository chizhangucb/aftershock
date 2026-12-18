// The Review rules the page and the server share (SPEC B3, B7, B16): label detectors, the recovery and correction split,
// agreement between a detector and the confirmed labels, and the episode flags. Pure functions, no I/O.
import { outcomeFromLook, type RunOutcome } from '../contract';
import { UNLABELED, autoLabel } from './labels';
import { isRescued } from './labels';
import type { Run, Seg } from './types';

/** One subtask span, proposed or stored. `subtaskId` links it to the task's subtask when there is one. */
export interface Boundary {
  label: string;
  subtaskId?: string | null;
  start: number;
  end: number;
}

export interface DetectorContext {
  /** Length of the run in frames. */
  frames: number;
  /** Who drove, as logged: [driver, start frame, length]. */
  drive: Seg[];
  /** Subtask names of the run's task, in order. Null when the task says nothing about subtasks: there is then nothing to cut. */
  subtasks: readonly string[] | null;
  /** Only a failed run is asked where and why it failed. */
  failed: boolean;
}

/** What a detector says about one run. Every part is a proposal until a person confirms or edits it. */
export interface Proposal {
  outcome?: RunOutcome;
  boundaries: Boundary[];
  failure?: { frame: number; reason: string };
}

/** B7. Review only knows this interface, so a reward model or a remote API is one more entry in DETECTORS. */
export interface LabelDetector {
  id: string;
  propose(run: DetectorContext): Proposal | Promise<Proposal>;
}

/**
 * The prototype's prep() first pass, auto-labeled: subtask cuts at fixed fractions of the run and, on a failed run, the failure
 * marker 40 frames before the takeover with the reason guessed from the subtask under the marker. It proposes no outcome,
 * and no boundaries for a run whose task has no subtasks.
 */
export const rulesDetector: LabelDetector = {
  id: 'rules',
  propose({ frames, drive, subtasks, failed }) {
    const labels = autoLabel({ e: 0, o: failed ? 'f' : 's', n: frames, t: '', s: drive, tr: false }, subtasks, failed);
    return {
      boundaries: labels.task.filter(([label]) => label !== UNLABELED).map(([label, start, end]) => ({ label, start, end })),
      ...(labels.fail == null ? {} : { failure: { frame: labels.fail, reason: labels.ftype ?? '' } }),
    };
  },
};

export const DETECTORS: Readonly<Record<string, LabelDetector>> = { [rulesDetector.id]: rulesDetector };
export const DEFAULT_DETECTOR = rulesDetector.id;

export function detectorById(id: string): LabelDetector {
  const found = DETECTORS[id];
  if (!found) throw new Error(`no label detector "${id}"; known: ${Object.keys(DETECTORS).join(', ')}`);
  return found;
}

/**
 * B16. Where a rescue turns from recovery into correction: the first subtask boundary strictly inside it, "where the subtask
 * progresses again". With no boundary inside, the answer is the rescue's start and the whole rescue is correction.
 */
export function splitRescue(rescue: { start: number; end: number }, subtaskStarts: readonly number[]): number {
  const inside = subtaskStarts.filter((f) => f > rescue.start && f < rescue.end);
  return inside.length ? Math.min(...inside) : rescue.start;
}

/** The prototype's own tolerance: a rule agrees with a label when it switches within 0.3 s of it. */
export const AGREEMENT_TOLERANCE_S = 0.3;
export const toleranceFrames = (fps: number, toleranceS = AGREEMENT_TOLERANCE_S) => Math.round(toleranceS * fps);

export interface ComparedRun {
  id: string;
  fps: number;
  /** What the detector proposed. */
  proposed: readonly Boundary[];
  /** The confirmed labels the run has now. */
  human: readonly Boundary[];
}

export interface SubtaskAgreement {
  subtask: string;
  agree: number;
  total: number;
}

const keyOf = (b: Boundary) => b.subtaskId ?? `label:${b.label}`;
const spanOf = (spans: readonly Boundary[], subtask: { id: string; name: string }) =>
  spans.find((b) => b.subtaskId === subtask.id) ?? spans.find((b) => b.subtaskId == null && b.label === subtask.name);

/**
 * B7. Per subtask: of the confirmed runs that have it, how many the detector ended within the tolerance of the label.
 * A subtask's boundary is the frame its span ends on, which is where the rule "switches".
 * A run the detector proposed no boundaries for, as an import without subtasks, has nothing to compare and is not counted.
 */
export function agreement(runs: readonly ComparedRun[], subtasks: readonly { id: string; name: string }[], toleranceS = AGREEMENT_TOLERANCE_S): SubtaskAgreement[] {
  return subtasks.map((subtask) => {
    let agree = 0;
    let total = 0;
    for (const run of runs) {
      if (!run.proposed.length) continue;
      const human = spanOf(run.human, subtask);
      if (!human) continue;
      total++;
      const proposed = spanOf(run.proposed, subtask);
      if (proposed && Math.abs(proposed.end - human.end) <= toleranceFrames(run.fps, toleranceS)) agree++;
    }
    return { subtask: subtask.name, agree, total };
  });
}

/**
 * True when any span of the labels and the proposal ends more than the tolerance apart, or exists on one side only.
 * Never for a run the detector proposed no boundaries for: there is nothing to disagree with.
 */
export function isSuspect(run: ComparedRun, toleranceS = AGREEMENT_TOLERANCE_S): boolean {
  if (!run.proposed.length) return false;
  const tolerance = toleranceFrames(run.fps, toleranceS);
  const proposed = new Map<string, Boundary>();
  for (const b of run.proposed) if (!proposed.has(keyOf(b))) proposed.set(keyOf(b), b);
  const seen = new Set<string>();
  for (const b of run.human) {
    const key = keyOf(b);
    if (seen.has(key)) continue;
    seen.add(key);
    const other = proposed.get(key);
    if (!other || Math.abs(other.end - b.end) > tolerance) return true;
  }
  return [...proposed.keys()].some((key) => !seen.has(key));
}

export type EpisodeFlag = 'low_movement' | 'jerky' | 'outlier_length';

/** What a logger may say about an episode's motion when it ends (manifest.quality_stats). The server cannot open the parquet itself. */
export interface QualityStats {
  /** Sum over frames and joints of |state[t] - state[t-1]|, in the dataset's joint units. */
  movement_sum?: number;
  /** Root mean square, over frames and joints, of the third difference of the joint state times fps cubed: jerk per second cubed. */
  jerk_rms?: number;
}

export interface FlagRules {
  /** Tukey's fence: a value more than this many interquartile ranges outside the quartiles is an outlier. */
  iqrFactor: number;
  /** An episode that moved less than this share of its pack's median movement is flagged. */
  lowMovementOfMedian: number;
  /** A pack smaller than this has no meaningful quartiles, so nothing in it is flagged. */
  minEpisodes: number;
}
export const FLAG_RULES: FlagRules = { iqrFactor: 1.5, lowMovementOfMedian: 0.25, minEpisodes: 4 };

/** Quartiles by linear interpolation between the two nearest ranks. */
export function quartiles(values: readonly number[]): { q1: number; median: number; q3: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => {
    const rank = (sorted.length - 1) * p;
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
  };
  return { q1: at(0.25), median: at(0.5), q3: at(0.75) };
}

export interface FlagInput {
  id: string;
  frames: number;
  stats?: QualityStats | null;
}

/**
 * B3. The episodes of one pack worth a second look. Length is known for every run; movement and jerk only where the logger
 * sent quality_stats, so a run without them is judged on length alone.
 */
export function flagEpisodes(episodes: readonly FlagInput[], rules: FlagRules = FLAG_RULES): Map<string, EpisodeFlag[]> {
  const flags = new Map<string, EpisodeFlag[]>();
  const add = (id: string, flag: EpisodeFlag) => flags.set(id, [...(flags.get(id) ?? []), flag]);

  const moved = episodes.filter((e) => typeof e.stats?.movement_sum === 'number');
  if (moved.length >= rules.minEpisodes) {
    const floor = quartiles(moved.map((e) => e.stats!.movement_sum!)).median * rules.lowMovementOfMedian;
    for (const e of moved) if (e.stats!.movement_sum! < floor) add(e.id, 'low_movement');
  }
  const jerked = episodes.filter((e) => typeof e.stats?.jerk_rms === 'number');
  if (jerked.length >= rules.minEpisodes) {
    const { q1, q3 } = quartiles(jerked.map((e) => e.stats!.jerk_rms!));
    for (const e of jerked) if (e.stats!.jerk_rms! > q3 + rules.iqrFactor * (q3 - q1)) add(e.id, 'jerky');
  }
  if (episodes.length >= rules.minEpisodes) {
    const { q1, q3 } = quartiles(episodes.map((e) => e.frames));
    const reach = rules.iqrFactor * (q3 - q1);
    for (const e of episodes) if (e.frames < q1 - reach || e.frames > q3 + reach) add(e.id, 'outlier_length');
  }
  return flags;
}

/** B15. A run's one outcome. A run saved on this page a moment ago has only the two-value look until the server answers. */
export const outcomeOf = (run: Pick<Run, 'o' | 's' | 'outcome'>): RunOutcome => run.outcome ?? outcomeFromLook(run.o, isRescued(run));
export const OUTCOME_TEXT: Readonly<Record<RunOutcome, string>> = {
  autonomous_success: 'autonomous success',
  completed_with_help: 'completed with help',
  failed: 'failed',
  aborted: 'aborted',
};
/** The list dot of each outcome, in the classes the prototype already has: green, red and the muted one. */
export const OUTCOME_DOT: Readonly<Record<RunOutcome, string>> = { autonomous_success: 's', completed_with_help: 's h', failed: 'f', aborted: 'u' };

/** B7. A run is unlabelled while any of its outcome or labels is still a proposal. A run with no review state is one this page made. */
export const isUnlabelled = (run: Pick<Run, 'review'>) => run.review?.labelled === false;

/**
 * B3. The run "Next unlabelled" goes to: the most recent unlabelled run of the list, and from an unlabelled run the next older one,
 * round again at the oldest. Null when every run is labelled, or the open run is the only one left.
 */
export function nextUnlabelled<R extends Pick<Run, 'e' | 'review'>>(runs: readonly R[], current: number): R | null {
  const open = runs.filter(isUnlabelled).sort((a, b) => b.e - a.e);
  const at = open.findIndex((r) => r.e === current);
  const next = open[(at + 1) % (open.length || 1)];
  return next && next.e !== current ? next : null;
}

export const FLAG_TEXT: Readonly<Record<EpisodeFlag, string>> = { low_movement: 'low movement', jerky: 'jerky', outlier_length: 'outlier length' };
