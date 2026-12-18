import { FPS, clockText, isDriving, plannerSubtaskAt, runName, successCount, type Driver, type Run, type RunnerStatus, type Seg } from '../../../lib/domain';
import type { LiveRun } from '../../../lib/store/state';

/** The live bar spans at least this many frames, so a short run does not fill it. */
const BAR_MIN_FRAMES = 900;

export interface Pill {
  className: string;
  text: string;
}

const DRIVER_PILL: Record<Driver, Pill> = {
  b: { className: 'pill b', text: 'Policy' },
  e: { className: 'pill e', text: 'Human' },
};

/** The top-left overlay. A run that ended keeps the pill of whoever drove last until it is marked. `arrived` is the line of a run the logger just sent. */
export function pillOf(live: LiveRun, watch: boolean, arrived: string | null = null): Pill {
  if (live.phase === 'idle') return { className: 'pill', text: watch ? (arrived ?? 'Waiting for a run') : 'Ready' };
  return DRIVER_PILL[(live.segs.at(-1) as Seg)[0]];
}

/** The counter under the video. `runs` are the runs of the pack open in Review. */
export function countText(live: LiveRun, watch: boolean, runs: readonly Run[], model: string, planner: string): string {
  if (live.phase === 'idle') return watch ? `${runs.length} runs logged` : `${successCount(runs)}/${runs.length} done`;
  return `Run ${runs.length + 1} · ${runName(model, planner)}`;
}

export const liveClock = (live: LiveRun) => clockText(live.phase === 'idle' ? 0 : live.t, FPS);

export interface SubtaskPill {
  index: number;
  name: string;
  planner: string;
}

/** The planner's current subtask, from the first tick of a run that has a planner. */
export function subtaskPill(live: LiveRun, planner: string, subtasks: readonly string[]): SubtaskPill | null {
  if (live.phase === 'idle' || !live.t || !planner) return null;
  const index = plannerSubtaskAt(live.t, live.len, subtasks.length);
  return { index, name: subtasks[index], planner };
}

/**
 * The subtask the runner's policy says it is on, while an episode is open. Its name is the policy's own when it has a list,
 * and otherwise the task's subtask at that place. Null when the policy does not say, or says a place the task does not have.
 */
export function runnerSubtaskPill(status: Pick<RunnerStatus, 'state' | 'episode'>, planner: string, subtasks: readonly string[]): SubtaskPill | null {
  const said = status.episode?.subtask;
  if (!said || !isDriving(status.state)) return null;
  const name = said.name ?? subtasks[said.index];
  return name ? { index: said.index, name, planner } : null;
}

export interface BarSeg {
  driver: Driver;
  width: string;
}

export function barSegs(live: LiveRun): BarSeg[] {
  if (live.phase === 'idle') return [];
  const span = Math.max(BAR_MIN_FRAMES, live.t);
  return live.segs.map(([driver, , len]) => ({ driver, width: `${(len / span) * 100}%` }));
}
