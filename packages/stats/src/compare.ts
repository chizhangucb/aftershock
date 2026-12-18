import { Z95, wilson, type Rate } from './rate';
import { checkPart, fail, isCount, ok, type Failure, type Result } from './result';
import { logBeta, logFactorial, normalQuantile, xlogy } from './special';

export interface Counts {
  /** Runs that count as a success for this comparison, for example autonomous successes. */
  k: number;
  n: number;
}

export interface Interval {
  estimate: number;
  low: number;
  high: number;
}

/** Newcombe's hybrid score range for rate(b) - rate(a), built from the two Wilson ranges. */
export function differenceInterval(a: Rate, b: Rate): Interval {
  const estimate = b.rate - a.rate;
  return {
    estimate,
    low: Math.max(-1, estimate - Math.hypot(b.rate - b.low, a.high - a.rate)),
    high: Math.min(1, estimate + Math.hypot(b.high - b.rate, a.rate - a.low)),
  };
}

/**
 * P(rate of B > rate of A) when each rate starts from a uniform prior, so the posteriors are Beta(k + 1, n - k + 1).
 * The closed sum for whole-number Beta parameters (Evan Miller, "Formulas for Bayesian A/B Testing").
 */
export function probabilityBBeatsA(a: Counts, b: Counts): Result<number> {
  const bad = checkPart(a.k, a.n, 'A') ?? checkPart(b.k, b.n, 'B');
  if (bad) return bad;
  const alphaA = a.k + 1;
  const betaA = a.n - a.k + 1;
  const betaB = b.n - b.k + 1;
  const base = logBeta(alphaA, betaA);
  let total = 0;
  for (let i = 0; i <= b.k; i++) {
    total += Math.exp(logBeta(alphaA + i, betaA + betaB) - Math.log(betaB + i) - logBeta(1 + i, betaB) - base);
  }
  return ok(Math.min(1, Math.max(0, total)));
}

/** Fisher's exact test, two-sided: the total probability of every table with these margins that is no more likely than the one seen. */
export function fisherExact(a: Counts, b: Counts): Result<number> {
  const bad = checkPart(a.k, a.n, 'A') ?? checkPart(b.k, b.n, 'B');
  if (bad) return bad;
  const successes = a.k + b.k;
  const total = a.n + b.n;
  const norm = logFactorial(a.n) + logFactorial(b.n) + logFactorial(successes) + logFactorial(total - successes) - logFactorial(total);
  const logP = (x: number) => norm - logFactorial(x) - logFactorial(a.n - x) - logFactorial(successes - x) - logFactorial(b.n - successes + x);
  // scipy's tolerance: tables as likely as the observed one up to rounding count as "no more likely".
  const cut = logP(a.k) + 1e-7;
  let p = 0;
  for (let x = Math.max(0, successes - b.n); x <= Math.min(a.n, successes); x++) {
    const lp = logP(x);
    if (lp <= cut) p += Math.exp(lp);
  }
  return ok(Math.min(1, p));
}

export interface RunsNeeded {
  rateA: number;
  rateB: number;
  power: number;
  z: number;
  /** Runs per model for a single planned test, rounded up. */
  perModel: number;
  /** The same number before rounding. */
  exact: number;
}

/**
 * Runs per model so that a single two-sided test at the level of z finds a true gap of rateA against rateB with the given power.
 * The usual normal approximation for two proportions: pooled variance under "no difference", separate variances under the gap, no continuity correction.
 */
export function runsNeeded(input: { rateA: number; rateB: number; power?: number; z?: number }): Result<RunsNeeded> {
  const { rateA, rateB, power = 0.8, z = Z95 } = input;
  for (const [name, value] of [['rateA', rateA], ['rateB', rateB]] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1) return fail('out_of_range', `${name} = ${value} is not between 0 and 1`);
  }
  if (!Number.isFinite(power) || power <= 0 || power >= 1) return fail('out_of_range', `power = ${power} is not strictly between 0 and 1`);
  if (!Number.isFinite(z) || z <= 0) return fail('out_of_range', `z = ${z} is not a positive number`);
  if (rateA === rateB) return fail('no_difference', 'the two rates are equal, so no number of runs separates them');
  const pooled = (rateA + rateB) / 2;
  const root = z * Math.sqrt(2 * pooled * (1 - pooled)) + normalQuantile(power) * Math.sqrt(rateA * (1 - rateA) + rateB * (1 - rateB));
  const exact = (root / (rateA - rateB)) ** 2;
  // A power below one half can make the two terms cancel; one run per model is the floor of any design.
  return ok({ rateA, rateB, power, z, perModel: Math.max(1, Math.ceil(exact)), exact });
}

export interface Evidence {
  /** ln of the evidence factor. Use it when the factor itself overflows. */
  logE: number;
  /** How many times more likely the runs are under "the models differ" than under "they are the same". Capped at the largest double. */
  eValue: number;
  /** A winner is called at 1 / alpha. */
  threshold: number;
  alpha: number;
  decided: boolean;
}

function evidence(logE: number, alpha: number): Evidence {
  const threshold = 1 / alpha;
  return { logE, eValue: Math.min(Number.MAX_VALUE, Math.exp(logE)), threshold, alpha, decided: logE >= Math.log(threshold) };
}

function checkAlpha(alpha: number): Failure | null {
  return Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? null : fail('out_of_range', `alpha = ${alpha} is not strictly between 0 and 1`);
}

