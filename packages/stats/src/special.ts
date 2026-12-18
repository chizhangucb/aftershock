const TABLE_SIZE = 1024;
const LOG_FACTORIALS = new Float64Array(TABLE_SIZE + 1);
for (let i = 2; i <= TABLE_SIZE; i++) LOG_FACTORIALS[i] = LOG_FACTORIALS[i - 1]! + Math.log(i);

const HALF_LOG_TWO_PI = 0.5 * Math.log(2 * Math.PI);

/** ln(n!) for a whole number n of zero or more. A summed table up to 1024, the Stirling series above it (error below 1e-25 there). */
export function logFactorial(n: number): number {
  if (n <= TABLE_SIZE) return LOG_FACTORIALS[n]!;
  const inv = 1 / n;
  const inv2 = inv * inv;
  return n * Math.log(n) - n + 0.5 * Math.log(n) + HALF_LOG_TWO_PI + inv * (1 / 12 - inv2 * (1 / 360 - inv2 * (1 / 1260 - inv2 / 1680)));
}

/** ln B(a, b) for whole numbers a and b of one or more. */
export const logBeta = (a: number, b: number) => logFactorial(a - 1) + logFactorial(b - 1) - logFactorial(a + b - 1);

/** x ln(y) with the limit 0 at x = 0, so a rate of exactly 0 or 1 does not turn a likelihood into NaN. */
export const xlogy = (x: number, y: number) => (x === 0 ? 0 : x * Math.log(y));

const SQRT_TWO_PI = Math.sqrt(2 * Math.PI);

/**
 * P(Z > |x|) for a standard normal Z. Near the centre, one half minus the density times the series
 * x + x^3/3 + x^5/(3*5) + ...; in the tail, the density over the continued fraction x + 1/(x + 2/(x + 3/...)).
 * Both are exact expansions, so there are no fitted constants to trust.
 */
function upperTailAbs(x: number): number {
  const a = Math.abs(x);
  if (a > 39) return 0;
  const density = Math.exp((-a * a) / 2) / SQRT_TWO_PI;
  if (a < 2.5) {
    let term = a;
    let sum = a;
    for (let k = 1; term > sum * 1e-17; k++) {
      term *= (a * a) / (2 * k + 1);
      sum += term;
    }
    return 0.5 - density * sum;
  }
  let fraction = a;
  for (let k = 150; k >= 1; k--) fraction = a + k / fraction;
  return density / fraction;
}

/** P(Z <= x) for a standard normal Z. */
export const normalCdf = (x: number) => (x > 0 ? 1 - upperTailAbs(x) : upperTailAbs(x));

/** P(|Z| >= |x|): the two-sided p value of a z statistic. Kept apart from the cdf so a far tail is not lost to 1 - (1 - p). */
export const normalTwoSidedP = (x: number) => 2 * upperTailAbs(x);

const A = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239] as const;
const B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1] as const;
const C = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783] as const;
const D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416] as const;

function acklam(p: number): number {
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5]) / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q) / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1);
}

/**
 * The x with P(Z <= x) = p, for 0 < p < 1. Acklam's rational start (about 1e-9), then Halley steps against the cdf above.
 * The upper half is solved as the mirror of the lower half, where the tail probability keeps its digits.
 */
export function normalQuantile(p: number): number {
  if (p > 0.5) return -normalQuantile(1 - p);
  let x = acklam(p);
  for (let i = 0; i < 2; i++) {
    const err = upperTailAbs(x) - p;
    const u = err * SQRT_TWO_PI * Math.exp((x * x) / 2);
    x -= u / (1 + (x * u) / 2);
  }
  return x;
}
