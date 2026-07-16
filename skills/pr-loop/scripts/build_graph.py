#!/usr/bin/env python3
"""Build the 1-hop impact graph for the current branch's diff. Zero LLM tokens.

Nodes: classes/functions whose lines actually changed (hunk-level via diff_symbols,
status added/modified) plus their 1-hop neighbors — src files that import a changed
module or reference a changed symbol (status impacted). Edges: imports / references.
Hunk-level keeps the graph readable on broad-file refactors.

Repo-agnostic: the source root, default branch, and (optional) package prefix used to
collapse the human-facing overview come from the pr-loop config (see _config.py).

Usage: build_graph.py [--base <ref>] [--out graph.json]
Output schema:
{
  "nodes": [{"id": "module.Symbol", "file": "src/...", "kind": "class|function|module",
             "status": "added|modified|impacted", "doc": "first docstring line",
             "dependents": ["impacted.module", ...]}],
  "edges": [{"src": "...", "dst": "...", "kind": "imports|references"}],
  "overview": {"nodes": [{"id", "label", "status"}],
               "edges": [{"src", "dst", "count"}]}
}
"overview" collapses impacted modules into their top-level subpackage (relative to
paths.package_prefix, or the first path segment) so the human-facing diagram stays small.
"""

from __future__ import annotations

import argparse
import json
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
PACKAGE_PREFIX = str(get(CONFIG, "paths.package_prefix", "") or "")
DEFAULT_BRANCH = str(get(CONFIG, "git.default_branch", "main"))


def module_path(src_file: Path) -> str:
    """Dotted module path with the src root stripped (src/a/b.py -> a.b)."""
    parts = src_file.with_suffix("").parts
    root_parts = Path(SRC_ROOT).parts
    if parts[: len(root_parts)] == root_parts:
        parts = parts[len(root_parts):]
    return ".".join(parts)


def file_existed_at(base: str, path: Path) -> bool:
    res = subprocess.run(
        ["git", "cat-file", "-e", f"{base}:{path}"], capture_output=True, cwd=REPO_ROOT
    )
    return res.returncode == 0


def _merge_base(branch: str) -> str:
    try:
        return git("merge-base", "HEAD", branch).strip()
    except subprocess.CalledProcessError:
        sys.exit(
            f"pr-loop: cannot find a merge-base with '{branch}'. "
            f"Fetch it (git fetch origin {branch}) or pass --base <ref>."
        )


