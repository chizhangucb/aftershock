import { describe, expect, it } from 'vitest';
import {
  abSchedule, compare, comparePaired, differenceInterval, fisherExact, funnel, histogram, outcomeRates, probabilityBBeatsA, progressScore, rescueTrend,
  runsNeeded, seededRandom, sequentialEvidence, smoothness, summarize, wilson, type Counts, type Result,
} from '../src';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
  return result.value;
}

const random = seededRandom(20261113);
const int = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
const counts = (maxN = 80): Counts => {
  const n = int(1, maxN);
  return { k: int(0, n), n };
};
const flip = (c: Counts): Counts => ({ k: c.n - c.k, n: c.n });
const times = (n: number, body: () => void) => {
  for (let i = 0; i < n; i++) body();
};
const near = (a: number, b: number, tolerance = 1e-9) => expect(Math.abs(a - b), `${a} against ${b}`).toBeLessThanOrEqual(tolerance);

function numbersIn(x: unknown, path = ''): [string, number][] {
  if (typeof x === 'number') return [[path, x]];
  if (x === null || typeof x !== 'object') return [];
  return Object.entries(x).flatMap(([key, v]) => numbersIn(v, `${path}.${key}`));
}

describe('Wilson range', () => {
  it('holds 0 <= low <= rate <= high <= 1', () => {
    times(500, () => {
      const { k, n } = counts(400);
      const r = value(wilson(k, n));
      expect(r.low).toBeGreaterThanOrEqual(0);
      expect(r.low).toBeLessThanOrEqual(r.rate);
      expect(r.rate).toBeLessThanOrEqual(r.high);
      expect(r.high).toBeLessThanOrEqual(1);
    });
  });

  it('mirrors when successes and failures swap', () => {
    times(300, () => {
      const c = counts(200);
      const r = value(wilson(c.k, c.n));
      const m = value(wilson(c.n - c.k, c.n));
      near(m.low, 1 - r.high, 1e-12);
      near(m.high, 1 - r.low, 1e-12);
    });
  });

  it('moves up with every extra success', () => {
    for (const n of [1, 7, 20, 40, 133]) {
      for (let k = 0; k < n; k++) {
        const a = value(wilson(k, n));
        const b = value(wilson(k + 1, n));
        expect(b.low).toBeGreaterThan(a.low);
        expect(b.high).toBeGreaterThan(a.high);
      }
    }
  });

  it('narrows when the same rate comes from more runs, and widens with z', () => {
    times(300, () => {
      const { k, n } = counts(100);
      const small = value(wilson(k, n));
      const large = value(wilson(k * 3, n * 3));
      expect(large.high - large.low).toBeLessThan(small.high - small.low);
      const wide = value(wilson(k, n, 2.576));
      expect(wide.high - wide.low).toBeGreaterThan(small.high - small.low);
    });
  });

  it('never claims certainty: 0 of n and n of n keep a range', () => {
    for (const n of [1, 5, 20, 200]) {
      expect(value(wilson(0, n))).toMatchObject({ low: 0, rate: 0 });
      expect(value(wilson(0, n)).high).toBeGreaterThan(0);
      expect(value(wilson(n, n))).toMatchObject({ high: 1, rate: 1 });
      expect(value(wilson(n, n)).low).toBeLessThan(1);
    }
  });
});

describe('three outcomes', () => {
  it('the three outcome counts add up to n and completed is the mirror of failed', () => {
    times(300, () => {
      const autonomous = int(0, 30), helped = int(0, 10), failed = int(autonomous + helped === 0 ? 1 : 0, 10);
      const r = value(outcomeRates({ autonomous, helped, failed, aborted: int(0, 5), intervened: helped + int(0, failed) }));
      expect(r.autonomous.k + r.helped.k + r.failed.k).toBe(r.n);
      near(r.autonomous.rate + r.helped.rate + r.failed.rate, 1, 1e-12);
      near(r.completed.low, 1 - r.failed.high, 1e-12);
      expect(r.intervention.k).toBeGreaterThanOrEqual(r.helped.k);
    });
  });
});

