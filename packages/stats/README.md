# @aftershock/stats

The numbers Results v2 prints, as pure TypeScript functions. No DOM, no Node APIs, no runtime dependencies. The lint config fails the build on any import, on `Math.random` and on browser or Node globals inside `src/`.

```ts
import { compare, wilson } from '@aftershock/stats';

const rate = wilson(31, 40);
if (rate.ok) print(`${rate.value.k} of ${rate.value.n}, 95% range ${rate.value.low} to ${rate.value.high}`);

const result = compare({ k: 31, n: 40 }, { k: 17, n: 20 });
// result.value.verdict === 'not_clear', result.value.runsNeeded.value.moreForA === 384
```

## Contract

- Every function takes plain data and returns `Result<T>`: `{ ok: true, value }` or `{ ok: false, reason, detail }`. Nothing throws and nothing returns `NaN` or an infinity.
- `reason` is one of `not_a_count`, `exceeds_total`, `no_runs`, `out_of_range`, `no_difference`, `no_variation`, `too_short`, `no_movement`. `detail` is a sentence for logs, not for the screen.
- Every value echoes the counts it was computed from (`k`, `n`, `pairs`, `frames`), so the screen can print "k of n" without recounting. SPEC B6 forbids a bare percentage.
- Rates and ranges are fractions of 1. Ranges default to `Z95 = 1.96`, the prototype's constant (SPEC A.6), and take another `z` as an argument.
- A statistic that cannot be computed inside an otherwise valid answer is a nested `Result`. `compare` with two equal rates returns the comparison with `runsNeeded: { ok: false, reason: 'no_difference' }`.

## Functions

