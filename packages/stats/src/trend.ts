import { differenceInterval, type Interval } from './compare';
import { Z95, wilson, type Rate } from './rate';
import { fail, ok, type Result } from './result';
import { normalTwoSidedP } from './special';

/** One model version (round): how many of its n runs needed a rescue. Rounds are in training order, oldest first. */
export interface Round {
  rescued: number;
  n: number;
}

export interface RescueTrend {
  rounds: Rate[];
  /** Rescue rate of the last round minus the first, with Newcombe's range. Negative means fewer rescues. */
  change: Interval;
  /** Cochran-Armitage test for a steady rise or fall across rounds, scored 1, 2, 3 and so on. */
  trend: Result<{ z: number; p: number }>;
  /** `falling` or `rising` only when the trend test's p is below alpha. */
  direction: 'falling' | 'rising' | 'not_clear';
  alpha: number;
}

/** Rescue rate per round and whether it moves across rounds, which is how a team sees corrections paying off. */
export function rescueTrend(rounds: readonly Round[], options: { z?: number; alpha?: number } = {}): Result<RescueTrend> {
  const { z = Z95, alpha = 0.05 } = options;
  if (rounds.length < 2) return fail('too_short', `a trend needs two rounds or more, got ${rounds.length}`);
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) return fail('out_of_range', `alpha = ${alpha} is not strictly between 0 and 1`);
  const rates: Rate[] = [];
  for (const [i, round] of rounds.entries()) {
    const rate = wilson(round.rescued, round.n, z);
    if (!rate.ok) return { ...rate, detail: `round ${i + 1}: ${rate.detail}` };
    rates.push(rate.value);
  }
  let total = 0;
  let rescued = 0;
  for (const r of rates) {
    total += r.n;
    rescued += r.k;
  }
  const pooled = rescued / total;
  let statistic = 0;
  let sumScore = 0;
  let sumScoreSquared = 0;
  for (const [i, r] of rates.entries()) {
    const score = i + 1;
    statistic += score * (r.k - r.n * pooled);
    sumScore += r.n * score;
    sumScoreSquared += r.n * score * score;
  }
  const variance = pooled * (1 - pooled) * (sumScoreSquared - (sumScore * sumScore) / total);
  const trend: RescueTrend['trend'] =
    variance > 0
      ? ok({ z: statistic / Math.sqrt(variance), p: Math.min(1, normalTwoSidedP(statistic / Math.sqrt(variance))) })
      : fail('no_variation', rescued === 0 ? 'no run was rescued in any round' : 'every run was rescued in every round');
  const direction = !trend.ok || trend.value.p >= alpha ? 'not_clear' : trend.value.z < 0 ? 'falling' : 'rising';
  return ok({ rounds: rates, change: differenceInterval(rates[0]!, rates[rates.length - 1]!), trend, direction, alpha });
}
