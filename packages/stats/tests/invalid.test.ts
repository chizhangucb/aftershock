import { describe, expect, it } from 'vitest';
import {
  abSchedule, compare, comparePaired, fisherExact, firstRescueTimes, funnel, histogram, humanSecondsPerAutonomousSuccess, outcomeRates, probabilityBBeatsA,
  progressScore, rescueTrend, runsNeeded, sequentialEvidence, smoothness, summarize, wilson, type Reason, type Result,
} from '../src';

const cases: [string, () => Result<unknown>, Reason][] = [
  ['wilson: negative successes', () => wilson(-1, 20), 'not_a_count'],
  ['wilson: fractional successes', () => wilson(2.5, 20), 'not_a_count'],
  ['wilson: NaN total', () => wilson(1, NaN), 'not_a_count'],
  ['wilson: infinite total', () => wilson(1, Infinity), 'not_a_count'],
  ['wilson: more successes than runs', () => wilson(21, 20), 'exceeds_total'],
  ['wilson: no runs', () => wilson(0, 0), 'no_runs'],
  ['wilson: z of zero', () => wilson(1, 2, 0), 'out_of_range'],
  ['wilson: NaN z', () => wilson(1, 2, NaN), 'out_of_range'],
  ['outcomeRates: negative count', () => outcomeRates({ autonomous: -1, helped: 0, failed: 1, intervened: 0 }), 'not_a_count'],
  ['outcomeRates: no runs', () => outcomeRates({ autonomous: 0, helped: 0, failed: 0, intervened: 0 }), 'no_runs'],
  ['outcomeRates: only aborted runs', () => outcomeRates({ autonomous: 0, helped: 0, failed: 0, aborted: 4, intervened: 0 }), 'no_runs'],
  ['outcomeRates: fewer takeovers than helped runs', () => outcomeRates({ autonomous: 5, helped: 3, failed: 1, intervened: 2 }), 'out_of_range'],
  ['outcomeRates: takeover on an autonomous success', () => outcomeRates({ autonomous: 5, helped: 3, failed: 1, intervened: 5 }), 'exceeds_total'],
  ['humanSeconds: no autonomous success', () => humanSecondsPerAutonomousSuccess({ humanSeconds: 12, autonomousSuccesses: 0 }), 'no_runs'],
  ['humanSeconds: negative time', () => humanSecondsPerAutonomousSuccess({ humanSeconds: -1, autonomousSuccesses: 3 }), 'out_of_range'],
  ['compare: A has no runs', () => compare({ k: 0, n: 0 }, { k: 3, n: 5 }), 'no_runs'],
  ['compare: B has no runs', () => compare({ k: 3, n: 5 }, { k: 0, n: 0 }), 'no_runs'],
  ['compare: B has more successes than runs', () => compare({ k: 3, n: 5 }, { k: 6, n: 5 }), 'exceeds_total'],
  ['compare: negative count', () => compare({ k: -3, n: 5 }, { k: 2, n: 5 }), 'not_a_count'],
  ['compare: alpha of 1', () => compare({ k: 3, n: 5 }, { k: 2, n: 5 }, { alpha: 1 }), 'out_of_range'],
  ['compare: power of 0', () => compare({ k: 3, n: 5 }, { k: 2, n: 5 }, { power: 0 }), 'out_of_range'],
  ['fisherExact: more successes than runs', () => fisherExact({ k: 9, n: 5 }, { k: 2, n: 5 }), 'exceeds_total'],
  ['probabilityBBeatsA: no runs', () => probabilityBBeatsA({ k: 0, n: 0 }, { k: 2, n: 5 }), 'no_runs'],
  ['sequentialEvidence: alpha of 0', () => sequentialEvidence({ k: 1, n: 5 }, { k: 2, n: 5 }, 0), 'out_of_range'],
  ['runsNeeded: equal rates', () => runsNeeded({ rateA: 0.8, rateB: 0.8 }), 'no_difference'],
  ['runsNeeded: rate above 1', () => runsNeeded({ rateA: 1.2, rateB: 0.8 }), 'out_of_range'],
  ['runsNeeded: NaN rate', () => runsNeeded({ rateA: NaN, rateB: 0.8 }), 'out_of_range'],
  ['runsNeeded: power of 1', () => runsNeeded({ rateA: 0.5, rateB: 0.8, power: 1 }), 'out_of_range'],
  ['comparePaired: no pairs', () => comparePaired({ both: 0, onlyA: 0, onlyB: 0, neither: 0 }), 'no_runs'],
  ['comparePaired: fractional count', () => comparePaired({ both: 1, onlyA: 0.5, onlyB: 0, neither: 0 }), 'not_a_count'],
  ['progressScore: no runs', () => progressScore({ subtasks: 4, completed: [] }), 'no_runs'],
  ['progressScore: no subtasks', () => progressScore({ subtasks: 0, completed: [0] }), 'not_a_count'],
  ['progressScore: more completed than exist', () => progressScore({ subtasks: 4, completed: [2, 5] }), 'exceeds_total'],
  ['progressScore: negative progress', () => progressScore({ subtasks: 4, completed: [2, -1] }), 'not_a_count'],
  ['funnel: no runs', () => funnel({ subtasks: 4, completed: [] }), 'no_runs'],
  ['funnel: more completed than exist', () => funnel({ subtasks: 2, completed: [3] }), 'exceeds_total'],
  ['rescueTrend: one round', () => rescueTrend([{ rescued: 3, n: 20 }]), 'too_short'],
  ['rescueTrend: a round with no runs', () => rescueTrend([{ rescued: 3, n: 20 }, { rescued: 0, n: 0 }]), 'no_runs'],
  ['rescueTrend: more rescues than runs', () => rescueTrend([{ rescued: 30, n: 20 }, { rescued: 1, n: 20 }]), 'exceeds_total'],
  ['summarize: no values', () => summarize([]), 'no_runs'],
  ['summarize: NaN value', () => summarize([1, NaN]), 'out_of_range'],
  ['histogram: no bins', () => histogram([1, 2], 0), 'not_a_count'],
  ['histogram: infinite value', () => histogram([1, Infinity], 3), 'out_of_range'],
  ['firstRescueTimes: no runs', () => firstRescueTimes([]), 'no_runs'],
  ['firstRescueTimes: negative time', () => firstRescueTimes([3, -1]), 'out_of_range'],
  ['smoothness: three frames', () => smoothness({ positions: [[0], [1], [2]], fps: 30 }), 'too_short'],
  ['smoothness: arm never moved', () => smoothness({ positions: [[1, 2], [1, 2], [1, 2], [1, 2]], fps: 30 }), 'no_movement'],
  ['smoothness: constant speed', () => smoothness({ positions: [[0], [1], [2], [3], [4]], fps: 30 }), 'no_variation'],
  ['smoothness: ragged frames', () => smoothness({ positions: [[0, 0], [1], [2, 0], [3, 0]], fps: 30 }), 'out_of_range'],
  ['smoothness: NaN position', () => smoothness({ positions: [[0], [NaN], [2], [3]], fps: 30 }), 'out_of_range'],
  ['smoothness: fps of zero', () => smoothness({ positions: [[0], [1], [3], [2]], fps: 0 }), 'out_of_range'],
  ['abSchedule: no pairs', () => abSchedule({ seed: 1, pairs: 0 }), 'no_runs'],
  ['abSchedule: fractional seed', () => abSchedule({ seed: 1.5, pairs: 4 }), 'out_of_range'],
  ['abSchedule: seed past 32 bits', () => abSchedule({ seed: 2 ** 32, pairs: 4 }), 'out_of_range'],
  ['abSchedule: negative pairs', () => abSchedule({ seed: 1, pairs: -4 }), 'not_a_count'],
];

describe('invalid input is a typed reason, never a NaN or a throw', () => {
  it.each(cases)('%s', (_name, run, reason) => {
    const result = run();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(reason);
      expect(result.detail.length).toBeGreaterThan(0);
    }
  });

  it('a comparison with equal rates still returns, with "runs needed" marked as having no answer', () => {
    const result = compare({ k: 8, n: 10 }, { k: 16, n: 20 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.runsNeeded).toMatchObject({ ok: false, reason: 'no_difference' });
      expect(result.value.verdict).toBe('not_clear');
      expect(result.value.probabilityBBeatsA).toBeGreaterThan(0.4);
    }
  });

  it('a trend where nobody was ever rescued returns the rounds and marks the test as having no answer', () => {
    const result = rescueTrend([{ rescued: 0, n: 20 }, { rescued: 0, n: 20 }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.trend).toMatchObject({ ok: false, reason: 'no_variation' });
      expect(result.value.direction).toBe('not_clear');
      expect(result.value.rounds).toHaveLength(2);
    }
  });
});