describe('two-model comparison', () => {
  it('swapping the models negates the difference and its range', () => {
    times(300, () => {
      const a = counts(), b = counts();
      const ab = differenceInterval(value(wilson(a.k, a.n)), value(wilson(b.k, b.n)));
      const ba = differenceInterval(value(wilson(b.k, b.n)), value(wilson(a.k, a.n)));
      near(ab.estimate, -ba.estimate, 1e-12);
      near(ab.low, -ba.high, 1e-12);
      near(ab.high, -ba.low, 1e-12);
      expect(ab.low).toBeLessThanOrEqual(ab.estimate);
      expect(ab.estimate).toBeLessThanOrEqual(ab.high);
      expect(ab.low).toBeGreaterThanOrEqual(-1);
      expect(ab.high).toBeLessThanOrEqual(1);
    });
  });

  it('Fisher p is a probability, the same whichever model is called A and whether successes or failures are counted', () => {
    times(300, () => {
      const a = counts(), b = counts();
      const p = value(fisherExact(a, b));
      expect(p).toBeGreaterThan(0);
      expect(p).toBeLessThanOrEqual(1);
      near(value(fisherExact(b, a)), p, 1e-10);
      near(value(fisherExact(flip(a), flip(b))), p, 1e-10);
    });
  });

  it('Fisher p is 1 for two identical packs', () => {
    times(100, () => {
      const a = counts();
      near(value(fisherExact(a, a)), 1, 1e-10);
    });
  });

  it('P(B beats A) and P(A beats B) add up to 1, and identical packs give one half', () => {
    times(300, () => {
      const a = counts(), b = counts();
      const p = value(probabilityBBeatsA(a, b));
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      near(p + value(probabilityBBeatsA(b, a)), 1);
      near(value(probabilityBBeatsA(flip(b), flip(a))), p);
      near(value(probabilityBBeatsA(a, a)), 0.5);
    });
  });

  it('P(B beats A) rises with every extra success for B and falls with every extra success for A', () => {
    times(60, () => {
      const a = counts(40);
      const n = int(1, 40);
      let previous = -1;
      for (let k = 0; k <= n; k++) {
        const p = value(probabilityBBeatsA(a, { k, n }));
        expect(p).toBeGreaterThan(previous);
        expect(value(probabilityBBeatsA({ k, n }, a))).toBeLessThan(1 - previous);
        previous = p;
      }
    });
  });

  it('the evidence factor is symmetric, and never favours "different" when the two rates are equal', () => {
    times(300, () => {
      const a = counts(), b = counts();
      const e = value(sequentialEvidence(a, b)).logE;
      near(value(sequentialEvidence(b, a)).logE, e, 1e-9);
      near(value(sequentialEvidence(flip(a), flip(b))).logE, e, 1e-9);
      const m = int(1, 4);
      expect(value(sequentialEvidence(a, { k: a.k * m, n: a.n * m })).logE).toBeLessThan(0);
    });
  });

  it('the evidence factor grows as B pulls away from A', () => {
    times(60, () => {
      const n = int(4, 40);
      const a = { k: int(0, Math.floor(n / 2)), n };
      let previous = -Infinity;
      for (let k = Math.ceil((a.k / a.n) * n); k <= n; k++) {
        const e = value(sequentialEvidence(a, { k, n })).logE;
        expect(e).toBeGreaterThan(previous);
        previous = e;
      }
    });
  });

  it('runs needed is symmetric, falls as the gap widens and rises with power', () => {
    times(300, () => {
      const rateA = random() * 0.6;
      const rateB = rateA + 0.05 + random() * 0.15;
      const base = value(runsNeeded({ rateA, rateB }));
      near(value(runsNeeded({ rateA: rateB, rateB: rateA })).exact, base.exact, 1e-9 * base.exact);
      near(value(runsNeeded({ rateA: 1 - rateA, rateB: 1 - rateB })).exact, base.exact, 1e-9 * base.exact);
      expect(value(runsNeeded({ rateA, rateB: rateB + 0.1 })).exact).toBeLessThan(base.exact);
      expect(value(runsNeeded({ rateA, rateB, power: 0.9 })).exact).toBeGreaterThan(base.exact);
      expect(base.perModel).toBeGreaterThanOrEqual(base.exact);
      expect(base.perModel).toBeGreaterThanOrEqual(1);
    });
  });

  it('a verdict names the model with the higher rate, and swapping the models swaps the verdict', () => {
    const swapped = { a_better: 'b_better', b_better: 'a_better', not_clear: 'not_clear' } as const;
    let winners = 0;
    times(600, () => {
      const a = counts(60), b = counts(60);
      const c = value(compare(a, b));
      expect(value(compare(b, a)).verdict).toBe(swapped[c.verdict]);
      if (c.verdict === 'b_better') expect(c.difference.estimate).toBeGreaterThan(0);
      if (c.verdict === 'a_better') expect(c.difference.estimate).toBeLessThan(0);
      if (c.verdict !== 'not_clear') {
        winners++;
        // The rule that survives repeated looks is stricter than one fixed-size test.
        expect(c.fisherP).toBeLessThan(0.05);
      }
    });
    expect(winners).toBeGreaterThan(20);
  });

  it('paired: symmetric in the two models, and pairs that agree carry no evidence', () => {
    times(300, () => {
      const c = { both: int(0, 20), onlyA: int(0, 15), onlyB: int(0, 15), neither: int(1, 10) };
      const p = value(comparePaired(c));
      const q = value(comparePaired({ ...c, onlyA: c.onlyB, onlyB: c.onlyA }));
      near(p.mcnemarP, q.mcnemarP, 1e-12);
      near(p.evidence.logE, q.evidence.logE, 1e-12);
      const more = value(comparePaired({ ...c, both: c.both + 7, neither: c.neither + 3 }));
      expect(more.mcnemarP).toBe(p.mcnemarP);
      expect(more.evidence.logE).toBe(p.evidence.logE);
      expect(p.mcnemarP).toBeGreaterThan(0);
      expect(p.mcnemarP).toBeLessThanOrEqual(1);
      if (p.verdict === 'a_better') expect(c.onlyA).toBeGreaterThan(c.onlyB);
      if (p.verdict === 'b_better') expect(c.onlyB).toBeGreaterThan(c.onlyA);
    });
  });
});

