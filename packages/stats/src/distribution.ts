import { fail, isCount, ok, type Failure, type Result } from './result';

export interface Summary {
  n: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean: number;
}

function checkValues(values: readonly number[]): Failure | null {
  if (values.length === 0) return fail('no_runs', 'there are no values');
  const at = values.findIndex((v) => !Number.isFinite(v));
  return at < 0 ? null : fail('out_of_range', `value ${at} (${values[at]}) is not a finite number`);
}

/** Quartiles by linear interpolation between order statistics (Hyndman and Fan type 7, numpy's default). */
function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const below = Math.floor(at);
  const lower = sorted[below]!;
  return lower + (at - below) * ((sorted[Math.min(below + 1, sorted.length - 1)]!) - lower);
}

/** Five-number summary and mean of a set of times, for completion time and time to first rescue. */
export function summarize(values: readonly number[]): Result<Summary> {
  const bad = checkValues(values);
  if (bad) return bad;
  const sorted = [...values].sort((x, y) => x - y);
  let sum = 0;
  for (const v of sorted) sum += v;
  const n = sorted.length;
  return ok({ n, min: sorted[0]!, q1: quantile(sorted, 0.25), median: quantile(sorted, 0.5), q3: quantile(sorted, 0.75), max: sorted[n - 1]!, mean: sum / n });
}

export interface Histogram {
  n: number;
  /** bins + 1 edges from the smallest value to the largest. */
  edges: number[];
  /** counts[i] values fall in [edges[i], edges[i + 1]); the last bin also holds the largest value. */
  counts: number[];
}

/** Equal-width bins between the smallest and largest value. When every value is the same, one bin holds them all. */
export function histogram(values: readonly number[], bins: number): Result<Histogram> {
  const bad = checkValues(values);
  if (bad) return bad;
  if (!isCount(bins) || bins === 0) return fail('not_a_count', `bins = ${bins} is not a whole number of one or more`);
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === max) return ok({ n: values.length, edges: [min, max], counts: [values.length] });
  const width = (max - min) / bins;
  const edges = Array.from({ length: bins + 1 }, (_, i) => (i === bins ? max : min + i * width));
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) {
    let i = Math.min(bins - 1, Math.floor((v - min) / width));
    // Division can land a value one bin off its edge; the edges are the contract.
    if (v < edges[i]!) i--;
    else if (i < bins - 1 && v >= edges[i + 1]!) i++;
    counts[i]!++;
  }
  return ok({ n: values.length, edges, counts });
}

export interface FirstRescue {
  /** All runs given. */
  n: number;
  /** Runs with no rescue. They are not in the summary. */
  never: number;
  /** Seconds to the first rescue, over rescued runs only. */
  summary: Result<Summary>;
}

/** Time to first rescue per model: `times[i]` is the second the first takeover began in run i, or null when nobody took over. */
export function firstRescueTimes(times: readonly (number | null)[]): Result<FirstRescue> {
  if (times.length === 0) return fail('no_runs', 'there are no runs');
  const rescued = times.filter((t): t is number => t !== null);
  const at = rescued.findIndex((t) => !Number.isFinite(t) || t < 0);
  if (at >= 0) return fail('out_of_range', `a time to first rescue of ${rescued[at]} is not a time of zero or more`);
  return ok({ n: times.length, never: times.length - rescued.length, summary: rescued.length > 0 ? summarize(rescued) : fail('no_runs', 'no run was rescued') });
}
