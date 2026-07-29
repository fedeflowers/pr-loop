#!/usr/bin/env python3
"""Run the pr-graph orchestration tests.

The graph in workflows/pr-graph.js is JavaScript executed by Claude Code's dynamic-
workflow runtime. These tests execute it against a stubbed runtime (tests/graph_harness.js)
so the control flow — loop on disagreement, stop on agreement, thrash guard, fan-out
shape — is verified without spending tokens or needing Claude Code running.

Engine: node if it is on PATH, otherwise an embedded QuickJS (pip package `quickjs`).
Both run the same plain-ES2020 harness and test files.

Usage:
    python3 tests/run_graph_tests.py            # auto-detect the engine
    python3 tests/run_graph_tests.py --engine quickjs
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
WORKFLOW = ROOT / "workflows" / "pr-graph.js"
HARNESS = HERE / "graph_harness.js"
TESTS = HERE / "test_graph.js"

# Wraps the harness + tests so either engine can report the same JSON blob.
DRIVER = """
runAllTests(WORKFLOW_SOURCE).then(function (results) {
  REPORT(JSON.stringify(results));
}, function (e) {
  REPORT(JSON.stringify([{ name: '<harness>', ok: false, error: String((e && e.stack) || e) }]));
});
"""


def sources() -> tuple[str, str, str]:
    for path in (WORKFLOW, HARNESS, TESTS):
        if not path.is_file():
            sys.exit(f"missing {path}")
    return WORKFLOW.read_text(), HARNESS.read_text(), TESTS.read_text()


def run_quickjs(workflow: str, harness: str, tests: str) -> list[dict]:
    try:
        import quickjs  # noqa: PLC0415
    except ImportError:
        sys.exit(
            "no JS engine available: install node, or `pip install quickjs`\n"
            "(or run: uv run --with quickjs python tests/run_graph_tests.py)"
        )

    ctx = quickjs.Context()
    ctx.set_memory_limit(512 * 1024 * 1024)
    ctx.set_max_stack_size(4 * 1024 * 1024)
    captured: list[str] = []
    ctx.add_callable("REPORT", captured.append)
    ctx.set("WORKFLOW_SOURCE", workflow)
    ctx.eval(harness)
    ctx.eval(tests)
    ctx.eval(DRIVER)

    # Drain the promise job queue; the graph is pure microtasks, so this terminates.
    for _ in range(2_000_000):
        if not ctx.execute_pending_job():
            break
    if not captured:
        sys.exit("the test driver never reported — the promise queue did not settle")
    return json.loads(captured[0])


def run_node(node: str, workflow: str, harness: str, tests: str) -> list[dict]:
    with tempfile.TemporaryDirectory() as tmp:
        entry = Path(tmp) / "entry.js"
        entry.write_text(
            "const WORKFLOW_SOURCE = "
            + json.dumps(workflow)
            + ";\nconst REPORT = (s) => console.log('@@REPORT@@' + s);\n"
            + harness
            + "\n"
            + tests
            + "\n"
            + DRIVER
        )
        proc = subprocess.run([node, str(entry)], capture_output=True, text=True)
    for line in proc.stdout.splitlines():
        if line.startswith("@@REPORT@@"):
            return json.loads(line[len("@@REPORT@@") :])
    sys.exit(f"node produced no report\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["auto", "node", "quickjs"], default="auto")
    args = parser.parse_args()

    workflow, harness, tests = sources()
    node = shutil.which("node")
    engine = args.engine
    if engine == "auto":
        engine = "node" if node else "quickjs"
    if engine == "node" and not node:
        sys.exit("--engine node requested but node is not on PATH")

    print(f"pr-graph orchestration tests · engine: {engine}\n")
    results = run_node(node, workflow, harness, tests) if engine == "node" else run_quickjs(workflow, harness, tests)

    failed = [r for r in results if not r.get("ok")]
    for r in results:
        print(("  ok   " if r.get("ok") else "  FAIL ") + r["name"])
        if not r.get("ok"):
            print("         " + str(r.get("error", "")).replace("\n", "\n         "))

    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
