# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.3.4", "scipy==1.16.3", "statsmodels==0.14.5"]
# ///
"""Reference values for @aftershock/stats, computed with scipy and statsmodels.

Run from packages/stats:  uv run reference/generate.py
Writes reference/fixtures.json (pinned by the tests) and reference/simulation.json (quoted in the README).
"""
import json
import math
import platform
from pathlib import Path

import numpy as np
import scipy
import statsmodels
from scipy import integrate, special, stats
from statsmodels.stats.proportion import confint_proportions_2indep, proportion_confint

HERE = Path(__file__).parent
Z = 1.96
# statsmodels takes alpha, the library takes z. This alpha makes statsmodels use z = 1.96, the prototype's constant.
ALPHA_Z = 2 * stats.norm.sf(Z)

PAIRS = [
    ((31, 40), (17, 20)),
    ((31, 40), (10, 20)),
    ((10, 20), (18, 20)),
    ((0, 20), (20, 20)),
    ((20, 20), (20, 20)),
    ((0, 12), (0, 7)),
    ((3, 10), (3, 10)),
    ((1, 1), (0, 1)),
    ((5, 30), (22, 30)),
    ((140, 200), (165, 200)),
    ((700, 1500), (790, 1500)),
    ((14, 20), (17, 20)),
]


def wilson(k, n):
    low, high = proportion_confint(k, n, alpha=ALPHA_Z, method="wilson")
    return {"k": k, "n": n, "low": float(low), "high": float(high)}


def wilson_cases():
    cases = [(31, 40), (17, 20), (10, 20), (14, 20), (16, 20), (0, 1), (1, 1), (0, 20), (20, 20), (1, 3), (7, 9), (123, 1000), (4999, 5000)]
    return [wilson(k, n) for k, n in cases]


def prob_b_beats_a(a, b):
    (ka, na), (kb, nb) = a, b
    post_a = stats.beta(ka + 1, na - ka + 1)
    post_b = stats.beta(kb + 1, nb - kb + 1)
    centre = (kb + 1) / (nb + 2)
    value, _ = integrate.quad(lambda x: post_b.pdf(x) * post_a.cdf(x), 0, 1, epsabs=1e-13, epsrel=1e-13, limit=400, points=[centre])
    return float(value)


def runs_needed(pa, pb, power):
    pbar = (pa + pb) / 2
    zb = stats.norm.ppf(power)
    root = Z * math.sqrt(2 * pbar * (1 - pbar)) + zb * math.sqrt(pa * (1 - pa) + pb * (1 - pb))
    return (root / (pa - pb)) ** 2


def xlogy(x, y):
    return float(special.xlogy(x, y))


def log_e_unpaired(a, b):
    (ka, na), (kb, nb) = a, b
    k, n = ka + kb, na + nb
    p = k / n
    alt = special.betaln(ka + 1, na - ka + 1) + special.betaln(kb + 1, nb - kb + 1)
    null = xlogy(k, p) + xlogy(n - k, 1 - p)
    return float(alt - null)


def compare_cases():
    out = []
    for a, b in PAIRS:
        (ka, na), (kb, nb) = a, b
        low, high = confint_proportions_2indep(kb, nb, ka, na, method="newcomb", compare="diff", alpha=ALPHA_Z)
        fisher = stats.fisher_exact([[ka, na - ka], [kb, nb - kb]], alternative="two-sided").pvalue
        pa, pb = ka / na, kb / nb
        out.append({
            "a": {"k": ka, "n": na},
            "b": {"k": kb, "n": nb},
            "differenceLow": float(low),
            "differenceHigh": float(high),
            "fisherP": float(fisher),
            "probabilityBBeatsA": prob_b_beats_a(a, b),
            "runsNeededExact": None if pa == pb else runs_needed(pa, pb, 0.8),
            "logE": log_e_unpaired(a, b),
        })
    return out


def runs_needed_cases():
    cases = [(0.5, 0.8, 0.8), (0.6, 0.8, 0.8), (0.7, 0.8, 0.8), (0.78, 0.85, 0.8), (0.7, 0.9, 0.8), (0.775, 0.85, 0.8), (0.2, 0.25, 0.9), (0.99, 0.5, 0.95), (0.0, 1.0, 0.8)]
    return [{"rateA": a, "rateB": b, "power": p, "exact": runs_needed(a, b, p)} for a, b, p in cases]


def paired_cases():
    cases = [(10, 8, 0, 2), (5, 3, 9, 3), (12, 1, 1, 6), (0, 0, 0, 5), (7, 0, 8, 0), (30, 14, 5, 11), (2, 6, 6, 2), (0, 20, 3, 0)]
    out = []
    for both, only_a, only_b, neither in cases:
        d = only_a + only_b
        p = 1.0 if d == 0 else float(stats.binomtest(only_a, d, 0.5).pvalue)
        log_e = float(d * math.log(2) + special.betaln(only_a + 1, only_b + 1))
        out.append({"both": both, "onlyA": only_a, "onlyB": only_b, "neither": neither, "mcnemarP": p, "logE": log_e})
    return out