/**
 * Evidence that two models' rates differ, valid however often it is checked while runs come in.
 * Numerator: the likelihood averaged over a uniform prior on each rate. Denominator: the best single shared rate.
 * By Ville's inequality the chance it ever reaches 1 / alpha when the rates are equal is at most alpha.
 */
export function sequentialEvidence(a: Counts, b: Counts, alpha = 0.05): Result<Evidence> {
  const bad = checkPart(a.k, a.n, 'A') ?? checkPart(b.k, b.n, 'B') ?? checkAlpha(alpha);
  if (bad) return bad;
  const successes = a.k + b.k;
  const total = a.n + b.n;
  const shared = successes / total;
  const different = logBeta(a.k + 1, a.n - a.k + 1) + logBeta(b.k + 1, b.n - b.k + 1);
  const same = xlogy(successes, shared) + xlogy(total - successes, 1 - shared);
  return ok(evidence(different - same, alpha));
}

export type Verdict = 'a_better' | 'b_better' | 'not_clear';

export interface CompareOptions {
  z?: number;
  power?: number;
  alpha?: number;
}

export interface Comparison {
  a: Rate;
  b: Rate;
  /** rate(B) - rate(A) with Newcombe's range. */
  difference: Interval;
  probabilityBBeatsA: number;
  /** Fisher exact, two-sided. Honest for one look at a number of runs fixed in advance, not for repeated looks. */
  fisherP: number;
  /** Runs per model a planned test would need if the true rates were the ones seen, and how many more that is for each model. */
  runsNeeded: Result<RunsNeeded & { moreForA: number; moreForB: number }>;
  evidence: Evidence;
  /** From the evidence rule alone, so it stays honest when the user looks after every run. */
  verdict: Verdict;
}

/** Everything the compare view prints for two model runs. */
export function compare(a: Counts, b: Counts, options: CompareOptions = {}): Result<Comparison> {
  const { z = Z95, power = 0.8, alpha = 0.05 } = options;
  const rateA = wilson(a.k, a.n, z);
  if (!rateA.ok) return rateA;
  const rateB = wilson(b.k, b.n, z);
  if (!rateB.ok) return rateB;
  const seen = sequentialEvidence(a, b, alpha);
  if (!seen.ok) return seen;
  const beats = probabilityBBeatsA(a, b);
  const fisher = fisherExact(a, b);
  if (!beats.ok) return beats;
  if (!fisher.ok) return fisher;
  const planned = runsNeeded({ rateA: rateA.value.rate, rateB: rateB.value.rate, power, z });
  if (!planned.ok && planned.reason !== 'no_difference') return planned;
  const more = (n: number, perModel: number) => (seen.value.decided ? 0 : Math.max(0, perModel - n));
  return ok({
    a: rateA.value,
    b: rateB.value,
    difference: differenceInterval(rateA.value, rateB.value),
    probabilityBBeatsA: beats.value,
    fisherP: fisher.value,
    runsNeeded: planned.ok ? ok({ ...planned.value, moreForA: more(a.n, planned.value.perModel), moreForB: more(b.n, planned.value.perModel) }) : planned,
    evidence: seen.value,
    verdict: !seen.value.decided ? 'not_clear' : rateB.value.rate > rateA.value.rate ? 'b_better' : 'a_better',
  });
}

/** One A/B session (SPEC B14): pairs of runs on the same reset, counted by which model succeeded. */
export interface PairedCounts {
  both: number;
  onlyA: number;
  onlyB: number;
  neither: number;
}

export interface PairedComparison {
  pairs: number;
  /** Pairs where exactly one model succeeded. Only these carry evidence about which model is better. */
  discordant: number;
  a: Rate;
  b: Rate;
  /** Exact McNemar test, two-sided: a binomial test of onlyA against onlyB at one half. */
  mcnemarP: number;
  evidence: Evidence;
  verdict: Verdict;
}

/**
 * Paired comparison with a stopping rule. Among discordant pairs "no difference" means A wins half of them,
 * so the evidence is the likelihood averaged over a uniform prior on A's share, against the likelihood at one half.
 */
export function comparePaired(counts: PairedCounts, options: { z?: number; alpha?: number } = {}): Result<PairedComparison> {
  const { z = Z95, alpha = 0.05 } = options;
  const { both, onlyA, onlyB, neither } = counts;
  for (const [name, value] of Object.entries({ both, onlyA, onlyB, neither })) {
    if (!isCount(value)) return fail('not_a_count', `${name}: ${value} is not a whole number of zero or more`);
  }
  const pairs = both + onlyA + onlyB + neither;
  const rateA = wilson(both + onlyA, pairs, z);
  if (!rateA.ok) return rateA;
  const rateB = wilson(both + onlyB, pairs, z);
  if (!rateB.ok) return rateB;
  const alphaBad = checkAlpha(alpha);
  if (alphaBad) return alphaBad;
  const discordant = onlyA + onlyB;
  const fewer = Math.min(onlyA, onlyB);
  let tail = 0;
  for (let x = 0; x <= fewer; x++) tail += Math.exp(logFactorial(discordant) - logFactorial(x) - logFactorial(discordant - x) - discordant * Math.LN2);
  const seen = evidence(discordant * Math.LN2 + logBeta(onlyA + 1, onlyB + 1), alpha);
  return ok({
    pairs,
    discordant,
    a: rateA.value,
    b: rateB.value,
    mcnemarP: onlyA === onlyB ? 1 : Math.min(1, 2 * tail),
    evidence: seen,
    verdict: !seen.decided ? 'not_clear' : onlyB > onlyA ? 'b_better' : 'a_better',
  });
}
