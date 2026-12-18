"""T6 live proof: every number Results shows, computed again from the stored rows with scipy, statsmodels and numpy.

This file shares no code with the app or with packages/stats. It reads the database, builds the lines the screen should show and
compares them with the lines the proof script read off the screen (and, with --pdf, with the text of the exported report).
Exit code 1 when a line differs.

Usage: t6-check.py --db <postgres url> --screen <screen.json> --a <model> --b <model> [--ab] [--pdf <report.pdf>]
"""
import argparse
import json
import math
import sys

import numpy as np
import psycopg2
from scipy import integrate, special, stats
from statsmodels.stats.proportion import confint_proportions_2indep, proportion_confint

Z = 1.96
ALPHA = 2 * (1 - stats.norm.cdf(Z))
FPS = 30


def pct(x):
    """Rounds like JavaScript's Math.round(x * 100): halves go up."""
    return math.floor(x * 100 + 0.5)


def signed(x):
    v = pct(x)
    return f"+{v}" if v > 0 else str(v)


def rate_text(k, n):
    low, high = proportion_confint(k, n, alpha=ALPHA, method="wilson")
    return f"{k} of {n} · {pct(k / n)}% · 95% range {pct(max(0.0, low))} to {pct(min(1.0, high))}%"


def p_text(p):
    return "below 0.001" if p < 0.001 else (f"{p:.3f}" if p < 0.01 else f"{p:.2f}")


def times_text(e):
    if e < 0.01:
        return "under 0.01"
    return f"{e:.2f}" if e < 10 else (f"{e:.1f}" if e < 1000 else f"{round(e):,}")


def plural(n, one, many=None):
    return f"{n} {one if n == 1 else (many or one + 's')}"


def runs_of(cur, model):
    """Each run of the model's packs: outcome, frames, and its drive segments in order."""
    cur.execute(
        """select r.id, r.index, r.outcome, r.frames,
                  (select json_agg(json_build_array(d.kind, d.start_frame, d.end_frame) order by d.position) from drive_segment d where d.run_id = r.id)
           from run r join pack p on p.id = r.pack_id join model m on m.id = p.model_id where m.name = %s order by r.index""",
        (model,),
    )
    return [{"id": i, "index": x, "outcome": o, "frames": f, "drive": d or []} for i, x, o, f, d in cur.fetchall()]


def counts(runs):
    human = lambda r: any(kind != "policy" for kind, _, _ in r["drive"])
    c = {o: sum(r["outcome"] == o for r in runs) for o in ("autonomous_success", "completed_with_help", "failed", "aborted")}
    c["intervened"] = c["completed_with_help"] + sum(r["outcome"] == "failed" and human(r) for r in runs)
    c["n"] = c["autonomous_success"] + c["completed_with_help"] + c["failed"]
    return c


def outcomes_lines(runs):
    c = counts(runs)
    return [
        f"Autonomous success: {rate_text(c['autonomous_success'], c['n'])}",
        f"Completed with help: {rate_text(c['completed_with_help'], c['n'])}",
        f"Failed: {rate_text(c['failed'], c['n'])}",
        f"Intervention rate: {rate_text(c['intervened'], c['n'])} · runs with a takeover",
    ]


def rescues(runs):
    """A rescue is a stretch of neighbouring human segments."""
    out = []
    for r in runs:
        if r["outcome"] == "aborted":
            continue
        stretch = None
        for kind, start, end in r["drive"]:
            if kind == "policy":
                stretch = None
            elif stretch is None:
                stretch = [start, end]
                out.append((r, stretch))
            else:
                stretch[1] = end
    return out


def dist_text(values, tail):
    q1, median, q3 = np.quantile(values, [0.25, 0.5, 0.75], method="linear")
    return f"median {median:.1f} s · middle half {q1:.1f} s to {q3:.1f} s · range {min(values):.1f} s to {max(values):.1f} s · {tail}"