describe('the stopping rule holds its error rate when checked after every run', () => {
  const sessions = 2000;
  const runsPerModel = 80;

  it.each([0.5, 0.8])('two equal models at %f: a winner is called in at most 5 percent of sessions', (rate) => {
    const draw = seededRandom(7);
    let unpaired = 0;
    let paired = 0;
    for (let s = 0; s < sessions; s++) {
      let ka = 0, kb = 0, onlyA = 0, onlyB = 0, both = 0;
      let unpairedHit = false, pairedHit = false;
      for (let n = 1; n <= runsPerModel; n++) {
        const a = draw() < rate, b = draw() < rate;
        ka += Number(a);
        kb += Number(b);
        onlyA += Number(a && !b);
        onlyB += Number(b && !a);
        both += Number(a && b);
        unpairedHit ||= value(sequentialEvidence({ k: ka, n }, { k: kb, n })).decided;
        pairedHit ||= value(comparePaired({ both, onlyA, onlyB, neither: n - both - onlyA - onlyB })).evidence.decided;
      }
      unpaired += Number(unpairedHit);
      paired += Number(pairedHit);
    }
    expect(unpaired / sessions).toBeLessThanOrEqual(0.05);
    expect(paired / sessions).toBeLessThanOrEqual(0.05);
  });

  it('two clearly different models (50 against 90 percent): a winner is called in most sessions, and it is the better one', () => {
    const draw = seededRandom(11);
    let right = 0;
    let wrong = 0;
    for (let s = 0; s < 500; s++) {
      let ka = 0, kb = 0;
      for (let n = 1; n <= runsPerModel; n++) {
        ka += Number(draw() < 0.5);
        kb += Number(draw() < 0.9);
        const verdict = value(compare({ k: ka, n }, { k: kb, n })).verdict;
        if (verdict === 'not_clear') continue;
        if (verdict === 'b_better') right++;
        else wrong++;
        break;
      }
    }
    expect(right / 500).toBeGreaterThan(0.9);
    expect(wrong).toBe(0);
  });
});

