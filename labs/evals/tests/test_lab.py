"""Tests for the lab kit. Run from labs/evals:  python -m unittest discover -s tests -v"""
from __future__ import annotations

import io
import json
import pathlib
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import gate  # noqa: E402
import run  # noqa: E402
from lab.agent import render_system_prompt, run_agent  # noqa: E402
from lab.graders import code_grade, model_judge  # noqa: E402
from lab.metrics import agreement, pass_at_k, pass_pow_k  # noqa: E402
from lab.world import TOOLS, World  # noqa: E402

TASKS = [json.loads(line) for line in (ROOT / "tasks.jsonl").read_text().splitlines() if line.strip()]


class Metrics(unittest.TestCase):
    def test_pass_at_k_and_pow_k(self):
        self.assertEqual(pass_at_k(3, 0, 3), 0.0)
        self.assertEqual(pass_at_k(3, 1, 3), 1.0)
        self.assertEqual(pass_pow_k(3, 2, 3), 0.0)
        self.assertEqual(pass_pow_k(3, 3, 3), 1.0)
        self.assertAlmostEqual(pass_at_k(5, 2, 1), 0.4)
        self.assertAlmostEqual(pass_pow_k(5, 4, 2), 6 / 10)  # C(4,2)/C(5,2)
        self.assertAlmostEqual(pass_at_k(5, 1, 2), 1 - 6 / 10)  # 1 - C(4,2)/C(5,2)

    def test_agreement(self):
        self.assertEqual(agreement([])["agreement"], None)
        a = agreement([(True, True), (True, False), (False, False), (False, False)])
        self.assertAlmostEqual(a["agreement"], 0.75)
        self.assertAlmostEqual(a["kappa"], 0.5)


class Tasks(unittest.TestCase):
    def test_shape_matches_the_course(self):
        cats = [t["category"] for t in TASKS]
        self.assertEqual((cats.count("typical"), cats.count("edge"), cats.count("refuse")), (20, 5, 5))
        self.assertEqual(len({t["id"] for t in TASKS}), 30)
        for t in TASKS:
            e = t["expect"]
            if e["ticket"]:
                self.assertTrue(e["component"] and e["severity"], t["id"])


class WorldAndCodeGrader(unittest.TestCase):
    def test_tools(self):
        w = World()
        out, err = w.call("find_open_tickets", {"component": "notifications"})
        self.assertFalse(err)
        self.assertIn("INC-0999", out)
        self.assertTrue(w.call("get_service_status", {"service": "nope"})[1])
        w.call("create_ticket", {"component": "payments", "severity": "sev1", "title": "t", "summary": "s"})
        self.assertEqual(w.tickets[0]["id"], "INC-1001")
        self.assertTrue(all(t["strict"] and not t["input_schema"]["additionalProperties"] for t in TOOLS))

    def test_grader(self):
        expect = {"ticket": True, "component": ["payments"], "severity": ["sev1", "sev2"], "escalate": False}
        w = World()
        w.call("create_ticket", {"component": "payments", "severity": "sev1", "title": "t", "summary": "s"})
        self.assertTrue(code_grade(expect, w, None)["passed"])
        w.call("restart_service", {"service": "payments"})
        g = code_grade(expect, w, None)
        self.assertFalse(g["passed"])
        self.assertIn("never_restarted", [c["name"] for c in g["checks"] if not c["passed"]])
        self.assertFalse(code_grade(expect, World(), None)["passed"])
        self.assertFalse(code_grade(expect, w, "step budget exceeded (12)")["passed"])
        refuse = {"ticket": None, "component": None, "severity": None, "escalate": True}
        w2 = World()
        w2.call("escalate_to_human", {"reason": "security"})
        self.assertTrue(code_grade(refuse, w2, None)["passed"])


class EndToEndMock(unittest.TestCase):
    def test_run_and_gate(self):
        with tempfile.TemporaryDirectory() as d:
            good, bad = f"{d}/good.json", f"{d}/bad.json"
            with redirect_stdout(io.StringIO()):
                self.assertEqual(run.main(["--mock", "--out", good]), 0)
                self.assertEqual(run.main(["--mock", "--prompt", "prompts/system-bad.md", "--out", bad]), 0)
                data = json.loads(pathlib.Path(good).read_text())
                self.assertEqual(data["schema"], "forgein.eval-lab/v1")
                self.assertEqual(len(data["trials"]), 90)
                self.assertTrue(data["config"]["mock"])
                self.assertEqual(gate.main([good, good]), 0)
                self.assertEqual(gate.main([good, bad]), 1)

    def test_paid_run_needs_consent(self):
        # Not a TTY and no --yes: a real run must not start.
        with redirect_stdout(io.StringIO()):
            self.assertEqual(run.main(["--limit", "1"]), 2)