def progress_cases():
    cases = [
        (4, [4, 4, 2, 0, 3, 4, 1, 4, 4, 2]),
        (4, [4] * 20),
        (4, [0] * 7),
        (3, [1]),
        (5, [5, 4, 4, 3, 5, 0, 1, 2, 5, 5, 5, 3, 4, 4, 2, 5, 5, 1, 0, 5]),
        (1, [1, 0, 1, 1, 0, 1]),
    ]
    out = []
    for m, completed in cases:
        scores = np.array(completed) / m
        n = len(completed)
        mean = float(scores.mean())
        low, high = proportion_confint(mean * n, n, alpha=ALPHA_Z, method="wilson")
        steps = []
        for j in range(m):
            reached = int(sum(c >= j for c in completed))
            done = int(sum(c >= j + 1 for c in completed))
            steps.append({"reached": wilson(reached, n), "completed": wilson(done, n)})
        out.append({
            "subtasks": m,
            "completed": completed,
            "mean": mean,
            "sd": None if n < 2 else float(scores.std(ddof=1)),
            "low": float(low),
            "high": float(high),
            "counts": [int(sum(c == j for c in completed)) for j in range(m + 1)],
            "steps": steps,
        })
    return out


def cochran_armitage(rounds):
    r = np.array([x[0] for x in rounds], dtype=float)
    n = np.array([x[1] for x in rounds], dtype=float)
    t = np.arange(1, len(rounds) + 1, dtype=float)
    total = n.sum()
    pbar = r.sum() / total
    stat = float((t * (r - n * pbar)).sum())
    var = float(pbar * (1 - pbar) * ((n * t * t).sum() - (n * t).sum() ** 2 / total))
    if var == 0:
        return None, None
    z = stat / math.sqrt(var)
    return z, float(2 * stats.norm.sf(abs(z)))


def trend_cases():
    cases = [
        [(9, 40), (5, 40)],
        [(12, 20), (9, 20), (5, 20), (2, 20)],
        [(3, 20), (4, 25), (3, 18)],
        [(1, 10), (4, 12), (9, 15), (14, 16), (20, 20)],
        [(0, 20), (0, 20)],
        [(20, 20), (20, 20), (20, 20)],
    ]
    out = []
    for rounds in cases:
        z, p = cochran_armitage(rounds)
        if z is not None and len(rounds) == 2:
            table = [[rounds[0][0], rounds[0][1] - rounds[0][0]], [rounds[1][0], rounds[1][1] - rounds[1][0]]]
            chi2 = stats.chi2_contingency(table, correction=False).statistic
            assert abs(chi2 - z * z) < 1e-9, "with two rounds the trend test is the Pearson chi-square"
        first, last = rounds[0], rounds[-1]
        low, high = confint_proportions_2indep(last[0], last[1], first[0], first[1], method="newcomb", compare="diff", alpha=ALPHA_Z)
        out.append({
            "rounds": [{"rescued": r, "n": n} for r, n in rounds],
            "z": z,
            "p": p,
            "changeLow": float(low),
            "changeHigh": float(high),
        })
    return out


def special_cases():
    xs = [-30, -12, -8.5, -6, -3.2, -3, -2.6, -2.5, -2.4999, -2.2, -1.96, -1, -0.3, 0, 0.1, 0.8416212335729143, 1.96, 2.5, 4, 7.2, 9]
    ps = [1e-12, 1e-6, 0.001, 0.02, 0.025, 0.2, 0.5, 0.8, 0.9, 0.975, 0.999, 1 - 1e-9]
    ns = [0, 1, 2, 5, 20, 170, 1023, 1024, 1025, 5000, 123456]
    return {
        "normalCdf": [{"x": x, "value": float(stats.norm.cdf(x))} for x in xs],
        "normalQuantile": [{"p": p, "value": float(stats.norm.ppf(p))} for p in ps],
        "logFactorial": [{"n": n, "value": float(special.gammaln(n + 1))} for n in ns],
    }


def distribution_cases():
    cases = [
        [22.8, 18.1, 30.4, 25.0, 19.9, 41.2, 22.8],
        [5.0],
        [3.0, 1.0],
        [0.0, 0.0, 0.0, 0.0],
        [12.5, 7.25, 9.0, 31.0, 2.5, 18.75, 6.0, 14.0, 22.0, 4.5, 11.0, 8.0],
    ]
    out = []
    for values in cases:
        v = np.array(values)
        q1, med, q3 = (float(x) for x in np.quantile(v, [0.25, 0.5, 0.75], method="linear"))
        entry = {"values": values, "min": float(v.min()), "q1": q1, "median": med, "q3": q3, "max": float(v.max()), "mean": float(v.mean()), "histograms": []}
        if v.min() < v.max():
            for bins in (1, 4, 10):
                counts, edges = np.histogram(v, bins=bins)
                entry["histograms"].append({"bins": bins, "counts": [int(c) for c in counts], "edges": [float(e) for e in edges]})
        out.append(entry)
    return out