describe('partial credit and the funnel', () => {
  const sample = () => {
    const subtasks = int(1, 6);
    return { subtasks, completed: Array.from({ length: int(1, 40) }, () => int(0, subtasks)) };
  };

  it('the mean sits inside its range, inside 0 to 1', () => {
    times(300, () => {
      const s = value(progressScore(sample()));
      expect(s.low).toBeGreaterThanOrEqual(0);
      expect(s.low).toBeLessThanOrEqual(s.mean);
      expect(s.mean).toBeLessThanOrEqual(s.high);
      expect(s.high).toBeLessThanOrEqual(1);
      expect(s.counts.reduce((x, y) => x + y, 0)).toBe(s.n);
      near(s.meanSubtasks, s.mean * s.subtasks, 1e-12);
    });
  });

  it('with one subtask it is the pass or fail rate', () => {
    times(100, () => {
      const completed = Array.from({ length: int(1, 40) }, () => int(0, 1));
      const s = value(progressScore({ subtasks: 1, completed }));
      const r = value(wilson(completed.filter(Boolean).length, completed.length));
      near(s.mean, r.rate, 1e-15);
      near(s.low, r.low, 1e-15);
      near(s.high, r.high, 1e-15);
    });
  });

  it('one run getting one subtask further moves the mean and both ends of the range up', () => {
    times(300, () => {
      const input = sample();
      const at = input.completed.findIndex((c) => c < input.subtasks);
      if (at < 0) return;
      const before = value(progressScore(input));
      const after = value(progressScore({ ...input, completed: input.completed.map((c, i) => (i === at ? c + 1 : c)) }));
      expect(after.mean).toBeGreaterThan(before.mean);
      expect(after.low).toBeGreaterThan(before.low);
      expect(after.high).toBeGreaterThan(before.high);
    });
  });

  it('does not depend on the order of the runs', () => {
    times(100, () => {
      const input = sample();
      const a = value(progressScore(input));
      const b = value(progressScore({ ...input, completed: [...input.completed].reverse() }));
      near(a.mean, b.mean, 1e-12);
      near(a.sd ?? 0, b.sd ?? 0, 1e-12);
    });
  });

  it('the funnel only narrows: every run reaches the first subtask, and reaching the next one means finishing this one', () => {
    times(300, () => {
      const input = sample();
      const { steps, n } = value(funnel(input));
      expect(steps[0]!.reached.k).toBe(n);
      steps.forEach((step, j) => {
        expect(step.completed.k).toBeLessThanOrEqual(step.reached.k);
        if (j + 1 < steps.length) expect(steps[j + 1]!.reached.k).toBe(step.completed.k);
      });
      expect(steps[steps.length - 1]!.completed.k).toBe(input.completed.filter((c) => c === input.subtasks).length);
    });
  });
});

describe('rescue trend', () => {
  it('reading the rounds backwards flips the direction and keeps the p value', () => {
    times(300, () => {
      const rounds = Array.from({ length: int(2, 6) }, () => {
        const n = int(5, 40);
        return { rescued: int(0, n), n };
      });
      const forward = value(rescueTrend(rounds));
      const backward = value(rescueTrend([...rounds].reverse()));
      near(forward.change.estimate, -backward.change.estimate, 1e-12);
      if (!forward.trend.ok || !backward.trend.ok) {
        expect(forward.trend.ok).toBe(backward.trend.ok);
        return;
      }
      near(forward.trend.value.z, -backward.trend.value.z);
      near(forward.trend.value.p, backward.trend.value.p);
      expect(forward.trend.value.p).toBeGreaterThan(0);
      expect(forward.trend.value.p).toBeLessThanOrEqual(1);
      const flipped = { falling: 'rising', rising: 'falling', not_clear: 'not_clear' } as const;
      expect(backward.direction).toBe(flipped[forward.direction]);
    });
  });

  it('a steady fall in rescues over four rounds reads as falling, a flat rate as not clear', () => {
    expect(value(rescueTrend([{ rescued: 12, n: 20 }, { rescued: 9, n: 20 }, { rescued: 5, n: 20 }, { rescued: 2, n: 20 }])).direction).toBe('falling');
    expect(value(rescueTrend([{ rescued: 2, n: 20 }, { rescued: 9, n: 20 }, { rescued: 15, n: 20 }])).direction).toBe('rising');
    expect(value(rescueTrend([{ rescued: 5, n: 20 }, { rescued: 5, n: 20 }, { rescued: 5, n: 20 }])).direction).toBe('not_clear');
  });
});

