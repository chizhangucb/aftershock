import { describe, expect, it } from 'vitest';
import fixtures from '../reference/fixtures.json';
import {
  abSchedule, compare, comparePaired, differenceInterval, fisherExact, funnel, histogram, probabilityBBeatsA, progressScore, rescueTrend, runsNeeded,
  sequentialEvidence, smoothness, summarize, wilson, type Result,
} from '../src';
import { logFactorial, normalCdf, normalQuantile } from '../src/special';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
  return result.value;
}

const close = (actual: number, expected: number, tolerance = 1e-12) => expect(Math.abs(actual - expected), `${actual} against ${expected}`).toBeLessThanOrEqual(tolerance * Math.max(1, Math.abs(expected)));

describe('against scipy and statsmodels (reference/fixtures.json)', () => {
  it('the fixtures were made at the z the library defaults to', () => {
    expect(fixtures.z).toBe(1.96);
  });

  it.each(fixtures.wilson)('wilson $k of $n', ({ k, n, low, high }) => {
    const rate = value(wilson(k, n));
    close(rate.low, low);
    close(rate.high, high);
    expect(rate).toMatchObject({ k, n, rate: k / n, z: 1.96 });
  });

  describe.each(fixtures.compare)('A $a.k of $a.n against B $b.k of $b.n', (c) => {
    it('difference range (Newcombe)', () => {
      const range = differenceInterval(value(wilson(c.a.k, c.a.n)), value(wilson(c.b.k, c.b.n)));
      close(range.low, c.differenceLow);
      close(range.high, c.differenceHigh);
      close(range.estimate, c.b.k / c.b.n - c.a.k / c.a.n);
    });
    it('Fisher exact p', () => close(value(fisherExact(c.a, c.b)), c.fisherP, 1e-11));
    it('probability that B beats A', () => close(value(probabilityBBeatsA(c.a, c.b)), c.probabilityBBeatsA, 1e-10));
    it('evidence factor', () => close(value(sequentialEvidence(c.a, c.b)).logE, c.logE, 1e-9));
    it('compare returns the same numbers and echoes the counts', () => {
      const all = value(compare(c.a, c.b));
      expect(all.a).toMatchObject(c.a);
      expect(all.b).toMatchObject(c.b);
      close(all.difference.low, c.differenceLow);
      close(all.fisherP, c.fisherP, 1e-11);
      close(all.probabilityBBeatsA, c.probabilityBBeatsA, 1e-10);
      close(all.evidence.logE, c.logE, 1e-9);
      expect(all.evidence.decided).toBe(c.logE >= Math.log(20));
      if (c.runsNeededExact === null) expect(all.runsNeeded).toMatchObject({ ok: false, reason: 'no_difference' });
      else close(value(all.runsNeeded).exact, c.runsNeededExact, 1e-10);
    });
  });

  it.each(fixtures.runsNeeded)('runs needed for $rateA against $rateB at power $power', ({ rateA, rateB, power, exact }) => {
    const needed = value(runsNeeded({ rateA, rateB, power }));
    close(needed.exact, exact, 1e-10);
    expect(needed.perModel).toBe(Math.ceil(exact));
  });

  it.each(fixtures.paired)('paired: both $both, only A $onlyA, only B $onlyB, neither $neither', ({ mcnemarP, logE, ...counts }) => {
    const paired = value(comparePaired(counts));
    close(paired.mcnemarP, mcnemarP, 1e-11);
    close(paired.evidence.logE, logE, 1e-11);
    expect(paired.pairs).toBe(counts.both + counts.onlyA + counts.onlyB + counts.neither);
    expect(paired.discordant).toBe(counts.onlyA + counts.onlyB);
  });

  describe.each(fixtures.progress)('progress over $completed.length runs of $subtasks subtasks', (c) => {
    it('mean, spread, range and counts', () => {
      const score = value(progressScore(c));
      close(score.mean, c.mean);
      close(score.low, c.low);
      close(score.high, c.high);
      if (c.sd === null) expect(score.sd).toBeNull();
      else close(score.sd!, c.sd);
      expect(score.counts).toEqual(c.counts);
      expect(score.n).toBe(c.completed.length);
    });
    it('funnel', () => {
      const steps = value(funnel(c)).steps;
      expect(steps).toHaveLength(c.subtasks);
      steps.forEach((step, j) => {
        for (const side of ['reached', 'completed'] as const) {
          const want = c.steps[j]![side];
          expect(step[side]).toMatchObject({ k: want.k, n: want.n });
          close(step[side].low, want.low);
          close(step[side].high, want.high);
        }
      });
    });
  });

  it.each(fixtures.trend)('rescue trend over $rounds.length rounds', (c) => {
    const trend = value(rescueTrend(c.rounds));
    close(trend.change.low, c.changeLow);
    close(trend.change.high, c.changeHigh);
    if (c.z === null) expect(trend.trend).toMatchObject({ ok: false, reason: 'no_variation' });
    else {
      close(value(trend.trend).z, c.z);
      close(value(trend.trend).p, c.p!, 1e-11);
    }
    expect(trend.rounds.map((r) => ({ rescued: r.k, n: r.n }))).toEqual(c.rounds);
  });

  it.each(fixtures.special.normalCdf)('normal cdf at $x', ({ x, value: want }) => close(normalCdf(x) / want, 1, 1e-12));
  it.each(fixtures.special.normalQuantile)('normal quantile at $p', ({ p, value: want }) => close(normalQuantile(p), want, 1e-11));
  it.each(fixtures.special.logFactorial)('ln($n!)', ({ n, value: want }) => close(logFactorial(n), want, 1e-13));

  describe.each(fixtures.distribution)('distribution of $values.length values', (c) => {
    it('five-number summary (numpy quantiles)', () => {
      const s = value(summarize(c.values));
      for (const key of ['min', 'q1', 'median', 'q3', 'max', 'mean'] as const) close(s[key], c[key]);
      expect(s.n).toBe(c.values.length);
    });
    it.each(c.histograms)('histogram with $bins bins (numpy)', ({ bins, counts, edges }) => {
      const h = value(histogram(c.values, bins));
      expect(h.counts).toEqual(counts);
      h.edges.forEach((edge, i) => close(edge, edges[i]!));
    });
  });

  it.each(fixtures.smoothness)('log dimensionless jerk of $name', ({ positions, fps, ldlj }) => {
    const s = value(smoothness({ positions, fps }));
    close(s.ldlj, ldlj, 1e-9);
    expect(s.frames).toBe(positions.length);
  });

  it.each(fixtures.abSchedule)('A/B order for seed $seed, $pairs pairs', ({ seed, pairs, order }) => {
    expect(value(abSchedule({ seed, pairs })).order).toEqual(order);
  });
});