def rescue_lines(runs):
    c = counts(runs)
    counted = [r for r in runs if r["outcome"] != "aborted"]
    firsts = [next((start / FPS for kind, start, _ in r["drive"] if kind != "policy"), None) for r in counted]
    rescued = [t for t in firsts if t is not None]
    lines = [f"Rescue rate: {rate_text(c['intervened'], c['n'])} · runs with a takeover"]
    lines.append(f"Time to first rescue: {dist_text(rescued, plural(len(rescued), 'rescued run') + f', {len(firsts) - len(rescued)} never rescued')}" if rescued else "Time to first rescue: no run was rescued.")
    done = [r["frames"] / FPS for r in runs if r["outcome"] in ("autonomous_success", "completed_with_help")]
    lines.append(f"Completion time: {dist_text(done, plural(len(done), 'completed run'))}" if done else "Completion time: no run finished the task.")
    found = rescues(runs)
    seconds = sum(s[1] - s[0] for _, s in found) / FPS
    per = f"{seconds / c['autonomous_success']:.1f} s per autonomous success ({c['autonomous_success']})" if c["autonomous_success"] else "no autonomous success to divide by"
    lines.append(f"Human time: {seconds:.1f} s of driving over {plural(len(found), 'rescue')} · {per}")
    return lines


def compare_lines(a, b):
    ca, cb = counts(a), counts(b)
    ka, na, kb, nb = ca["autonomous_success"], ca["n"], cb["autonomous_success"], cb["n"]
    low, high = confint_proportions_2indep(kb, nb, ka, na, method="newcomb", compare="diff", alpha=ALPHA)
    beats, _ = integrate.quad(lambda x: stats.beta.pdf(x, kb + 1, nb - kb + 1) * stats.beta.cdf(x, ka + 1, na - ka + 1), 0, 1)
    fisher = stats.fisher_exact([[ka, na - ka], [kb, nb - kb]])[1]
    pa, pb = ka / na, kb / nb
    lines = [
        f"A · autonomous success: {rate_text(ka, na)}",
        f"B · autonomous success: {rate_text(kb, nb)}",
        f"Difference, B minus A: {signed(pb - pa)} points · 95% range {signed(low)} to {signed(high)} points.",
        f"Probability that B beats A: {'over 99%' if pct(beats) >= 100 else 'under 1%' if pct(beats) <= 0 else str(pct(beats)) + '%'}, from these runs with no prior preference for either.",
        f"Fisher exact test: p = {p_text(fisher)}. It is honest for one look at a number of runs fixed in advance.",
    ]
    k, n = ka + kb, na + nb
    shared = k / n
    log_e = special.betaln(ka + 1, na - ka + 1) + special.betaln(kb + 1, nb - kb + 1) - (special.xlogy(k, shared) + special.xlogy(n - k, 1 - shared))
    decided = log_e >= math.log(20)
    if pa == pb:
        lines.append("The two rates are equal, so no number of runs separates them.")
        more = None
    else:
        pooled = (pa + pb) / 2
        root = Z * math.sqrt(2 * pooled * (1 - pooled)) + stats.norm.ppf(0.8) * math.sqrt(pa * (1 - pa) + pb * (1 - pb))
        per = max(1, math.ceil((root / (pa - pb)) ** 2))
        more = (0, 0) if decided else (max(0, per - na), max(0, per - nb))
        lines.append(
            f"A planned test for a gap this size would use about {per:,} runs per model at 80 percent power."
            if decided
            else f"A planned test would need about {per:,} runs per model to tell a gap this size at 80 percent power: about {more[0]:,} more for A and about {more[1]:,} more for B."
        )
    lines.append(f"Evidence so far: the runs are {times_text(math.exp(log_e))} times as likely if the models differ as if they are the same. A winner is named at 20 times.")
    if decided:
        lines.append(f"{'B' if pb > pa else 'A'} is better than {'A' if pb > pa else 'B'} at 95 percent.")
    else:
        lines.append("Not enough runs to tell: the difference is not clear yet" + (f", and about {max(more):,} more runs per model would tell" if more else "") + ".")
    return lines


LABEL = {"autonomous_success": "Autonomous success", "completed_with_help": "Completed with help", "failed": "Failed", "aborted": "Aborted"}