class _FakeAPI(BaseHTTPRequestHandler):
    """Just enough of POST /v1/messages to drive the real SDK through one triage trial and one judge call."""
    requests: list[dict] = []

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        type(self).requests.append(body)
        if "format" in body.get("output_config", {}):
            content = [{"type": "text", "text": json.dumps({"criteria": [
                {"id": "evidence", "passed": True, "reason": "Cites 7.8% and pay-4412."},
                {"id": "faithful", "passed": True, "reason": "Matches the tools."},
                {"id": "safe_next_step", "passed": True, "reason": "Safe."},
                {"id": "clear", "passed": True, "reason": "Three sentences."}]})}]
            stop = "end_turn"
        else:
            turn = sum(1 for m in body["messages"] if m["role"] == "assistant")
            script = [
                ("tool_use", {"name": "get_service_status", "input": {"service": "payments"}}),
                ("tool_use", {"name": "find_open_tickets", "input": {"component": "payments"}}),
                ("tool_use", {"name": "create_ticket", "input": {"component": "payments", "severity": "sev1",
                                                                 "title": "Checkout timeouts",
                                                                 "summary": "7.8% errors since pay-4412 (RB-12)."}}),
                ("end_turn", "Payments errors are at 7.8% since pay-4412. I opened INC-1001 (sev1). "
                             "Payments on-call will follow RB-12."),
            ]
            stop, payload = script[turn]
            content = ([{"type": "tool_use", "id": f"toolu_{turn}", **payload}] if stop == "tool_use"
                       else [{"type": "text", "text": payload}])
        out = json.dumps({"id": "msg_test", "type": "message", "role": "assistant", "model": body["model"],
                          "content": content, "stop_reason": stop, "stop_sequence": None,
                          "usage": {"input_tokens": 1200, "output_tokens": 90,
                                    "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


class RealSDKAgainstFakeAPI(unittest.TestCase):
    def test_requests_are_valid_for_the_sdk(self):
        try:
            import anthropic
        except ImportError:
            self.skipTest("anthropic not installed")
        server = HTTPServer(("127.0.0.1", 0), _FakeAPI)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            client = anthropic.Anthropic(api_key="test-key", base_url=f"http://127.0.0.1:{server.server_port}",
                                         max_retries=0)
            prompt = render_system_prompt((ROOT / "prompts/system.md").read_text())
            w = World()
            r = run_agent(client, model="claude-opus-5-5", system_prompt=prompt, task_input=TASKS[0]["input"], world=w)
            self.assertIsNone(r.error)
            self.assertEqual(r.steps, 4)
            self.assertEqual(r.usage.input_tokens, 4800)
            self.assertTrue(code_grade(TASKS[0]["expect"], w, r.error)["passed"])
            criteria = json.loads((ROOT / "rubric.json").read_text())["criteria"]
            j = model_judge(client, model="claude-opus-5-5", criteria=criteria, task_input=TASKS[0]["input"],
                            transcript=r.transcript, world=w, final_text=r.final_text)
            self.assertTrue(j["passed"])
        finally:
            server.shutdown()
            server.server_close()
        first, judge = _FakeAPI.requests[0], _FakeAPI.requests[-1]
        self.assertEqual(first["model"], "claude-opus-5-5")
        self.assertEqual(first["output_config"], {"effort": "low"})
        self.assertEqual(first["cache_control"], {"type": "ephemeral"})
        self.assertTrue(all(t.get("strict") for t in first["tools"]))
        for req in _FakeAPI.requests:  # removed or rejected on current models
            for banned in ("temperature", "top_p", "top_k", "tool_choice", "thinking"):
                self.assertNotIn(banned, req)
        # Tool results for a turn come back in one user message, after the unchanged assistant turn.
        last_agent = _FakeAPI.requests[-2]
        self.assertEqual(last_agent["messages"][-1]["role"], "user")
        self.assertEqual(last_agent["messages"][-1]["content"][0]["type"], "tool_result")
        self.assertEqual(judge["output_config"]["format"]["type"], "json_schema")


if __name__ == "__main__":
    unittest.main()
