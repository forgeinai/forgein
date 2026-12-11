"""pass@k, pass^k, cost per successful task, and judge-human agreement.

With n trials of a task and c successes:
  pass@k  = 1 - C(n-c, k) / C(n, k)   chance that at least one of k trials succeeds
  pass^k  = C(c, k) / C(n, k)          chance that all k trials succeed
Both are averaged over tasks. With n == k they reduce to "any trial passed" and "every trial passed".
"""
from __future__ import annotations

from collections import defaultdict
from math import comb


def pass_at_k(n: int, c: int, k: int) -> float:
    if k > n:
        raise ValueError("k cannot exceed the number of trials")
    if n - c < k:
        return 1.0
    return 1.0 - comb(n - c, k) / comb(n, k)


def pass_pow_k(n: int, c: int, k: int) -> float:
    if k > n:
        raise ValueError("k cannot exceed the number of trials")
    return comb(c, k) / comb(n, k)


def summarize(tasks: list[dict], trials: list[dict], k: int) -> dict:
    by_task: dict[str, list[dict]] = defaultdict(list)
    for t in trials:
        by_task[t["task_id"]].append(t)
    cat = {t["id"]: t["category"] for t in tasks}

    def block(task_ids: list[str]) -> dict:
        rows = [by_task[i] for i in task_ids if by_task[i]]
        if not rows:
            return {"tasks": 0}
        n_trials = sum(len(r) for r in rows)
        passed = sum(sum(1 for t in r if t["passed"]) for r in rows)
        usable = [r for r in rows if len(r) >= k]
        return {
            "tasks": len(rows),
            "trials": n_trials,
            "pass_rate": passed / n_trials,
            "pass_at_k": sum(pass_at_k(len(r), sum(t["passed"] for t in r), k) for r in usable) / len(usable) if usable else None,
            "pass_pow_k": sum(pass_pow_k(len(r), sum(t["passed"] for t in r), k) for r in usable) / len(usable) if usable else None,
        }

    ids = [t["id"] for t in tasks]
    agent_cost = sum(t.get("cost_usd", 0.0) for t in trials)
    judge_cost = sum(t.get("judge_cost_usd", 0.0) for t in trials)
    successes = sum(1 for t in trials if t["passed"])
    flaky = sorted(i for i, r in by_task.items() if 0 < sum(t["passed"] for t in r) < len(r))
    return {
        "k": k,
        **block(ids),
        "by_category": {c: block([i for i in ids if cat[i] == c]) for c in ("typical", "edge", "refuse")},
        "agent_cost_usd": round(agent_cost, 4),
        "judge_cost_usd": round(judge_cost, 4),
        "cost_per_success_usd": round(agent_cost / successes, 4) if successes else None,
        "flaky_tasks": flaky,
    }


def agreement(pairs: list[tuple[bool, bool]]) -> dict:
    """Judge vs human on the same items: raw agreement and Cohen's kappa."""
    n = len(pairs)
    if not n:
        return {"n": 0, "agreement": None, "kappa": None}
    agree = sum(1 for a, b in pairs if a == b) / n
    pa = sum(1 for a, _ in pairs if a) / n
    pb = sum(1 for _, b in pairs if b) / n
    expected = pa * pb + (1 - pa) * (1 - pb)
    kappa = None if expected == 1 else (agree - expected) / (1 - expected)
    return {"n": n, "agreement": agree, "kappa": kappa}
