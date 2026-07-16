#!/usr/bin/env python3
"""Shared helper: extract the top-level symbols whose lines actually changed in the diff.

Hunk-level precision matters: a broad refactor may touch a file, but if only one method
changed, tests referencing unrelated symbols in that file must not be selected. Used by
select_integration_tests.py and build_graph.py. Repo-agnostic — no language assumptions
beyond Python source for symbol extraction.
"""

from __future__ import annotations

import ast
import re
import subprocess
import sys
from pathlib import Path


def _repo_root() -> Path:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, check=True,
        ).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        sys.exit("pr-loop: not inside a git repository (run from your project root).")
    return Path(out)


REPO_ROOT = _repo_root()
HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], capture_output=True, text=True, check=True, cwd=REPO_ROOT
    ).stdout


def changed_line_ranges(base: str, path: Path) -> list[tuple[int, int]]:
    """[(start, end_inclusive)] of NEW-file line ranges changed vs base."""
    ranges = []
    for line in git("diff", "-U0", f"{base}...HEAD", "--", str(path)).splitlines():
        m = HUNK_RE.match(line)
        if m:
            start = int(m.group(1))
            count = int(m.group(2) or "1")
            if count:
                ranges.append((start, start + count - 1))
    return ranges


def changed_top_level_symbols(base: str, path: Path) -> list[tuple[str, str, str]]:
    """(name, kind, doc_first_line) for top-level classes/functions overlapping a changed hunk."""
    ranges = changed_line_ranges(base, path)
    if not ranges:
        return []
    try:
        tree = ast.parse((REPO_ROOT / path).read_text())
    except (SyntaxError, OSError):
        return []
    out = []
    for node in tree.body:
        if not isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        lo, hi = node.lineno, node.end_lineno or node.lineno
        if any(s <= hi and e >= lo for s, e in ranges):
            kind = "class" if isinstance(node, ast.ClassDef) else "function"
            doc = ast.get_docstring(node) or ""
            out.append((node.name, kind, doc.strip().splitlines()[0] if doc else ""))
    return out