describe('distributions', () => {
  const sample = () => Array.from({ length: int(1, 60) }, () => Math.round(random() * 4000) / 100);

  it('the summary is ordered and moves with the data', () => {
    times(300, () => {
      const values = sample();
      const s = value(summarize(values));
      expect(s.min).toBeLessThanOrEqual(s.q1);
      expect(s.q1).toBeLessThanOrEqual(s.median);
      expect(s.median).toBeLessThanOrEqual(s.q3);
      expect(s.q3).toBeLessThanOrEqual(s.max);
      expect(s.mean).toBeGreaterThanOrEqual(s.min);
      expect(s.mean).toBeLessThanOrEqual(s.max);
      const shifted = value(summarize(values.map((v) => v + 10)));
      near(shifted.median, s.median + 10);
      near(shifted.q1, s.q1 + 10);
      expect(values).toEqual([...values]);
    });
  });

  it('every value lands in exactly one bin, between the edges of that bin', () => {
    times(300, () => {
      const values = sample();
      const bins = int(1, 12);
      const h = value(histogram(values, bins));
      expect(h.counts.reduce((x, y) => x + y, 0)).toBe(values.length);
      h.counts.forEach((count, i) => {
        const last = i === h.counts.length - 1;
        expect(values.filter((v) => v >= h.edges[i]! && (last ? v <= h.edges[i + 1]! : v < h.edges[i + 1]!))).toHaveLength(count);
      });
    });
  });
});

describe('smoothness', () => {
  const path = () => {
    let x = 0, y = 0, vx = 0, vy = 0;
    return Array.from({ length: int(8, 60) }, () => {
      vx += random() - 0.5;
      vy += random() - 0.5;
      x += vx;
      y += vy;
      return [x, y];
    });
  };

  it('does not change with the size of the motion, its units of time, or where it starts', () => {
    times(200, () => {
      const positions = path();
      const base = value(smoothness({ positions, fps: 30 })).ldlj;
      near(value(smoothness({ positions: positions.map((f) => f.map((v) => v * 7.5)), fps: 30 })).ldlj, base, 1e-8);
      near(value(smoothness({ positions, fps: 120 })).ldlj, base, 1e-8);
      near(value(smoothness({ positions: positions.map((f) => f.map((v) => v + 3)), fps: 30 })).ldlj, base, 1e-6);
      near(value(smoothness({ positions: [...positions].reverse(), fps: 30 })).ldlj, base, 1e-8);
    });
  });
});

describe('A/B run order', () => {
  it('the same seed gives the same order, and a shorter session is the start of a longer one', () => {
    times(100, () => {
      const seed = int(0, 0xffffffff);
      const pairs = int(1, 60);
      const a = value(abSchedule({ seed, pairs }));
      expect(value(abSchedule({ seed, pairs })).order).toEqual(a.order);
      expect(value(abSchedule({ seed, pairs: pairs + 9 })).order.slice(0, pairs)).toEqual(a.order);
      expect(a.order).toHaveLength(pairs);
      expect(a.countAB + a.countBA).toBe(pairs);
    });
  });

  it('every block of four pairs has each order twice, so the two orders never differ by more than two', () => {
    times(200, () => {
      const { order } = value(abSchedule({ seed: int(0, 0xffffffff), pairs: int(1, 80) }));
      let lead = 0;
      order.forEach((o, i) => {
        lead += o === 'AB' ? 1 : -1;
        expect(Math.abs(lead)).toBeLessThanOrEqual(2);
        if (i % 4 === 3) expect(lead).toBe(0);
      });
    });
  });

  it('different seeds give different orders, and each of the six block patterns turns up about equally often', () => {
    const seen = new Map<string, number>();
    for (let seed = 0; seed < 3000; seed++) {
      const key = value(abSchedule({ seed, pairs: 4 })).order.join(' ');
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect(seen.size).toBe(6);
    for (const count of seen.values()) {
      expect(count).toBeGreaterThan(400);
      expect(count).toBeLessThan(600);
    }
  });
});

describe('no result holds a NaN or an infinity', () => {
  it('for any counts, including the extremes', () => {
    const extremes: Counts[] = [{ k: 0, n: 1 }, { k: 1, n: 1 }, { k: 0, n: 5000 }, { k: 5000, n: 5000 }, { k: 2500, n: 5000 }, { k: 0, n: 100000 }, { k: 100000, n: 100000 }];
    const pool = [...extremes, ...Array.from({ length: 40 }, () => counts(300))];
    for (const a of pool) {
      for (const b of pool) {
        const results: unknown[] = [
          compare(a, b),
          rescueTrend([{ rescued: a.k, n: a.n }, { rescued: b.k, n: b.n }]),
          comparePaired({ both: Math.min(a.k, b.k), onlyA: a.k, onlyB: b.k, neither: a.n - a.k }),
        ];
        for (const result of results) {
          for (const [path, x] of numbersIn(result)) expect(Number.isFinite(x), `${path} = ${x} for ${JSON.stringify([a, b])}`).toBe(true);
        }
      }
    }
  });
});
