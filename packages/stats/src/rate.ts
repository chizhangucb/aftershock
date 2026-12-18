import { checkPart, fail, isCount, ok, type Result } from './result';

/** The prototype's constant for a 95 percent range (SPEC A.6). Every range in the library defaults to it. */
export const Z95 = 1.96;

/** k of n with its Wilson score range, all as fractions of 1. */
export interface Rate {
  k: number;
  n: number;
  rate: number;
  low: number;
  high: number;
  z: number;
}

function checkZ(z: number) {
  return Number.isFinite(z) && z > 0 ? null : fail('out_of_range', `z = ${z} is not a positive number`);
}

/** Wilson bounds for a mean of n values in [0, 1]. The mean of a pass or fail count is k / n. */
export function wilsonBounds(mean: number, n: number, z: number): { low: number; high: number } {
  const zz = z * z;
  const denominator = 1 + zz / n;
  const centre = (mean + zz / (2 * n)) / denominator;
  const half = (z * Math.sqrt((mean * (1 - mean)) / n + zz / (4 * n * n))) / denominator;
  // The exact bound at 0 of n is 0 and at n of n is 1; the formula lands a rounding error away.
  return { low: mean === 0 ? 0 : Math.max(0, centre - half), high: mean === 1 ? 1 : Math.min(1, centre + half) };
}

/** The share k of n with its Wilson score range. */
export function wilson(k: number, n: number, z: number = Z95): Result<Rate> {
  const bad = checkPart(k, n, 'rate') ?? checkZ(z);
  if (bad) return bad;
  return ok({ k, n, rate: k / n, ...wilsonBounds(k / n, n, z), z });
}

/** Counts of runs by outcome (SPEC B15), plus how many of them had a person take over at least once. */
export interface OutcomeCounts {
  autonomous: number;
  helped: number;
  failed: number;
  /** Stopped for a reason that says nothing about the model. Left out of every rate and echoed. */
  aborted?: number;
  /** Runs with at least one takeover: every helped run, plus the failed runs a person tried to rescue. */
  intervened: number;
}

export interface OutcomeRates {
  /** autonomous + helped + failed. */
  n: number;
  aborted: number;
  autonomous: Rate;
  helped: Rate;
  failed: Rate;
  /** Finished the task with or without help. */
  completed: Rate;
  /** Also called the rescue rate. */
  intervention: Rate;
}

/** The three outcome rates and the intervention rate, each k of n with its own range. */
export function outcomeRates(counts: OutcomeCounts, z: number = Z95): Result<OutcomeRates> {
  const { autonomous, helped, failed, aborted = 0, intervened } = counts;
  for (const [name, value] of Object.entries({ autonomous, helped, failed, aborted, intervened })) {
    if (!isCount(value)) return fail('not_a_count', `${name}: ${value} is not a whole number of zero or more`);
  }
  const n = autonomous + helped + failed;
  if (n === 0) return fail('no_runs', aborted > 0 ? 'every run was aborted' : 'there are no runs');
  if (intervened < helped) return fail('out_of_range', `intervened (${intervened}) is less than helped (${helped}): a helped run had a takeover`);
  if (intervened > helped + failed) return fail('exceeds_total', `intervened (${intervened}) is more than helped plus failed (${helped + failed}): an autonomous success has no takeover`);
  const zBad = checkZ(z);
  if (zBad) return zBad;
  const rate = (k: number): Rate => ({ k, n, rate: k / n, ...wilsonBounds(k / n, n, z), z });
  return ok({ n, aborted, autonomous: rate(autonomous), helped: rate(helped), failed: rate(failed), completed: rate(autonomous + helped), intervention: rate(intervened) });
}

/** Human seconds spent driving per autonomous success (SPEC B16). */
export function humanSecondsPerAutonomousSuccess(input: { humanSeconds: number; autonomousSuccesses: number }): Result<{ humanSeconds: number; autonomousSuccesses: number; secondsPerSuccess: number }> {
  const { humanSeconds, autonomousSuccesses } = input;
  if (!Number.isFinite(humanSeconds) || humanSeconds < 0) return fail('out_of_range', `humanSeconds = ${humanSeconds} is not a time of zero or more`);
  if (!isCount(autonomousSuccesses)) return fail('not_a_count', `autonomousSuccesses: ${autonomousSuccesses} is not a whole number of zero or more`);
  if (autonomousSuccesses === 0) return fail('no_runs', 'there is no autonomous success to divide by');
  return ok({ humanSeconds, autonomousSuccesses, secondsPerSuccess: humanSeconds / autonomousSuccesses });
}
