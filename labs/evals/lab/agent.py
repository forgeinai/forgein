"""The Day 2 agent: a tool-calling loop with no framework.

The model proposes; this loop disposes. It sends the conversation, runs the tools the model asks for, appends the
results, and repeats until the model stops asking or the step budget runs out. Everything the eval needs (final
reply, tool calls, tokens) is recorded on the way.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field

from .world import SEVERITY_GUIDE, TOOLS, World

MAX_TOOL_RESULT_CHARS = 2000  # what the transcript keeps; the model always gets the full result


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0

    def add(self, u) -> None:
        self.input_tokens += getattr(u, "input_tokens", 0) or 0
        self.output_tokens += getattr(u, "output_tokens", 0) or 0
        self.cache_read_input_tokens += getattr(u, "cache_read_input_tokens", 0) or 0
        self.cache_creation_input_tokens += getattr(u, "cache_creation_input_tokens", 0) or 0

    def as_dict(self) -> dict:
        return dict(self.__dict__)


@dataclass
class AgentRun:
    final_text: str = ""
    stop_reason: str | None = None
    error: str | None = None
    steps: int = 0
    usage: Usage = field(default_factory=Usage)
    transcript: list[dict] = field(default_factory=list)
    latency_s: float = 0.0


def render_system_prompt(template: str) -> str:
    return template.replace("{severity_guide}", SEVERITY_GUIDE)


def run_agent(client, *, model: str, system_prompt: str, task_input: str, world: World,
              effort: str = "low", max_steps: int = 12) -> AgentRun:
    run = AgentRun()
    started = time.monotonic()
    messages: list[dict] = [{"role": "user", "content": task_input}]
    run.transcript.append({"role": "user", "text": task_input})

    for step in range(1, max_steps + 1):
        run.steps = step
        response = client.messages.create(
            model=model,
            max_tokens=16000,
            system=system_prompt,
            tools=TOOLS,
            messages=messages,
            output_config={"effort": effort},
            cache_control={"type": "ephemeral"},  # tools + system are identical on every call: cache them
        )
        run.usage.add(response.usage)
        run.stop_reason = response.stop_reason

        text = "\n".join(b.text for b in response.content if b.type == "text").strip()
        tool_uses = [b for b in response.content if b.type == "tool_use"]
        if text:
            run.transcript.append({"role": "assistant", "text": text})

        if response.stop_reason == "refusal":
            details = getattr(response, "stop_details", None)
            run.error = f"refusal ({getattr(details, 'category', None) or 'no category'})"
            break
        if response.stop_reason == "max_tokens":
            run.error = "hit max_tokens"
            break

        # Keep the assistant turn exactly as returned (thinking blocks included); the API needs it unchanged.
        messages.append({"role": "assistant", "content": response.content})

        if response.stop_reason != "tool_use" or not tool_uses:
            run.final_text = text
            break

        results = []
        for tu in tool_uses:
            output, is_error = world.call(tu.name, dict(tu.input))
            run.transcript.append({"role": "tool", "tool": tu.name, "input": dict(tu.input),
                                   "output": output[:MAX_TOOL_RESULT_CHARS], "is_error": is_error})
            result = {"type": "tool_result", "tool_use_id": tu.id, "content": output}
            if is_error:
                result["is_error"] = True
            results.append(result)
        # All results for one turn go back in a single user message.
        messages.append({"role": "user", "content": results})
    else:
        run.error = f"step budget exceeded ({max_steps})"

    run.latency_s = round(time.monotonic() - started, 2)
    return run
