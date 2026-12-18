/** Why a statistic has no value. The UI turns each one into a sentence; none of them is a NaN. */
export type Reason =
  /** A count is not a whole number of zero or more. */
  | 'not_a_count'
  /** A part is larger than its whole, for example 21 successes in 20 runs. */
  | 'exceeds_total'
  /** There are no runs, pairs or values to compute from. */
  | 'no_runs'
  /** A number is not finite, or is outside the range the function accepts. */
  | 'out_of_range'
  /** The two rates are equal, so no number of runs would separate them. */
  | 'no_difference'
  /** Every run has the same outcome, so a trend has nothing to measure. */
  | 'no_variation'
  /** The series is too short: a trend needs two rounds, a jerk measure needs four frames. */
  | 'too_short'
  /** The arm never moved, so smoothness is undefined. */
  | 'no_movement';

export type Failure = { ok: false; reason: Reason; detail: string };
export type Result<T> = { ok: true; value: T } | Failure;

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (reason: Reason, detail: string): Failure => ({ ok: false, reason, detail });

export const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** The first problem with k successes out of n, or null when the pair is a valid count of a non-empty set. */
export function checkPart(k: number, n: number, name: string): Failure | null {
  if (!isCount(k) || !isCount(n)) return fail('not_a_count', `${name}: ${k} of ${n} is not a pair of whole numbers of zero or more`);
  if (k > n) return fail('exceeds_total', `${name}: ${k} is more than the total ${n}`);
  if (n === 0) return fail('no_runs', `${name}: there are no runs`);
  return null;
}
