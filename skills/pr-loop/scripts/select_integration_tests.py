#!/usr/bin/env python3
"""Select the integration tests relevant to the current branch's diff. Zero LLM tokens.

Strategy (deterministic):
  1. Hunk-level changed symbols (via diff_symbols) — NOT every symbol in a changed file,
     so broad-file refactors don't select the whole suite.
  2. A test file scores 2 per changed-symbol reference, 1 per changed-module import.
  3. Ranked by score, capped at --max files (default 8).
  4. Empty selection -> smoke set from the pr-loop config.

Repo-agnostic: src root, integration test dir, default branch, and the smoke set all come
from the pr-loop config (see _config.py).

Usage: select_integration_tests.py [--base <ref>] [--max N]
Prints one test path per line; pass the output to your test runner.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _config import get, load  # noqa: E402
from diff_symbols import REPO_ROOT, changed_top_level_symbols, git  # noqa: E402

CONFIG = load()
SRC_ROOT = str(get(CONFIG, "paths.src_root", "src")).strip("/")
SRC_PREFIX = SRC_ROOT + "/"
INTEGRATION_DIR = REPO_ROOT / str(get(CONFIG, "paths.integration_tests", "tests/integration"))
DEFAULT_BRANCH = str(get(CONFIG, "git.default_branch", "main"))


def module_path(src_file: Path) -> str:
    parts = src_file.with_suffix("").parts
    root_parts = Path(SRC_ROOT).parts
    if parts[: len(root_parts)] == root_parts:
        parts = parts[len(root_parts):]
    return ".".join(parts)


def smoke_set() -> list[str]:
    tests = get(CONFIG, "integration_smoke_set", []) or []
    return [str(t) for t in tests]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default=None, help="git base ref (default: merge-base with default branch)")
    parser.add_argument("--max", type=int, default=8, help="max test files to select")
    args = parser.parse_args()

    try:
        base = args.base or git("merge-base", "HEAD", DEFAULT_BRANCH).strip()
        git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
    except subprocess.CalledProcessError:
        ref = args.base or DEFAULT_BRANCH
        sys.exit(
            f"pr-loop: base ref '{ref}' not found. "
            f"Fetch it (git fetch origin {DEFAULT_BRANCH}) or pass a valid --base <ref>."
        )
    changed = [
        Path(p)
        for p in git("diff", "--name-only", f"{base}...HEAD").splitlines()
        if p.startswith(SRC_PREFIX) and p.endswith(".py")
    ]
    modules = {module_path(f) for f in changed}
    symbols: set[str] = set()
    for f in changed:
        symbols |= {name for name, *_ in changed_top_level_symbols(base, f) if not name.startswith("_")}

    scores: dict[str, int] = {}
    if symbols or modules:
        if INTEGRATION_DIR.is_dir():
            for test_file in sorted(INTEGRATION_DIR.rglob("test_*.py")):
                text = test_file.read_text(errors="ignore")
                score = sum(2 for s in symbols if re.search(rf"\b{re.escape(s)}\b", text))
                score += sum(1 for m in modules if m in text)
                if score:
                    scores[str(test_file.relative_to(REPO_ROOT))] = score

    selected = sorted(scores, key=lambda t: -scores[t])[: args.max]
    if not selected:
        # No src changes (e.g. docs-only) or no direct matches → documented smoke-set fallback.
        selected = smoke_set()
        print("# no direct matches — falling back to smoke set", file=sys.stderr)
    else:
        for t in selected:
            print(f"# score {scores[t]}: {t}", file=sys.stderr)

    if selected:
        print("\n".join(selected))
    return 0


if __name__ == "__main__":
    sys.exit(main())
