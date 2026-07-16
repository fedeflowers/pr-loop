#!/usr/bin/env python3
"""Locate and load the pr-loop config for the current repo. Zero LLM tokens.

Resolution order for the config file:
  1. $PR_LOOP_CONFIG (explicit path)
  2. <git-root>/.pr-loop/config.yaml
  3. <git-root>/pr-loop.config.yaml
  4. the skill's own config.example.yaml (generic defaults)

Parsing: PyYAML if importable, else a small indentation-based parser that covers the
subset used by config.example.yaml (nested maps, scalars, `- item` lists, `# comments`).
No third-party dependency is required to run the deterministic scripts.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = SKILL_DIR / "config.example.yaml"


def git_root() -> Path:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, check=True,
        ).stdout.strip()
        return Path(out)
    except (subprocess.CalledProcessError, FileNotFoundError):
        return Path.cwd()


def config_path() -> Path:
    env = os.environ.get("PR_LOOP_CONFIG")
    if env and Path(env).is_file():
        return Path(env)
    root = git_root()
    for candidate in (root / ".pr-loop" / "config.yaml", root / "pr-loop.config.yaml"):
        if candidate.is_file():
            return candidate
    return DEFAULT_CONFIG


def _strip(value: str) -> object:
    value = value.strip()
    if len(value) >= 2 and value[0] in "\"'" and value[-1] == value[0]:
        return value[1:-1]
    low = value.lower()
    if low in ("true", "false"):
        return low == "true"
    if low in ("null", "~", ""):
        return None
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    return value


def _strip_inline_comment(line: str) -> str:
    """Drop a trailing ' #...' comment, but only when '#' is not inside a quoted string."""
    in_quote = ""
    for i, ch in enumerate(line):
        if in_quote:
            if ch == in_quote:
                in_quote = ""
        elif ch in "\"'":
            in_quote = ch
        elif ch == "#" and (i == 0 or line[i - 1] == " "):
            return line[:i]
    return line


def _mini_yaml(text: str) -> dict:
    """Recursive-descent parser for the config.example.yaml subset (2-space indents, maps + lists).

    Used only when PyYAML is unavailable. Handles nested maps, `- item` lists under a key,
    scalar type coercion, and inline/full-line comments — enough for the pr-loop config shape.
    """
    toks: list[tuple[int, str]] = []
    for raw in text.splitlines():
        stripped = raw.lstrip(" ")
        if not stripped or stripped.startswith("#"):
            continue
        content = _strip_inline_comment(raw).rstrip()
        if not content.strip():
            continue
        toks.append((len(raw) - len(stripped), content.strip()))

    def parse_block(i: int, indent: int) -> tuple[object, int]:
        # A block is a list if its first token is a `- ` item, else a map.
        if toks[i][1].startswith("- "):
            items: list[object] = []
            while i < len(toks) and toks[i][0] >= indent and toks[i][1].startswith("- "):
                items.append(_strip(toks[i][1][2:]))
                i += 1
            return items, i
        node: dict = {}
        while i < len(toks) and toks[i][0] >= indent:
            _, content = toks[i]
            key, _sep, value = content.partition(":")
            key, value = key.strip(), value.strip()
            if value == "":
                if i + 1 < len(toks) and toks[i + 1][0] > indent:
                    child, i = parse_block(i + 1, toks[i + 1][0])
                    node[key] = child
                else:
                    node[key] = None
                    i += 1
            else:
                node[key] = _strip(value)
                i += 1
        return node, i

    if not toks:
        return {}
    result, _ = parse_block(0, toks[0][0])
    return result if isinstance(result, dict) else {}


def load() -> dict:
    path = config_path()
    text = path.read_text()
    try:
        import yaml  # type: ignore

        data = yaml.safe_load(text) or {}
    except ImportError:
        data = _mini_yaml(text)
    data.setdefault("_config_path", str(path))
    return data


def get(data: dict, dotted: str, default: object = None) -> object:
    node: object = data
    for part in dotted.split("."):
        if isinstance(node, dict) and part in node:
            node = node[part]
        else:
            return default
    return node


if __name__ == "__main__":
    import json

    print(json.dumps(load(), indent=2))