| Function | Returns | Method and source | Spec | Known limits |
| --- | --- | --- | --- | --- |
| `wilson(k, n, z?)` | `Rate`: k, n, rate, low, high | Wilson score interval. Same formula as the prototype's `wilson`. | A.6, B6 "Wilson 95 percent range (keep)" | Approximate coverage; it can dip below 95 percent for some rates at small n. At 0 of n the low end is exactly 0, at n of n the high end is exactly 1. |
| `outcomeRates(counts, z?)` | autonomous, helped, failed, completed and intervention rates, each a `Rate`; `n`; `aborted` | One Wilson range per count. | B15 "three separate counts, each with a range" | The ranges are per rate, not simultaneous. Aborted runs are left out of n. The intervention count is an input, because a failed run may or may not have had a takeover. |
| `compare(a, b, options?)` | both rates, difference, probability B beats A, Fisher p, runs needed, evidence, verdict | The five rows below. | B6 compare view | The verdict comes from `sequentialEvidence` only. `fisherP` can be below 0.05 while the verdict is `not_clear`; see "The stopping rule". |
| `differenceInterval(a, b)` | rate(B) - rate(A) with low and high | The hybrid score interval built from the two Wilson ranges: each end is the estimate moved by the root of the two squared Wilson half-widths on that side. Described in R. G. Newcombe, "Interval estimation for the difference between independent proportions: comparison of eleven methods", Statistics in Medicine 17 (1998), 873 to 890. | B6 "the difference with its range"; B4 "delta in success rate ... with the interval" | Independent samples only. For paired A/B data it ignores the pairing, which makes it wider than needed when pairs agree often. |
| `probabilityBBeatsA(a, b)` | a probability | Posterior P(rate B > rate A) with a uniform Beta(1, 1) prior on each rate; exact closed sum for whole-number Beta parameters. | B6 "the probability that B beats A" | A Bayesian number that depends on the prior. With few runs the uniform prior pulls it toward one half. Cost is linear in B's successes. |
| `fisherExact(a, b)` | two-sided p | Fisher's exact test; tables no more likely than the observed one, scipy's definition and tolerance. | B6 "an exact test p value", "Fisher exact p is 0.73" | Honest for one look at a run count fixed in advance. Conservative at small n. Cost is linear in n. |
| `runsNeeded({ rateA, rateB, power?, z? })` | `perModel` (rounded up) and `exact` | Normal-approximation sample size for two proportions: pooled variance under "no difference", separate variances under the gap, no continuity correction. Default power 0.8. | B6 "a 'runs needed' number at 80 percent power", 482 and 424 | It plans a single fixed-size test. The evidence rule below needs more runs than this number to call the same gap. It treats the observed rates as the true ones, so at small n it is a rough guide. |
| `sequentialEvidence(a, b, alpha?)` | `logE`, `eValue`, `threshold`, `decided` | Anytime-valid e-value: the likelihood averaged over a uniform prior on each rate, divided by the likelihood at the best single shared rate. The best shared rate fits at least as well as the true one, so under "no difference" the ratio is at most a likelihood ratio with a fixed alternative, which is a nonnegative martingale starting at 1; Ville's inequality then bounds the chance it ever reaches 1 / alpha by alpha. A winner is called at 1 / alpha. `tests/properties.test.ts` simulates the error rate. | B6 "Use a sequential test ... so the user can stop early" | Not STEP and not N-SCORE; see "The stopping rule". Two-sided. Conservative. |
| `comparePaired(counts, options?)` | pairs, discordant pairs, both rates, exact McNemar p, evidence, verdict | Exact McNemar test (binomial on discordant pairs). Evidence: likelihood averaged over a uniform prior on A's share of discordant pairs, against one half. | B14 "results record the pairing" | Only pairs where exactly one model succeeded carry evidence. No range for the paired difference yet. |
| `abSchedule({ seed, pairs })` | `order` of `'AB'` or `'BA'` per pair, counts | Permuted blocks of four pairs (two of each order), Fisher-Yates shuffle on mulberry32 seeded with a 32-bit whole number. | B14 "model A then model B on the same reset", blind | Inside a block the last order is predictable from the first three. The evaluator is blind to names, so this leaks nothing unless the names are shown early. Not a cryptographic generator. |
| `progressScore({ subtasks, completed }, z?)` | mean share of subtasks finished, mean in subtasks, sd, low, high, counts per level | Mean of completed / subtasks. Range: Wilson with the mean in place of k / n. | B6 "Subtask progress score ... mean progress with a range" | The range is as wide as a pass or fail range at the same mean. It is safe, since a score in [0, 1] varies no more than a pass or fail, but it does not show the extra precision partial credit can give. It assumes subtasks are finished in order. |
| `funnel({ subtasks, completed }, z?)` | per subtask: `reached` and `completed`, each a `Rate` | Counts of runs with at least j subtasks finished, one Wilson range each. | B6 "share of runs reaching each subtask, with ranges" | Ranges are per step, not simultaneous. Step 0 `reached` is always n of n. |
| `rescueTrend(rounds, options?)` | rate per round, last minus first with its range, trend z and p, direction | Wilson per round, Newcombe for the change, Cochran-Armitage trend test with scores 1, 2, 3 and so on (two-sided, normal approximation). | B6 "rescue rate ... and a trend across rounds" | The trend test is a large-sample approximation; treat its p as rough when a round has fewer than about 10 runs. It looks for a steady rise or fall and can miss a dip and recovery. With two rounds it equals the Pearson chi-square test. |
| `summarize(values)` | n, min, q1, median, q3, max, mean | Quantiles by linear interpolation (Hyndman and Fan type 7, numpy's default). | B6 "completion time and time to first intervention shown as distributions" | Descriptive only. |
| `histogram(values, bins)` | edges and counts | Equal-width bins from min to max, numpy's edge rule. | same | When every value is equal it returns one bin. |
| `firstRescueTimes(times)` | n, runs never rescued, summary of the rest | `summarize` over runs with a takeover. | B6 "time to first rescue per model" | Runs with no rescue are counted and left out of the summary, so the median describes rescued runs only. |
| `smoothness({ positions, fps })` | log dimensionless jerk, peak speed, duration | Log dimensionless jerk: LDLJ = -ln(T^3 / peak speed^2 x integral of jerk^2 dt). Forward differences over all joints as one vector. | B6 "a smoothness number per run (SPARC or a simple jerk measure)" | Sensitive to sensor noise, since jerk is a third difference. Compare runs recorded at the same frame rate. Mixing joint units (radians and metres) weights them arbitrarily. No finite value for a motion with zero jerk or no movement. |
| `humanSecondsPerAutonomousSuccess(input)` | seconds per success | A ratio. | B16, B17 | No range. No value when there is no autonomous success. |
| `seededRandom(seed)` | a generator of numbers in [0, 1) | mulberry32. | B14 | Exported so a schedule can be audited. Not for anything secret. |

## The stopping rule

SPEC B6 asks for a sequential test, "STEP or N-SCORE", so a user can look after every run without fooling themselves. This package ships neither. STEP's decision boundary comes from a chain of linear programs solved offline for a fixed maximum run count (arXiv 2503.10966, Algorithm 1), which does not fit a dependency-free library that must answer for any pair of packs. N-SCORE is built on safe anytime-valid inference (arXiv 2603.13616, abstract), and the tests here are from that family, in a form with a closed formula:

- Two packs: `E = B(kA + 1, nA - kA + 1) x B(kB + 1, nB - kB + 1) / (p^K (1 - p)^(N - K))`, with K successes in N runs overall and p = K / N.
- Paired A/B: `E = 2^d x B(onlyA + 1, onlyB + 1)` over d discordant pairs.

The rule in one sentence, for the screen: **"We name a winner only when the runs so far are at least 20 times more likely if the models differ than if they are the same; you can check after every run and the chance of a false winner stays under 5 percent."**

What it costs, measured by `reference/generate.py` (20,000 simulated sessions per row, checked after every pair of runs, up to 100 runs per model; `reference/simulation.json`):

| True rates A, B | Two-pack rule names a winner | Median runs per model when it does | Paired rule names a winner | Median pairs when it does | Fisher once at 100 runs, p < 0.05 |
| --- | --- | --- | --- | --- | --- |
| 50%, 50% | 0.9% | 12 | 2.3% | 29 | 4.0% |
| 80%, 80% | 0.2% | 20 | 2.0% | 38 | 3.2% |
| 95%, 95% | 0.0% | n/a | 0.6% | 77 | 1.8% |
| 50%, 80% | 83.4% | 49 | 94.8% | 38 | 99.5% |
| 60%, 90% | 92.5% | 45 | 98.7% | 33 | 99.95% |
| 78%, 85% | 1.4% | 53 | 9.1% | 57 | 19.2% |

Read it this way. The false-winner rate stays far under 5 percent, as promised. The price is power: for 50 against 80 percent a single planned test needs 39 runs per model, and the two-pack rule takes a median of 49. So the rule makes repeated looking safe; it does not make evaluation shorter than a well-planned fixed test. The paired rule is stronger, which is one more reason to prefer A/B mode. The Fisher column is not available to a user who peeks: it is valid only for one look at a run count fixed in advance (RESEARCH 1.4).

Two consequences for the screen:

- `runsNeeded.moreForA` and `moreForB` come from the fixed-size formula. The evidence rule will usually need more than that. Word it as "about N more runs", not as a promise.
- `fisherP` below 0.05 with a `not_clear` verdict is expected, not a bug. If the team fixed the run count before starting and looked once, Fisher is the honest test for them; the verdict is the honest answer for everyone else.

## Sources

Checked on 2026-11-13: the Newcombe paper's title, author, journal, volume and pages against the publisher's record at Crossref. The paper's text was not opened, so the README names the construction and does not name a method number. The evidence rule and the jerk measure carry no citation: the argument for the first is written out in the table and tested by simulation, and the second is a formula.

## Tests and reference values

```
pnpm --filter @aftershock/stats test
```

- `tests/reference.test.ts` pins every statistic against `reference/fixtures.json`, generated by `reference/generate.py` with numpy 2.3.4, scipy 1.16.3 and statsmodels 0.14.5 on Python 3.13 (the versions are also recorded in the fixtures file). Tolerance is 1e-12 relative for ranges and 1e-9 to 1e-11 for sums of many terms.
- `tests/published.test.ts` checks the numbers the spec prints: 16 of 20 gives 58.4 to 91.9 percent, Fisher 0.7337 and 0.0417, and 39, 82, 294, 482, 62 and 424 runs per model.
- `tests/properties.test.ts` checks bounds, symmetry and monotonicity on seeded random inputs, and simulates the stopping rule to confirm its error rate.
- `tests/invalid.test.ts` checks that each kind of bad input returns its typed reason.

To regenerate the fixtures after adding a case (needs `uv` and network access for the first run):

```
pnpm --filter @aftershock/stats reference
```

Where each reference value comes from:

| Statistic | Reference |
| --- | --- |
| Wilson | `statsmodels.stats.proportion.proportion_confint(method="wilson")` at the alpha that gives z = 1.96 |
| Newcombe | `statsmodels.stats.proportion.confint_proportions_2indep(method="newcomb")` |
| Fisher | `scipy.stats.fisher_exact` |
| Probability B beats A | `scipy.integrate.quad` over the two Beta posteriors, a different route from the closed sum in the library |
| Runs needed | the formula with `scipy.stats.norm.ppf`; the spec's published numbers are a second check |
| Evidence factors | `scipy.special.betaln` and `xlogy` |
| McNemar | `scipy.stats.binomtest` |
| Trend | the Cochran-Armitage formula in numpy, cross-checked in the script against `scipy.stats.chi2_contingency` for two rounds |
| Quantiles, histogram | `numpy.quantile(method="linear")`, `numpy.histogram` |
| Smoothness | the same differences in numpy; a minimum-jerk reach has the closed form -ln(720 / 1.875^2) |
| A/B order | a Python port of mulberry32 and the block shuffle. This is a second implementation, not an independent method |
| Normal cdf and quantile, ln(n!) | `scipy.stats.norm`, `scipy.special.gammaln` |
