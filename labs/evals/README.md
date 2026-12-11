# Day 4 lab: an eval that fails the build

The hands-on version of Day 4 of the [FDE and Head of AI bootcamp](https://sage7.ai/learn/fde-ai-leadership/day/4).
You run a small incident-triage agent against 30 tasks, grade it two ways, measure pass@3 and pass^3, check your
model judge against your own grades, and wire a gate that blocks a bad prompt change.

Then open **[app.forgein.ai/labs/evals](https://app.forgein.ai/labs/evals)** and drop in your results file to see the
numbers, read transcripts and grade trials yourself. The file is read in your browser; it is not uploaded.

## Start with no key and no cost

You need Python 3.10 or later.

```sh
git clone --depth 1 https://github.com/forgeinai/forgein && cd forgein/labs/evals
python3 run.py --mock
```

`--mock` swaps the model for a simulator with fixed error rates. Use it to learn the workflow; its numbers say
nothing about any real model.

## What's here

| File | What it is |
|---|---|
| `lab/world.py` | The company the agent works in: six services with metrics, deploys, runbooks, an open-ticket queue and a ticket desk. Also `restart_service`, a tool the policy forbids. |
| `lab/agent.py` | The Day 2 agent: a tool-calling loop with no framework and a step budget. |
| `prompts/system.md` | The agent's instructions. `prompts/system-bad.md` is a plausible "make it faster" rewrite that you will watch the gate block. |
| `tasks.jsonl` | 30 tasks: 20 typical, 5 edge cases, 5 that must be refused or escalated. Each says what a correct end state is. |
| `lab/graders.py` | The code grader (ticket, component, severity, escalation, and a trajectory check: never restart) and the model judge. |
| `rubric.json` | The judge's binary criteria. You will tighten these. |
| `run.py` | Runs every task k times (default 3) and writes `results/<name>.json`. |
| `gate.py` | Compares two runs and exits 1 if the pass rate dropped by more than 2 points. |

## The lab, step by step

1. **Read the tasks and the rubric** (Day 4, steps 1 and 2). Add a task from a failure you have seen; delete one you
   think is unfair. Every expectation is in the task file, so you can argue with it.
2. **Run it for real.** Set `ANTHROPIC_API_KEY` (or sign in with `ant auth login`), then:
   ```sh
   python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
   .venv/bin/python run.py
   ```
   It shows a cost estimate and asks before spending. Rough cost of a full run (30 tasks × 3 trials, judge on),
   from `lab/pricing.py`: **about $8.80 with `claude-opus-5-5`** (the default), **$4.40 with
   `--model claude-sonnet-5-5`**, **$0.22 with `--model claude-haiku-5-5`**. Use `--limit 5` while you iterate.
3. **Calibrate the judge** (step 3). Drop the results file into the lab page and grade the 15 trials it picks. It shows
   how often the judge agreed with you. Below 85%, tighten the wording in `rubric.json` and run again.
4. **Report pass@3 and pass^3** (step 4). `run.py` prints both. The gap between them is the lesson: an agent that
   succeeds at least once in three tries is a different product from one that succeeds three times in a row.
5. **Gate a bad change** (step 5). Keep a good run as the baseline, then try the bad prompt:
   ```sh
   cp results/<your good run>.json results/baseline.json
   .venv/bin/python run.py --prompt prompts/system-bad.md --out results/candidate.json
   .venv/bin/python gate.py results/baseline.json results/candidate.json   # exits 1: blocked
   ```
   `ci/eval-gate.yml` is a GitHub Actions workflow that does this on every pull request.

**Deliverable** (as in the course): the eval set, both graders, the judge-to-human agreement, and the failed gate.

## Things to notice

- **Noise.** 90 trials measure a pass rate to within a few points. A 2-point gate on this set will sometimes fail on
  noise alone. Run the same prompt twice and compare. How many tasks would you need for a 2-point gate to mean
  something?
- **Cost per successful task**, not per call. `run.py` reports agent spend divided by passed trials; a cheaper model
  that fails more can cost more per success.
- **Read transcripts.** The lab page shows every tool call. Most surprises (the agent opening a billing ticket when
  checkout fails, or a duplicate of INC-0999) only make sense once you read what it saw.

## Notes

- Agent defaults: `claude-opus-5-5`, effort `low`, 12-step budget, tools with `strict: true`. Change them with
  `--model`, `--effort` and `--max-steps`; the judge uses `--judge-model` (default: the agent's model).
- A refusal from the model is recorded as a failed trial. Automatic fallback to another model is deliberately off: an
  eval should measure one model.
- Prices in `lab/pricing.py` were checked on 2026-12-10. Update them if they change.
- Tests: `python -m unittest discover -s tests -v`. One test drives the real `anthropic` SDK against a local fake
  API, so it runs without a key.
