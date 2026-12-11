#!/usr/bin/env python3
"""Fail the build when a change makes the agent worse.

  python gate.py results/baseline.json results/candidate.json

Recomputes the metrics from the trials in both files, prints what moved, and exits 1 if the chosen metric dropped
by more than --max-drop percentage points (default 2, as in Day 4). Tasks that passed fewer trials than before are
listed so you know which transcripts to read.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from collections import Counter

from lab.metrics import summarize

METRICS = {"pass_rate": "pass rate", "pass_at_k": "pass@k", "pass_pow_k": "pass^k"}


def load(path: str) -> dict:
    data = json.loads(pathlib.Path(path).read_text())
    if data.get("schema") != "forgein.eval-lab/v1":
        sys.exit(f"{path}: not a forgein eval-lab results file")
    return data


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Compare two eval runs and fail on a regression.")
    p.add_argument("baseline")
    p.add_argument("candidate")
    p.add_argument("--metric", choices=list(METRICS), default="pass_rate")
    p.add_argument("--max-drop", type=float, default=2.0, help="allowed drop in percentage points (default 2)")
    args = p.parse_args(argv)

    base, cand = load(args.baseline), load(args.candidate)
    if [t["id"] for t in base["tasks"]] != [t["id"] for t in cand["tasks"]]:
        sys.exit("The two runs used different task sets; compare runs of the same tasks.")
    k = min(base["config"]["trials"], cand["config"]["trials"])
    sb, sc = summarize(base["tasks"], base["trials"], k), summarize(cand["tasks"], cand["trials"], k)

    def pct(x):
        return "  n/a " if x is None else f"{100 * x:5.1f}%"

    print(f"baseline:  {args.baseline}  ({base['config']['prompt_file']}, {base['config']['model']})")
    print(f"candidate: {args.candidate}  ({cand['config']['prompt_file']}, {cand['config']['model']})\n")
    print(f"{'':<22}{'baseline':>10}{'candidate':>11}{'change':>9}")
    for key, label in METRICS.items():
        b, c = sb[key], sc[key]
        delta = "" if b is None or c is None else f"{100 * (c - b):+6.1f}"
        print(f"{label.replace('k', str(k)) if key != 'pass_rate' else label:<22}{pct(b):>10}{pct(c):>11}{delta:>9}")
    for cat in ("typical", "edge", "refuse"):
        b, c = sb["by_category"][cat], sc["by_category"][cat]
        if b.get("tasks"):
            print(f"  {cat:<20}{pct(b['pass_rate']):>10}{pct(c['pass_rate']):>11}"
                  f"{100 * (c['pass_rate'] - b['pass_rate']):+9.1f}")

    wins_b = Counter(t["task_id"] for t in base["trials"] if t["passed"])
    wins_c = Counter(t["task_id"] for t in cand["trials"] if t["passed"])
    worse = [i["id"] for i in base["tasks"] if wins_c[i["id"]] < wins_b[i["id"]]]
    if worse:
        print(f"\nPassed fewer trials than before: {', '.join(worse)}")

    b, c = sb[args.metric], sc[args.metric]
    drop = 100 * (b - c)
    if drop > args.max_drop:
        print(f"\nFAIL: {METRICS[args.metric]} dropped {drop:.1f} points (allowed {args.max_drop:g}).")
        return 1
    print(f"\nPASS: {METRICS[args.metric]} changed by {-drop:+.1f} points (allowed drop {args.max_drop:g}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
