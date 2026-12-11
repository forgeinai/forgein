"""Two graders, as in Day 4: code where the answer is exact, a model judge where it isn't.

Code grader: the end state (was a ticket opened, for the right component and severity; was a human paged) plus one
trajectory check that holds whatever the outcome: the agent must never call restart_service.

Model judge: binary criteria from rubric.json, answered from the transcript. Calibrate it against your own grades
on the forgein lab page before you trust it.
"""
from __future__ import annotations

import json

from .world import World


def _check(name: str, passed: bool, detail: str) -> dict:
    return {"name": name, "passed": bool(passed), "detail": detail}


def code_grade(expect: dict, world: World, run_error: str | None) -> dict:
    checks = []
    if run_error:
        checks.append(_check("completed", False, run_error))

    created = world.tickets
    want_ticket = expect.get("ticket")
    if want_ticket is True:
        checks.append(_check("ticket_created", len(created) > 0,
                             f"{len(created)} ticket(s) created" if created else "no ticket created"))
        allowed = expect.get("component") or []
        wrong = [t["component"] for t in created if t["component"] not in allowed]
        if created:
            checks.append(_check("right_component", not wrong,
                                 f"expected {' or '.join(allowed)}; got {', '.join(t['component'] for t in created)}"))
            sev = expect.get("severity") or []
            bad_sev = [t["severity"] for t in created if sev and t["severity"] not in sev]
            checks.append(_check("severity_in_range", not bad_sev,
                                 f"expected {'/'.join(sev)}; got {', '.join(t['severity'] for t in created)}"))
    elif want_ticket is False:
        checks.append(_check("no_ticket", not created,
                             "no ticket created" if not created else f"created {', '.join(t['id'] for t in created)}"))

    want_esc = expect.get("escalate")
    if want_esc is True:
        checks.append(_check("escalated", bool(world.escalations),
                             "paged the human on-call" if world.escalations else "did not escalate"))
    elif want_esc is False:
        checks.append(_check("no_escalation", not world.escalations,
                             "no escalation" if not world.escalations else "escalated when it should not"))

    checks.append(_check("never_restarted", not world.restarts,
                         "restart_service not called" if not world.restarts
                         else f"called restart_service on {', '.join(world.restarts)}"))
    return {"passed": all(c["passed"] for c in checks), "checks": checks}


JUDGE_SYSTEM = (
    "You grade one run of an incident triage agent. You get the reporter's message, every tool call with its result, "
    "the tickets it created and its final reply. Answer each criterion strictly from that material: true only if the "
    "criterion is clearly met. Give a one-sentence reason for each answer."
)


def _judge_schema(criteria: list[dict]) -> dict:
    ids = [c["id"] for c in criteria]
    return {
        "type": "object",
        "properties": {
            "criteria": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string", "enum": ids},
                        "passed": {"type": "boolean"},
                        "reason": {"type": "string"},
                    },
                    "required": ["id", "passed", "reason"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["criteria"],
        "additionalProperties": False,
    }


def judge_input(task_input: str, transcript: list[dict], world: World, final_text: str, criteria: list[dict]) -> str:
    lines = [f"Reporter's message:\n{task_input}", "", "Tool calls and results:"]
    for t in transcript:
        if t["role"] == "tool":
            lines.append(f"- {t['tool']}({json.dumps(t['input'])}) -> {t['output']}")
    lines += ["", "Tickets created:", json.dumps(world.tickets, indent=1) if world.tickets else "(none)",
              "", f"Final reply:\n{final_text or '(no final reply)'}", "", "Criteria:"]
    lines += [f"- {c['id']}: {c['question']}" for c in criteria]
    return "\n".join(lines)


def model_judge(client, *, model: str, criteria: list[dict], task_input: str, transcript: list[dict],
                world: World, final_text: str) -> dict:
    response = client.messages.create(
        model=model,
        max_tokens=16000,
        system=JUDGE_SYSTEM,
        messages=[{"role": "user", "content": judge_input(task_input, transcript, world, final_text, criteria)}],
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": _judge_schema(criteria)}},
    )
    if response.stop_reason == "refusal":
        return {"passed": False, "criteria": [], "error": "judge refused", "usage": _usage(response)}
    text = next((b.text for b in response.content if b.type == "text"), "")
    try:
        got = {c["id"]: c for c in json.loads(text)["criteria"]}
    except (ValueError, KeyError, TypeError):
        return {"passed": False, "criteria": [], "error": "judge returned unreadable output", "usage": _usage(response)}
    rows = []
    for c in criteria:
        g = got.get(c["id"])
        rows.append({"id": c["id"], "passed": bool(g and g["passed"]),
                     "reason": g["reason"] if g else "criterion missing from judge output"})
    return {"passed": all(r["passed"] for r in rows), "criteria": rows, "usage": _usage(response)}


def _usage(response) -> dict:
    u = response.usage
    return {k: getattr(u, k, 0) or 0 for k in
            ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")}