def ldlj(positions, fps):
    x = np.array(positions, dtype=float)
    v = np.diff(x, axis=0) * fps
    jerk = np.diff(v, n=2, axis=0) * fps * fps
    duration = (len(x) - 1) / fps
    peak = np.sqrt((v * v).sum(axis=1)).max()
    integral = (jerk * jerk).sum() / fps
    return float(-math.log(duration**3 / peak**2 * integral))


def smoothness_cases():
    rng = np.random.default_rng(20261113)
    fps = 30
    t = np.linspace(0, 1, 61)
    min_jerk = (10 * t**3 - 15 * t**4 + 6 * t**5)[:, None]
    two_joint = np.stack([np.sin(t * 2.2), 0.4 * t * t], axis=1)
    noisy = two_joint + rng.normal(0, 0.002, two_joint.shape)
    six = np.cumsum(rng.normal(0, 0.01, (90, 6)), axis=0)
    out = []
    for name, pos, f in (("min_jerk_61", min_jerk, 60), ("two_joint", two_joint, fps), ("two_joint_noisy", noisy, fps), ("six_joint_walk", six, fps)):
        out.append({"name": name, "fps": f, "positions": [[float(c) for c in row] for row in pos], "ldlj": ldlj(pos, f)})
    return out, float(-math.log(720 / 1.875**2))


def mulberry32(seed):
    state = seed & 0xFFFFFFFF

    def imul(a, b):
        return (a * b) & 0xFFFFFFFF

    def rand():
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = imul(state ^ (state >> 15), 1 | state)
        t = ((t + imul(t ^ (t >> 7), 61 | t)) & 0xFFFFFFFF) ^ t
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    return rand


def ab_schedule(seed, pairs):
    rand = mulberry32(seed)
    order = []
    while len(order) < pairs:
        block = ["AB", "AB", "BA", "BA"]
        for i in range(3, 0, -1):
            j = math.floor(rand() * (i + 1))
            block[i], block[j] = block[j], block[i]
        order.extend(block)
    return order[:pairs]


def ab_cases():
    return [{"seed": s, "pairs": p, "order": ab_schedule(s, p)} for s, p in ((0, 8), (1, 8), (42, 20), (20261113, 10), (4294967295, 5), (7, 1))]


def simulate():
    """Error rate and power of the two evidence rules when they are checked after every pair of runs."""
    rng = np.random.default_rng(6)
    sims, nmax = 20000, 100
    n = np.arange(1, nmax + 1)
    threshold = math.log(20)
    out = []
    for pa, pb in ((0.5, 0.5), (0.8, 0.8), (0.95, 0.95), (0.5, 0.8), (0.6, 0.9), (0.78, 0.85)):
        a = rng.random((sims, nmax)) < pa
        b = rng.random((sims, nmax)) < pb
        ka, kb = a.cumsum(axis=1), b.cumsum(axis=1)
        p = (ka + kb) / (2 * n)
        alt = special.betaln(ka + 1, n - ka + 1) + special.betaln(kb + 1, n - kb + 1)
        null = special.xlogy(ka + kb, p) + special.xlogy(2 * n - ka - kb, 1 - p)
        hit = (alt - null) >= threshold
        only_a, only_b = (a & ~b).cumsum(axis=1), (b & ~a).cumsum(axis=1)
        paired_hit = ((only_a + only_b) * math.log(2) + special.betaln(only_a + 1, only_b + 1)) >= threshold
        fisher = np.array([stats.fisher_exact([[x, nmax - x], [y, nmax - y]]).pvalue for x, y in zip(ka[:2000, -1], kb[:2000, -1])])

        def stopped(h):
            decided = h.any(axis=1)
            first = h.argmax(axis=1) + 1
            return float(decided.mean()), None if not decided.any() else float(np.median(first[decided]))

        unpaired_share, unpaired_median = stopped(hit)
        paired_share, paired_median = stopped(paired_hit)
        out.append({
            "rateA": pa, "rateB": pb, "maxRunsPerModel": nmax, "simulations": sims,
            "unpairedDecidedShare": unpaired_share, "unpairedMedianRunsPerModelWhenDecided": unpaired_median,
            "pairedDecidedShare": paired_share, "pairedMedianPairsWhenDecided": paired_median,
            "fisherOnceAtMaxRunsRejectShare": float((fisher < 0.05).mean()),
        })
    return out


def main():
    smooth, min_jerk_exact = smoothness_cases()
    fixtures = {
        "versions": {"python": platform.python_version(), "numpy": np.__version__, "scipy": scipy.__version__, "statsmodels": statsmodels.__version__},
        "z": Z,
        "wilson": wilson_cases(),
        "compare": compare_cases(),
        "runsNeeded": runs_needed_cases(),
        "paired": paired_cases(),
        "progress": progress_cases(),
        "trend": trend_cases(),
        "special": special_cases(),
        "distribution": distribution_cases(),
        "smoothness": smooth,
        "minimumJerkLdljExact": min_jerk_exact,
        "abSchedule": ab_cases(),
    }
    (HERE / "fixtures.json").write_text(json.dumps(fixtures, indent=1) + "\n")
    (HERE / "simulation.json").write_text(json.dumps(simulate(), indent=1) + "\n")


if __name__ == "__main__":
    main()
