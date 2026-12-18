import { fail, isCount, ok, type Result } from './result';

/** mulberry32: a 32-bit seeded generator, the same sequence on every engine. Returns numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Which model runs first on a reset. */
export type PairOrder = 'AB' | 'BA';

export interface AbSchedule {
  seed: number;
  pairs: number;
  /** order[i] is the run order of pair i. */
  order: PairOrder[];
  countAB: number;
  countBA: number;
}

/**
 * Run order for an A/B session (SPEC B14), reproducible from the seed.
 * Randomized in blocks of four pairs, two of each order, so neither model goes first more than two pairs more often than the other
 * however early the session stops. Store the seed with the session and the schedule can be rebuilt and audited.
 */
export function abSchedule(input: { seed: number; pairs: number }): Result<AbSchedule> {
  const { seed, pairs } = input;
  if (!isCount(seed) || seed > 0xffffffff) return fail('out_of_range', `seed = ${seed} is not a whole number from 0 to 4294967295`);
  if (!isCount(pairs)) return fail('not_a_count', `pairs = ${pairs} is not a whole number of zero or more`);
  if (pairs === 0) return fail('no_runs', 'a session needs one pair or more');
  const random = seededRandom(seed);
  const order: PairOrder[] = [];
  while (order.length < pairs) {
    const block: PairOrder[] = ['AB', 'AB', 'BA', 'BA'];
    for (let i = 3; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [block[i], block[j]] = [block[j]!, block[i]!];
    }
    order.push(...block);
  }
  order.length = pairs;
  const countAB = order.filter((o) => o === 'AB').length;
  return ok({ seed, pairs, order, countAB, countBA: pairs - countAB });
}