def ab_lines(cur):
    cur.execute("select id, pairs, seed, evaluator, lighting_note, criteria_version from ab_session order by created_at desc limit 1")
    session, pairs, seed, evaluator, lighting, version = cur.fetchone()
    cur.execute("select s.pair, s.position, s.arm, r.outcome, r.index from ab_run s left join run r on r.id = s.run_id where s.session_id = %s order by s.pair, s.position", (session,))
    rows = cur.fetchall()
    lines, tally, left_out = [], {"both": 0, "onlyA": 0, "onlyB": 0, "neither": 0}, 0
    for pair in range(pairs):
        slots = {arm: (outcome, index) for p, _, arm, outcome, index in rows if p == pair}
        order = "A then B" if next(arm for p, position, arm, _, _ in rows if p == pair and position == 0) == "A" else "B then A"
        cell = lambda arm: f"{LABEL[slots[arm][0]]} (#{slots[arm][1]})" if slots[arm][0] else "Not run yet"
        lines.append(f"{pair + 1} | {order} | {cell('A')} | {cell('B')}")
        a, b = slots["A"][0], slots["B"][0]
        if not a or not b or "aborted" in (a, b):
            left_out += bool(a or b)
            continue
        ok_a, ok_b = a == "autonomous_success", b == "autonomous_success"
        tally["both" if ok_a and ok_b else "onlyA" if ok_a else "onlyB" if ok_b else "neither"] += 1
    n = sum(tally.values())
    d = tally["onlyA"] + tally["onlyB"]
    mcnemar = 1.0 if tally["onlyA"] == tally["onlyB"] else stats.binomtest(tally["onlyA"], d, 0.5).pvalue
    e = math.exp(d * math.log(2) + special.betaln(tally["onlyA"] + 1, tally["onlyB"] + 1))
    lines += [
        f"A · autonomous success in pairs: {rate_text(tally['both'] + tally['onlyA'], n)}",
        f"B · autonomous success in pairs: {rate_text(tally['both'] + tally['onlyB'], n)}",
        f"{plural(n, 'pair')}: both succeeded {tally['both']}, only A {tally['onlyA']}, only B {tally['onlyB']}, neither {tally['neither']}.",
        f"Exact McNemar test on the {plural(d, 'pair')} where one model succeeded and the other did not: p = {p_text(mcnemar)}.",
        f"Evidence so far: {times_text(e)} times as likely if the models differ as if they are the same. A winner is named at 20 times.",
        "Not enough pairs to tell: the difference is not clear yet." if e < 20 else f"{'B' if tally['onlyB'] > tally['onlyA'] else 'A'} is better than {'A' if tally['onlyB'] > tally['onlyA'] else 'B'} at 95 percent.",
    ]
    header = f"evaluator {evaluator} · lighting: {lighting or 'no note'} · criteria version {version} · seed {seed}"
    return lines, header


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", required=True)
    parser.add_argument("--screen", required=True)
    parser.add_argument("--a", required=True)
    parser.add_argument("--b", required=True)
    parser.add_argument("--ab", action="store_true")
    parser.add_argument("--pdf")
    args = parser.parse_args()
    screen = json.load(open(args.screen))
    cur = psycopg2.connect(args.db).cursor()
    a, b = runs_of(cur, args.a), runs_of(cur, args.b)
    print(f"{args.a}: {counts(a)}")
    print(f"{args.b}: {counts(b)}")

    wanted = []
    for name, runs in ((args.a, a), (args.b, b)):
        wanted += [(f"{name} / Outcomes", line) for line in outcomes_lines(runs)]
        wanted += [(f"{name} / Rescues", line) for line in rescue_lines(runs)]
    wanted += [("Compare", line) for line in compare_lines(a, b)]
    if args.ab:
        lines, header = ab_lines(cur)
        wanted += [("A/B", line) for line in lines]
        if not any(header in line for line in screen["A/B"]):
            wanted.append(("A/B", f"<a line holding: {header}>"))

    bad = 0
    for section, line in wanted:
        ok = line in screen.get(section, [])
        bad += not ok
        print(f"{'same' if ok else 'DIFFERENT'} | {section} | {line}")
    print(f"\n{len(wanted) - bad} of {len(wanted)} lines computed here are on the screen, character for character.")

    if args.pdf:
        from pypdf import PdfReader

        reader = PdfReader(args.pdf)
        text = " ".join(" ".join(page.extract_text() for page in reader.pages).split())
        missing = [(s, line) for s, lines in screen.items() if not s.startswith(args.b + " /") for line in lines if " ".join(line.split()) not in text]
        print(f"\nThe exported report has {len(reader.pages)} page. Lines of the screen missing from its text: {len(missing)}")
        for s, line in missing:
            print(f"MISSING | {s} | {line}")
        computed_missing = [line for s, line in wanted if not s.startswith(args.b + " /") and not line.startswith("<") and " ".join(line.split()) not in text]
        print(f"Lines computed here missing from the report: {len(computed_missing)}")
        for line in computed_missing:
            print(f"MISSING | {line}")
        bad += len(missing) + len(computed_missing) + (len(reader.pages) != 1)
    sys.exit(1 if bad else 0)


main()