def _validate_base(base: str) -> str:
    try:
        git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
    except subprocess.CalledProcessError:
        sys.exit(f"pr-loop: base ref '{base}' not found. Pass a valid --base <ref>.")
    return base


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default=None)
    parser.add_argument("--out", default="graph.json")
    args = parser.parse_args()

    base = _validate_base(args.base) if args.base else _merge_base(DEFAULT_BRANCH)
    changed = [
        Path(p)
        for p in git("diff", "--name-only", f"{base}...HEAD").splitlines()
        if p.startswith(SRC_PREFIX) and p.endswith(".py")
    ]
    if not changed:
        Path(args.out).write_text(json.dumps({"nodes": [], "edges": [], "overview": {"nodes": [], "edges": []}}, indent=2))
        print("no src changes; empty graph written")
        return 0

    nodes: dict[str, dict] = {}
    edges: list[dict] = []
    changed_modules: dict[str, Path] = {}
    changed_symbol_owner: dict[str, str] = {}  # symbol name -> node id

    def file_status(f: Path) -> str:
        if not (REPO_ROOT / f).exists():
            return "removed"
        return "modified" if file_existed_at(base, f) else "added"

    for f in changed:
        mod = module_path(f)
        changed_modules[mod] = f
        status = file_status(f)
        # A module node per changed file: gives `imports` edges (dst = module) a real target and
        # keeps deletion-only / module-level-only changes visible instead of vanishing.
        nodes[mod] = {
            "id": mod, "file": str(f), "kind": "module", "status": status,
            "doc": "", "dependents": [],
        }
        for name, kind, doc in changed_top_level_symbols(base, f):
            node_id = f"{mod}.{name}"
            nodes[node_id] = {
                "id": node_id, "file": str(f), "kind": kind, "status": status,
                "doc": doc, "dependents": [],
            }
            if not name.startswith("_"):
                changed_symbol_owner[name] = node_id

    # 1-hop neighbors: other src files importing changed modules / referencing changed symbols
    changed_set = set(changed)
    src_dir = REPO_ROOT / SRC_ROOT
    for src_file in src_dir.rglob("*.py"):
        rel = src_file.relative_to(REPO_ROOT)
        if rel in changed_set:
            continue
        try:
            text = src_file.read_text()
        except OSError:
            continue
        mod = module_path(rel)
        for cmod in changed_modules:
            if cmod in text:
                nodes.setdefault(
                    mod, {"id": mod, "file": str(rel), "kind": "module", "status": "impacted"}
                )
                edges.append({"src": mod, "dst": cmod, "kind": "imports"})
        for sym, owner in changed_symbol_owner.items():
            if re.search(rf"\b{re.escape(sym)}\b", text):
                nodes.setdefault(
                    mod, {"id": mod, "file": str(rel), "kind": "module", "status": "impacted"}
                )
                edges.append({"src": mod, "dst": owner, "kind": "references"})

    # dedupe edges
    seen: set[tuple] = set()
    edges = [
        e for e in edges
        if (key := (e["src"], e["dst"], e["kind"])) not in seen and not seen.add(key)
    ]

    # per-symbol dependents (who references this changed symbol)
    for e in edges:
        if e["kind"] == "references" and e["dst"] in nodes:
            nodes[e["dst"]]["dependents"].append(e["src"])
    for n in nodes.values():
        if "dependents" in n:
            n["dependents"] = sorted(set(n["dependents"]))

    # ---- overview: collapse impacted modules into their top-level subpackage ----
    def group_of(mod: str) -> str:
        rest = mod[len(PACKAGE_PREFIX):] if PACKAGE_PREFIX and mod.startswith(PACKAGE_PREFIX) else mod
        parts = rest.split(".")
        return parts[0] if len(parts) > 1 else "core"

    def short(mod: str) -> str:
        return mod[len(PACKAGE_PREFIX):] if PACKAGE_PREFIX and mod.startswith(PACKAGE_PREFIX) else mod

    # Count changed *symbols* per changed module (exclude the synthetic module node itself).
    symbols_per_mod: dict[str, int] = {mod: 0 for mod in changed_modules}
    for n in nodes.values():
        if n["status"] != "impacted" and n["kind"] != "module":
            symbols_per_mod[module_path(Path(n["file"]))] += 1

    group_members: dict[str, set[str]] = {}
    for n in nodes.values():
        if n["status"] == "impacted":
            g = group_of(n["id"])
            group_members.setdefault(g, set()).add(n["id"])

    ov_nodes: dict[str, dict] = {}
    for mod, count in symbols_per_mod.items():
        status = file_status(changed_modules[mod])
        label_n = f"{count} changed" if count else ("removed" if status == "removed" else "module")
        ov_nodes[mod] = {"id": short(mod), "label": f"{short(mod)} · {label_n}", "status": status}
    for g, members in group_members.items():
        label = short(next(iter(members))) if len(members) == 1 else f"{g} · {len(members)} modules"
        ov_nodes[g] = {"id": g, "label": label, "status": "impacted"}

    ov_counts: dict[tuple[str, str], int] = {}
    for e in edges:
        dst_mod = e["dst"] if e["dst"] in changed_modules else ".".join(e["dst"].split(".")[:-1])
        if dst_mod not in changed_modules:
            continue
        key = (group_of(e["src"]), short(dst_mod))
        ov_counts[key] = ov_counts.get(key, 0) + 1
    ov_edges = [{"src": s, "dst": d, "count": c} for (s, d), c in sorted(ov_counts.items())]

    Path(args.out).write_text(
        json.dumps(
            {
                "nodes": sorted(nodes.values(), key=lambda n: n["id"]),
                "edges": edges,
                "overview": {"nodes": sorted(ov_nodes.values(), key=lambda n: n["id"]), "edges": ov_edges},
            },
            indent=2,
        )
    )
    print(
        f"graph: {len(nodes)} nodes, {len(edges)} edges; "
        f"overview: {len(ov_nodes)} nodes, {len(ov_edges)} edges -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
