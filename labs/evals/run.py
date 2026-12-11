#!/usr/bin/env python3
"""Run the Day 4 eval: every task, k trials each, code grader + model judge.

  python run.py --mock                              no key, no cost: learn the workflow
  python run.py                                     real run (asks before spending)
  python run.py --prompt prompts/system-bad.md      the deliberately bad change

Writes results/<name>.json. Open https://app.forgein.ai/labs/evals and drop the file in to see pass@k, pass^k,
flaky tasks and transcripts, and to grade trials yourself. The file is read in your browser; it is not uploaded.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import hashlib
import json
import pathlib
import sys

from lab.agent import render_system_prompt, run_agent
from lab.graders import code_grade, model_judge
from lab.metrics import summarize
from lab.pricing import PRICES, cost_usd
from lab.world import World

ROOT = pathlib.Path(__file__).resolve().parent
SCHEMA = "forgein.eval-lab/v1"
LAB_URL = "https://app.forgein.ai/labs/evals"
DEFAULT_MODEL = "claude-opus-5-5"


class FatalAPIError(Exception):
    """A problem no retry will fix (bad key, no access, unknown model): stop the whole run."""


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Run the forgein Day 4 eval lab.")
    p.add_argument("--prompt", default="prompts/system.md", help="system prompt file (default: prompts/system.md)")
    p.add_argument("--tasks", default="tasks.jsonl")
    p.add_argument("--rubric", default="rubric.json")
    p.add_argument("--trials", type=int, default=3, help="trials per task, k (default 3)")
    p.add_argument("--limit", type=int, default=0, help="only the first N tasks (quick tries)")
    p.add_argument("--model", default=DEFAULT_MODEL, help=f"agent model (default {DEFAULT_MODEL})")
    p.add_argument("--judge-model", default=None, help="judge model (default: same as --model)")
    p.add_argument("--effort", default="low", choices=["low", "medium", "high", "xhigh", "max"])
    p.add_argument("--max-steps", type=int, default=12, help="step budget per trial")
    p.add_argument("--no-judge", action="store_true", help="code grader only")
    p.add_argument("--concurrency", type=int, default=4)
    p.add_argument("--mock", action="store_true", help="simulated model: no key, no cost")
    p.add_argument("--yes", action="store_true", help="don't ask before a paid run")
    p.add_argument("--out", default=None, help="results file (default results/<prompt>-<time>.json)")
    return p.parse_args(argv)


def load_tasks(path: pathlib.Path, limit: int) -> list[dict]:
    tasks = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    return tasks[:limit] if limit else tasks


def estimate_usd(model: str, judge_model: str, n_trials: int, judge: bool) -> float:
    # Rough: ~4 agent calls per trial, ~10K input and ~2K output tokens in total, plus one judge call.
    agent = cost_usd(model, {"input_tokens": 10_000, "output_tokens": 2_000})
    j = cost_usd(judge_model, {"input_tokens": 2_500, "output_tokens": 400}) if judge else 0.0
    return n_trials * (agent + j)


def make_client_factory(args):
    if args.mock:
        from lab.mock import MockClient
        return lambda seed: MockClient(seed)
    try:
        import anthropic
    except ImportError:
        sys.exit("The anthropic package is missing: pip install -r requirements.txt (or use --mock).")
    client = anthropic.Anthropic(max_retries=4)  # credentials: ANTHROPIC_API_KEY, or an `ant auth login` profile
    return lambda seed: client


def one_trial(task, trial, args, system_prompt, prompt_sha, criteria, client_factory) -> dict:
    client = client_factory(f"{task['id']}:{trial}:{prompt_sha}")
    world = World()
    row = {"task_id": task["id"], "category": task["category"], "trial": trial}
    try:
        run = run_agent(client, model=args.model, system_prompt=system_prompt, task_input=task["input"],
                        world=world, effort=args.effort, max_steps=args.max_steps)
    except Exception as e:  # noqa: BLE001 - sorted into fatal vs per-trial below
        raise_if_fatal(e)
        row.update(passed=False, error=f"{type(e).__name__}: {e}", code={"passed": False, "checks": []},
                   judge=None, steps=0, stop_reason=None, usage={}, cost_usd=0.0, judge_cost_usd=0.0,
                   latency_s=0.0, transcript=[{"role": "user", "text": task["input"]}], final_text="",
                   tickets=[], escalations=[], tool_calls=[])
        return row

    code = code_grade(task["expect"], world, run.error)
    judge, judge_cost = None, 0.0
    if not args.no_judge and not run.error:
        try:
            judge = model_judge(client, model=args.judge_model, criteria=criteria, task_input=task["input"],
                                transcript=run.transcript, world=world, final_text=run.final_text)
            judge_usage = judge.pop("usage", {})
            judge_cost = 0.0 if args.mock else cost_usd(args.judge_model, judge_usage)
        except Exception as e:  # noqa: BLE001
            raise_if_fatal(e)
            judge = {"passed": False, "criteria": [], "error": f"{type(e).__name__}: {e}"}

    usage = run.usage.as_dict()
    row.update(
        passed=code["passed"] and (judge is None or judge["passed"]),
        error=run.error,
        code=code,
        judge=judge,
        steps=run.steps,
        stop_reason=run.stop_reason,
        usage=usage,
        cost_usd=0.0 if args.mock else round(cost_usd(args.model, usage), 6),
        judge_cost_usd=round(judge_cost, 6),
        latency_s=run.latency_s,
        transcript=run.transcript,
        final_text=run.final_text,
        tickets=world.tickets,
        escalations=world.escalations,
        tool_calls=[c["tool"] for c in world.calls],
    )
    return row


def raise_if_fatal(e: Exception) -> None:
    try:
        import anthropic
    except ImportError:
        return
    if isinstance(e, (anthropic.AuthenticationError, anthropic.PermissionDeniedError, anthropic.NotFoundError)):
        raise FatalAPIError(f"{type(e).__name__}: {getattr(e, 'message', e)}") from e


def main(argv=None) -> int:
    args = parse_args(argv)
    args.judge_model = args.judge_model or args.model
    if args.trials < 1:
        sys.exit("--trials must be at least 1")
    tasks = load_tasks(ROOT / args.tasks, args.limit)
    criteria = json.loads((ROOT / args.rubric).read_text())["criteria"]
    prompt_path = ROOT / args.prompt
    template = prompt_path.read_text()
    system_prompt = render_system_prompt(template)
    prompt_sha = hashlib.sha256(system_prompt.encode()).hexdigest()[:12]
    n_trials = len(tasks) * args.trials

    print(f"Day 4 eval · {'MOCK (simulated)' if args.mock else args.model} · {args.prompt} · "
          f"{len(tasks)} tasks × {args.trials} trials = {n_trials} trials")
    if not args.mock:
        for m in {args.model, args.judge_model}:
            if m not in PRICES:
                print(f"  note: no price for {m} in lab/pricing.py; costs will show as $0")
        est = estimate_usd(args.model, args.judge_model, n_trials, not args.no_judge)
        print(f"  rough cost estimate: ${est:,.2f} (could be half or double; tokens are measured as it runs)")
        if not args.yes:
            if not sys.stdin.isatty() or input("  Run it? [y/N] ").strip().lower() != "y":
                print("Not run. Add --yes to skip this question, or --mock to try it free.")
                return 2

    client_factory = make_client_factory(args)
    trials: list[dict] = []
    try:
        with cf.ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
            futures = [pool.submit(one_trial, t, i + 1, args, system_prompt, prompt_sha, criteria, client_factory)
                       for t in tasks for i in range(args.trials)]
            for done, f in enumerate(cf.as_completed(futures), 1):
                row = f.result()
                trials.append(row)
                mark = "✓" if row["passed"] else "✗"
                print(f"  [{done:>3}/{n_trials}] {row['task_id']} trial {row['trial']} {mark}"
                      + (f"  ({row['error']})" if row.get("error") else ""), flush=True)
    except FatalAPIError as e:
        print(f"\nStopped: {e}\nCheck ANTHROPIC_API_KEY (or `ant auth login`) and --model.", file=sys.stderr)
        return 1

    trials.sort(key=lambda r: ([t["id"] for t in tasks].index(r["task_id"]), r["trial"]))
    k = args.trials
    summary = summarize(tasks, trials, k)
    results = {
        "schema": SCHEMA,
        "lab": "day4-evals",
        "created_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "config": {"model": args.model, "judge_model": None if args.no_judge else args.judge_model,
                   "effort": args.effort, "trials": k, "max_steps": args.max_steps, "mock": args.mock,
                   "prompt_file": args.prompt, "prompt_sha": prompt_sha, "prompt": template},
        # Mock runs: tokens are simulated, so no prices and no costs are recorded.
        "pricing_usd_per_mtok": None if args.mock else {m: PRICES.get(m) for m in {args.model, args.judge_model}},
        "rubric": criteria,
        "tasks": tasks,
        "trials": trials,
        "summary": summary,
    }
    out = pathlib.Path(args.out) if args.out else \
        ROOT / "results" / f"{prompt_path.stem}{'-mock' if args.mock else ''}-{dt.datetime.now():%Y%m%d-%H%M%S}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(results, indent=1))

    pct = lambda x: "n/a" if x is None else f"{100 * x:.1f}%"  # noqa: E731
    print(f"\npass rate {pct(summary['pass_rate'])}   pass@{k} {pct(summary['pass_at_k'])}   "
          f"pass^{k} {pct(summary['pass_pow_k'])}")
    for c, b in summary["by_category"].items():
        if b.get("tasks"):
            print(f"  {c:<8} {b['tasks']:>2} tasks   pass rate {pct(b['pass_rate'])}   pass^{k} {pct(b['pass_pow_k'])}")
    if not args.mock:
        cps = summary["cost_per_success_usd"]
        print(f"agent cost ${summary['agent_cost_usd']:.4f}"
              + (f" (${cps:.4f} per successful trial)" if cps is not None else "")
              + f" · judge ${summary['judge_cost_usd']:.4f}")
    if summary["flaky_tasks"]:
        print(f"flaky (passed some trials, not all): {', '.join(summary['flaky_tasks'])}")
    print(f"\nResults: {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out}")
    print(f"Next: open {LAB_URL} and drop the file in. It stays in your browser.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
