import { Z95, wilsonBounds, type Rate } from './rate';
import { fail, isCount, ok, type Failure, type Result } from './result';

/** How far each run got: `completed[i]` subtasks finished in order, out of `subtasks` (SPEC B6). */
export interface ProgressInput {
  subtasks: number;
  completed: readonly number[];
}

function check(input: ProgressInput, z: number): Failure | null {
  const { subtasks, completed } = input;
  if (!isCount(subtasks) || subtasks === 0) return fail('not_a_count', `subtasks = ${subtasks} is not a whole number of one or more`);
  if (completed.length === 0) return fail('no_runs', 'there are no runs');
  for (const [i, c] of completed.entries()) {
    if (!isCount(c)) return fail('not_a_count', `run ${i}: ${c} is not a whole number of zero or more`);
    if (c > subtasks) return fail('exceeds_total', `run ${i}: ${c} completed subtasks is more than the ${subtasks} in the task`);
  }
  return Number.isFinite(z) && z > 0 ? null : fail('out_of_range', `z = ${z} is not a positive number`);
}

export interface ProgressScore {
  n: number;
  subtasks: number;
  /** Mean share of the task finished, 0 to 1. */
  mean: number;
  /** The same in subtasks, for "2.9 of 4". */
  meanSubtasks: number;
  /** Sample standard deviation of the per-run share; null with one run. */
  sd: number | null;
  low: number;
  high: number;
  z: number;
  /** counts[j] runs finished exactly j subtasks. */
  counts: number[];
}

/**
 * Partial credit: the mean share of subtasks finished, with a range.
 * The range is Wilson's with the mean in place of k / n. A score held in [0, 1] varies no more than a pass or fail
 * with the same mean, so this range is never narrower than the data supports and never collapses when every run scores the same.
 */
export function progressScore(input: ProgressInput, z: number = Z95): Result<ProgressScore> {
  const bad = check(input, z);
  if (bad) return bad;
  const { subtasks, completed } = input;
  const n = completed.length;
  const counts = new Array<number>(subtasks + 1).fill(0);
  let sum = 0;
  for (const c of completed) {
    counts[c]!++;
    sum += c;
  }
  const mean = sum / (n * subtasks);
  let squares = 0;
  for (const c of completed) squares += (c / subtasks - mean) ** 2;
  return ok({ n, subtasks, mean, meanSubtasks: sum / n, sd: n < 2 ? null : Math.sqrt(squares / (n - 1)), ...wilsonBounds(mean, n, z), z, counts });
}

export interface FunnelStep {
  /** Position of the subtask in the task, from 0. */
  index: number;
  /** Runs that got to this subtask: they finished every one before it. Step 0 is every run. */
  reached: Rate;
  /** Runs that finished this subtask. */
  completed: Rate;
}

/** The per-subtask funnel: the share of runs reaching and finishing each subtask, each with its Wilson range. */
export function funnel(input: ProgressInput, z: number = Z95): Result<{ n: number; subtasks: number; steps: FunnelStep[] }> {
  const bad = check(input, z);
  if (bad) return bad;
  const { subtasks, completed } = input;
  const n = completed.length;
  const atLeast = new Array<number>(subtasks + 2).fill(0);
  for (const c of completed) atLeast[c]!++;
  for (let j = subtasks - 1; j >= 0; j--) atLeast[j]! += atLeast[j + 1]!;
  const rate = (k: number): Rate => ({ k, n, rate: k / n, ...wilsonBounds(k / n, n, z), z });
  const steps = Array.from({ length: subtasks }, (_, index): FunnelStep => ({ index, reached: rate(atLeast[index]!), completed: rate(atLeast[index + 1]!) }));
  return ok({ n, subtasks, steps });
}
