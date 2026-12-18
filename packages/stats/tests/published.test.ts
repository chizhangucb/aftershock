import { describe, expect, it } from 'vitest';
import { compare, fisherExact, firstRescueTimes, humanSecondsPerAutonomousSuccess, outcomeRates, runsNeeded, smoothness, wilson, type Result } from '../src';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
  return result.value;
}

const percent = (x: number) => Math.round(x * 1000) / 10;

describe('numbers the spec publishes', () => {
  it.each([
    // SPEC B6: "16 of 20 gives 58.4 to 91.9 percent". The rest: RESEARCH 1.4, the prototype's own packs.
    [16, 20, 58.4, 91.9],
    [31, 40, 62.5, 87.7],
    [17, 20, 64.0, 94.8],
    [10, 20, 29.9, 70.1],
    [14, 20, 48.1, 85.5],
  ])('Wilson range of %i of %i is %f to %f percent', (k, n, low, high) => {
    const rate = value(wilson(k, n));
    expect([percent(rate.low), percent(rate.high)]).toEqual([low, high]);
  });

  it('gives the prototype the same range for every count up to 60 runs', () => {
    // reference/prototype/index.html, function wilson(k, n), z = 1.96.
    const prototype = (k: number, n: number) => {
      const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
      return [c - h, c + h];
    };
    for (let n = 1; n <= 60; n++) {
      for (let k = 0; k <= n; k++) {
        const rate = value(wilson(k, n));
        const [low, high] = prototype(k, n);
        expect(Math.abs(rate.low - low!)).toBeLessThan(1e-15);
        expect(Math.abs(rate.high - high!)).toBeLessThan(1e-15);
      }
    }
  });

  it.each([
    // SPEC B6.
    [{ k: 31, n: 40 }, { k: 17, n: 20 }, 0.7337],
    [{ k: 31, n: 40 }, { k: 10, n: 20 }, 0.0417],
  ])('Fisher exact p for %o against %o is %f', (a, b, p) => {
    expect(value(fisherExact(a, b))).toBeCloseTo(p, 4);
  });

  it.each([
    // Runs per arm at 80 percent power.
    [0.5, 0.8, 39],
    [0.6, 0.8, 82],
    [0.7, 0.8, 294],
    [0.78, 0.85, 482],
    [0.7, 0.9, 62],
    // SPEC section I: 31 of 40 against 85 percent.
    [0.775, 0.85, 424],
  ])('%f against %f needs %i runs per model', (rateA, rateB, runs) => {
    expect(value(runsNeeded({ rateA, rateB })).perModel).toBe(runs);
  });

  it('calls the prototype\'s 78 against 85 percent "not clear" and says how many more runs each model needs', () => {
    const result = value(compare({ k: 31, n: 40 }, { k: 17, n: 20 }));
    expect(result.verdict).toBe('not_clear');
    expect(value(result.runsNeeded)).toMatchObject({ perModel: 424, moreForA: 384, moreForB: 404 });
    expect(result.difference.low).toBeLessThan(0);
    expect(result.difference.high).toBeGreaterThan(0);
  });

  it('calls a winner when the gap is plain, and asks for no more runs', () => {
    const result = value(compare({ k: 5, n: 30 }, { k: 22, n: 30 }));
    expect(result.verdict).toBe('b_better');
    expect(value(result.runsNeeded)).toMatchObject({ moreForA: 0, moreForB: 0 });
    expect(value(compare({ k: 22, n: 30 }, { k: 5, n: 30 })).verdict).toBe('a_better');
  });
});

describe('three outcomes (SPEC B15)', () => {
  it('reports each outcome and the intervention rate as k of n with its own range, and leaves aborted runs out', () => {
    const rates = value(outcomeRates({ autonomous: 31, helped: 6, failed: 3, aborted: 2, intervened: 9 }));
    expect(rates).toMatchObject({ n: 40, aborted: 2 });
    expect(rates.autonomous).toMatchObject({ k: 31, n: 40, rate: 0.775 });
    expect([percent(rates.autonomous.low), percent(rates.autonomous.high)]).toEqual([62.5, 87.7]);
    expect(rates.helped).toMatchObject({ k: 6, n: 40, rate: 0.15 });
    expect(rates.failed).toMatchObject({ k: 3, n: 40, rate: 0.075 });
    expect(rates.completed).toMatchObject({ k: 37, n: 40, rate: 0.925 });
    expect(rates.intervention).toMatchObject({ k: 9, n: 40, rate: 0.225 });
    // Wilson is symmetric: 9 of 40 is the mirror of 31 of 40.
    expect([percent(rates.intervention.low), percent(rates.intervention.high)]).toEqual([12.3, 37.5]);
  });

  it('the prototype pack, where every rescued run failed, has no helped run', () => {
    const rates = value(outcomeRates({ autonomous: 31, helped: 0, failed: 9, intervened: 9 }));
    expect(rates.helped).toMatchObject({ k: 0, n: 40, rate: 0, low: 0 });
    expect(rates.intervention.k).toBe(9);
  });
});

describe('human time and first rescue', () => {
  it('human seconds per autonomous success', () => {
    // The prototype pack: 3,119 rescue frames at 30 fps over 31 autonomous successes.
    const cost = value(humanSecondsPerAutonomousSuccess({ humanSeconds: 3119 / 30, autonomousSuccesses: 31 }));
    expect(cost.secondsPerSuccess).toBeCloseTo(3.3538, 4);
    expect(cost).toMatchObject({ autonomousSuccesses: 31 });
  });

  it('summarises time to first rescue over rescued runs and counts the rest', () => {
    const first = value(firstRescueTimes([null, 14.3, null, 9.1, 20.5, null]));
    expect(first).toMatchObject({ n: 6, never: 3 });
    expect(value(first.summary)).toMatchObject({ n: 3, min: 9.1, median: 14.3, max: 20.5 });
    expect(value(firstRescueTimes([null, null]))).toMatchObject({ n: 2, never: 2, summary: { ok: false, reason: 'no_runs' } });
  });
});

describe('smoothness', () => {
  it('a minimum-jerk reach scores -ln(720 / 1.875^2), its closed form', () => {
    const frames = 2001;
    const positions = Array.from({ length: frames }, (_, i) => {
      const t = i / (frames - 1);
      return [10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5];
    });
    expect(value(smoothness({ positions, fps: frames - 1 })).ldlj).toBeCloseTo(-5.322, 2);
  });

  it('scores a shaky reach lower than a clean one', () => {
    const clean = Array.from({ length: 61 }, (_, i) => [Math.sin((i / 60) * 2.2)]);
    const shaky = clean.map(([x], i) => [x! + (i % 2 === 0 ? 0.003 : -0.003)]);
    expect(value(smoothness({ positions: shaky, fps: 30 })).ldlj).toBeLessThan(value(smoothness({ positions: clean, fps: 30 })).ldlj - 5);
  });
});
