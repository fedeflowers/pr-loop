#!/usr/bin/env python3
"""Initialise a pr-loop run directory and its markdown mailbox. Zero LLM tokens.

Creates <run_dir>/runs/<run-id>/ with the mailbox files seeded from the templates in
../mailbox/, and ensures the run root is git-ignored locally (never committed).

The mailbox is how the pr-graph nodes coordinate: single-instance nodes (planner, leads,
integrator, reporter) own these files; fan-out agents write only their own scratch file
under impl/ or verify/ (and repro tests under repro/), which is why nothing here needs locking.

Usage: init_run.py <run-id> [--mode <label>]
Prints the absolute run directory path.
"""

from __future__ import annotations

import argparse
import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _config import get, load  # noqa: E402
from diff_symbols import REPO_ROOT  # noqa: E402

SKILL_DIR = Path(__file__).resolve().parent.parent
MAILBOX_DIR = SKILL_DIR / "mailbox"
MAILBOX = [
    "GOAL.md", "PLAN.md", "IMPLEMENTATION.md", "VERDICT.md", "HISTORY.md", "STATE.md", "LOG.md", "backlog.md",
]
# Scratch dirs owned by the fan-out agents: impl/ and verify/ take one file per agent, repro/ takes
# the failing tests behind blockers. Seeded here so an agent writing with a plain shell redirect
# (`cat > .../verify/x.md`) does not fail on a missing parent.
SCRATCH_DIRS = ["impl", "verify", "repro"]


def ensure_git_excluded(run_root: Path) -> None:
    """Add the run root to .git/info/exclude (local-only) so artifacts never get committed."""
    exclude = REPO_ROOT / ".git" / "info" / "exclude"
    rel = run_root.relative_to(REPO_ROOT) if run_root.is_relative_to(REPO_ROOT) else run_root
    entry = f"/{rel}/"
    if exclude.parent.is_dir():
        existing = exclude.read_text() if exclude.exists() else ""
        if entry not in existing:
            exclude.write_text(existing + ("" if existing.endswith("\n") or not existing else "\n") + entry + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("run_id")
    parser.add_argument("--mode", default=None, help="label recorded in the mailbox header (default: modes.default)")
    args = parser.parse_args()

    config = load()
    run_root = REPO_ROOT / str(get(config, "paths.run_dir", ".pr-loop/runs"))
    mode = args.mode or str(get(config, "modes.default", "graph"))
    run_dir = run_root / args.run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    subs = {"{{RUN_ID}}": args.run_id, "{{MODE}}": mode, "{{TIMESTAMP}}": now,
            "{{PRODUCT}}": str(get(config, "product_name", "pr-loop"))}
    for name in MAILBOX:
        dst = run_dir / name
        if dst.exists():
            continue
        tmpl = MAILBOX_DIR / f"{Path(name).stem}.template.md"
        text = tmpl.read_text() if tmpl.exists() else f"# {name}\n"
        for k, v in subs.items():
            text = text.replace(k, v)
        dst.write_text(text)

    for name in SCRATCH_DIRS:
        (run_dir / name).mkdir(exist_ok=True)

    # Exclude only the run artifacts dir (e.g. /.pr-loop/runs/) — NOT its parent, so a
    # user-authored .pr-loop/config.yaml stays visible to git.
    ensure_git_excluded(run_root)
    print(str(run_dir.resolve()))
    print(f"# mode={mode} · seeded {len(MAILBOX)} mailbox files + {len(SCRATCH_DIRS)} scratch dirs", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
