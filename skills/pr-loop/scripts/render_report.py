#!/usr/bin/env python3
"""Render report.html from a pr-loop run directory. Zero LLM tokens.

Usage: render_report.py <run_dir> [--open]

Expects in <run_dir>:
  report_data.json  — assembled by the orchestrator:
    {
      "title": str, "product": str|null, "issue_url": str|null, "branch": str,
      "mode": "graph", "ship_state": "SHIP|BLOCKED|ITERATE",
      "spec": [{"id": int, "text": str, "status": "pass|fail", "proving_test": str}],
      "concept_primer": [{"api": str, "what": str, "why_used": str, "doc_url": str}],
      "change_cards": [{"symbol", "kind", "status", "what", "why", "impact", "verdict"}],
      "agents_md_compliance": [{"rule", "status", "evidence"}],
      "adversarial_attempts": [{"attack", "result"}],
      "iterations": [{"n": int, "summary": str}],
      "integration": {"auth": str, "selected": [str], "why": str, "result": str},
      "unit_test_log": str, "lint_log": str
    }
  graph.json        — from build_graph.py
  graph_run.json    — the pr-graph script's own decision trace, written verbatim by the
                      reporter node: rounds, gate results, checks, and the refutation
                      votes behind every candidate blocker. Renders as section 7b.
  (optional) mailbox files GOAL.md / PLAN.md / IMPLEMENTATION.md / VERDICT.md / HISTORY.md / STATE.md / LOG.md

Writes <run_dir>/report.html — single file, opens via file://. Mermaid + marked load from
CDN; offline falls back to a <pre>. With --open the report is opened in the default browser
(used by the skill when the change is ready to ship).
"""

from __future__ import annotations

import argparse
import html
import json
import webbrowser
from pathlib import Path

BADGE = {"added": "#16a34a", "modified": "#2563eb", "impacted": "#d97706", "removed": "#dc2626",
         "pass": "#16a34a", "fail": "#dc2626", "ok": "#16a34a", "blocker": "#dc2626",
         "n/a": "#6b7280", "survived": "#16a34a",
         "SHIP": "#16a34a", "ITERATE": "#d97706", "BLOCKED": "#dc2626"}

MAILBOX_FILES = ["GOAL.md", "PLAN.md", "IMPLEMENTATION.md", "VERDICT.md", "HISTORY.md", "STATE.md", "LOG.md"]


def esc(s: object) -> str:
    return html.escape(str(s or ""))


def _mid(s: str) -> str:
    return s.replace(".", "_").replace("-", "_").replace(" ", "_").replace("·", "")


def mermaid_source(graph: dict) -> str:
    lines = ["graph LR"]
    for n in graph.get("nodes", []):
        lines.append(f'  {_mid(n["id"])}["{n["id"]}<br/><i>{n["status"]}</i>"]')
        lines.append(f"  style {_mid(n['id'])} stroke:{BADGE.get(n['status'], '#6b7280')},stroke-width:2px")
    for e in graph.get("edges", []):
        lines.append(f"  {_mid(e['src'])} -->|{e['kind']}| {_mid(e['dst'])}")
    return "\n".join(lines)


def overview_mermaid(graph: dict) -> str:
    ov = graph.get("overview", {})
    lines = ["graph LR"]
    for n in ov.get("nodes", []):
        lines.append(f'  {_mid(n["id"])}["{n["label"]}"]')
        lines.append(f"  style {_mid(n['id'])} stroke:{BADGE.get(n['status'], '#6b7280')},stroke-width:2.5px")
    for e in ov.get("edges", []):
        lines.append(f"  {_mid(e['src'])} -->|{e['count']} refs| {_mid(e['dst'])}")
    return "\n".join(lines)


def symbol_detail_cards(graph: dict, package_prefix: str) -> str:
    changed = [n for n in graph.get("nodes", []) if n["status"] in ("added", "modified")]
    by_file: dict[str, list[dict]] = {}
    for n in changed:
        by_file.setdefault(n["file"], []).append(n)

    out = []
    for file, syms in sorted(by_file.items()):
        cards = []
        for n in sorted(syms, key=lambda x: x["id"]):
            name = n["id"].split(".")[-1]
            deps = n.get("dependents", [])
            shown = [d.split(package_prefix)[-1] if package_prefix else d for d in deps[:10]]
            chips = "".join(f'<span class="chip">{esc(d)}</span>' for d in shown)
            more = f'<span class="chip">+{len(deps) - 10} more</span>' if len(deps) > 10 else ""
            doc = esc(n.get("doc")) or "<i>no docstring</i>"
            used = (f"<br><b>Used by ({len(deps)}):</b> {chips}{more}" if deps
                    else "<br><b>Used by:</b> <i>nothing else in src/ — self-contained change</i>")
            cards.append(
                f'<div class="card"><b>{esc(name)}</b> <small>({esc(n["kind"])})</small> '
                f'{badge(n["status"])}<br><span style="color:var(--muted)">{doc}</span>{used}</div>'
            )
        out.append(
            f"<details open><summary><b>{esc(file)}</b> — {len(syms)} changed</summary>"
            f"{''.join(cards)}</details>"
        )
    return "".join(out)


def badge(text: str) -> str:
    color = BADGE.get(text, "#6b7280")
    return (f'<span style="background:{color};color:#fff;border-radius:4px;'
            f'padding:1px 8px;font-size:12px">{esc(text)}</span>')


def section(title: str, body: str, open_: bool = True) -> str:
    return (f'<details {"open" if open_ else ""}><summary><h2 style="display:inline">'
            f'{esc(title)}</h2></summary><div class="sec">{body}</div></details>')


def ship_banner(state: str, mode: str) -> str:
    color = BADGE.get(state, "#6b7280")
    verdict = {
        "SHIP": "Ready to ship — all SPEC items proven, verifier found no reproducible blocker.",
        "ITERATE": "Not yet — the loop is still converging (open blockers remain).",
        "BLOCKED": "Blocked — a decision or blocker needs a human before this can proceed.",
    }.get(state, "")
    return (
        f'<div style="border-left:6px solid {color};background:var(--banner-bg);border-radius:8px;'
        f'padding:.8rem 1rem;margin:1rem 0;">'
        f'<span style="font-size:20px;font-weight:700;color:{color}">{esc(state or "?")}</span>'
        f'<span style="margin-left:10px;color:var(--muted)">mode: {esc(mode or "graph")}</span>'
        f'<div style="margin-top:.3rem;color:var(--fg)">{esc(verdict)}</div></div>'
    )


def run_flow_mermaid(rounds: list) -> str:
    """The path the graph actually took, round by round — not the abstract design."""
    lines = ["graph TD", '  S(["start"])']
    prev = "S"
    for r in rounds:
        n = r.get("iteration", "?")
        impl = f"I{n}"
        gate = f"G{n}"
        nimpl = len(r.get("implementers") or r.get("tasks") or [])
        lines.append(f'  {impl}["round {n} · {nimpl} implementer(s)"]')
        lines.append(f"  {prev} --> {impl}")
        g = r.get("gate", {})
        green = g.get("unitTest") == "pass" and g.get("lint") == "pass"
        lines.append(f'  {gate}{{"gate<br/>tests {esc(g.get("unitTest", "?"))} · lint {esc(g.get("lint", "?"))}"}}')
        lines.append(f"  {impl} --> {gate}")
        lines.append(f"  style {gate} stroke:{'#16a34a' if green else '#dc2626'},stroke-width:2px")
        if not green:
            prev = gate
            continue
        ver = f"V{n}"
        nchecks = len(r.get("checks", []))
        found = r.get("findings", [])
        survived = [f for f in found if f.get("survived")]
        lines.append(f'  {ver}["verify · {nchecks} check(s)<br/>{len(found)} candidate(s) · '
                     f'{len(survived)} survived refutation"]')
        lines.append(f"  {gate} -->|green| {ver}")
        lines.append(f"  style {ver} stroke:{'#d97706' if survived else '#16a34a'},stroke-width:2px")
        prev = ver
    lines.append('  END(["report"])')
    lines.append(f"  {prev} --> END")
    return "\n".join(lines)


def decision_trace_section(run_dir: Path) -> str:
    """Explain WHY the run went the way it did.

    Reads graph_run.json — the workflow script's own record, written verbatim by the reporter
    node. The script is the only thing that observed every round, so this section is grounded in
    its data rather than in an agent's retelling of it.
    """
    path = run_dir / "graph_run.json"
    if not path.is_file():
        return section(
            "7b · How the graph decided",
            "<p><i>graph_run.json not found — this run predates the decision trace, or the "
            "reporter node did not write it.</i></p>",
            open_=False,
        )
    try:
        d = json.loads(path.read_text())
    except json.JSONDecodeError as e:
        return section("7b · How the graph decided", f"<p>graph_run.json is not valid JSON: {esc(e)}</p>")

    shape = d.get("graphShape", {})
    models = d.get("models", {})
    rounds = d.get("rounds", [])
    head = (
        f"<p>The orchestration ran as a script, so these are decisions the graph <i>computed</i>, "
        f"not judgements an agent reported. Shape: up to "
        f"<b>{esc(d.get('maxIterations'))}</b> rounds · <b>{esc(shape.get('maxImplementers'))}</b> "
        f"parallel implementers (<code>{esc(models.get('implementer'))}</code>) · "
        f"<b>{esc(shape.get('refuters'))}</b> refuters per candidate blocker "
        f"(<code>{esc(models.get('verifier'))}</code>).</p>"
        f"<p>Lenses: {' '.join(badge(l) for l in shape.get('lenses', []))}</p>"
        f'<div class="mermaid">{esc(run_flow_mermaid(rounds))}</div>'
    )

    blocks = []
    for r in rounds:
        n = r.get("iteration", "?")
        g = r.get("gate", {})
        rows = []
        for t in r.get("tasks", []):
            rows.append(f"<tr><td><code>{esc(t.get('id'))}</code></td><td>{esc(t.get('title'))}</td>"
                        f"<td>{' '.join(f'<code>{esc(f)}</code>' for f in t.get('files', []))}</td>"
                        f"<td><code>{esc(t.get('provingTest'))}</code></td></tr>")
        tasks_html = (
            "<h4>Dispatched</h4><table><thead><tr><th>task</th><th>what</th>"
            f"<th>files it owned</th><th>proving test</th></tr></thead><tbody>{''.join(rows)}</tbody></table>"
            if rows else ""
        )

        gate_html = (
            f"<h4>Deterministic gate</h4><p>unit tests {badge(g.get('unitTest', 'n/a'))} · "
            f"lint {badge(g.get('lint', 'n/a'))}</p>"
        )
        if g.get("envFailures"):
            gate_html += ("<p><i>counted as passing (local environment):</i></p><ul>"
                          + "".join(f"<li>{esc(x)}</li>" for x in g["envFailures"]) + "</ul>")
        if r.get("note"):
            gate_html += f"<p><b>{esc(r['note'])}</b></p>"
        if g.get("failureOutput"):
            gate_html += f"<pre>{esc(g['failureOutput'])}</pre>"

        checks_html = ""
        if r.get("checks"):
            crows = "".join(
                f"<tr><td><code>{esc(c.get('id'))}</code></td><td>{badge(c.get('lens', ''))}</td>"
                f"<td>{esc(c.get('focus'))}</td></tr>" for c in r["checks"]
            )
            checks_html = ("<h4>Checks the verify side derived</h4>"
                           + (f"<p><i>Its independent expectation, formed before reading "
                              f"IMPLEMENTATION.md:</i> {esc(r['expectation'])}</p>" if r.get("expectation") else "")
                           + f"<table><thead><tr><th>check</th><th>lens</th><th>what it tried to break</th>"
                             f"</tr></thead><tbody>{crows}</tbody></table>")

        findings_html = ""
        if r.get("findings"):
            frows = []
            for f in r["findings"]:
                verdict = "blocker" if f.get("survived") else "refuted"
                why = ("<br/>".join(f"<i>{esc(x)}</i>" for x in f.get("refutations", []))
                       if not f.get("survived") else "")
                frows.append(
                    f"<tr><td><code>{esc(f.get('symbol'))}</code></td><td>{esc(f.get('claim'))}"
                    f"{'<br/>' + why if why else ''}</td>"
                    f"<td><code>{esc(f.get('reproTest'))}</code></td>"
                    f"<td>{esc(f.get('refutedBy'))} / {esc(f.get('votes'))}</td>"
                    f"<td>{badge(verdict)}</td></tr>"
                )
            findings_html = (
                "<h4>Candidate blockers, and how the quorum ruled</h4>"
                "<p>Each candidate was handed to independent refuters told to default to "
                "<i>refuted</i> when uncertain. A candidate survives only if a majority failed to "
                "refute it <b>and</b> at least one reproduced it first-hand.</p>"
                "<table><thead><tr><th>symbol</th><th>claim / why it was refuted</th>"
                "<th>repro</th><th>refuted by</th><th>ruling</th></tr></thead>"
                f"<tbody>{''.join(frows)}</tbody></table>"
            )

        outcome = r.get("outcome", "?")
        blocks.append(
            f"<details open><summary><b>Round {esc(n)}</b> — {badge(outcome)}</summary>"
            f'<div class="sec">{tasks_html}{gate_html}{checks_html}{findings_html}</div></details>'
        )

    return section("7b · How the graph decided — every round, every refutation", head + "".join(blocks))


def mailbox_section(run_dir: Path) -> str:
    present = [(f, (run_dir / f)) for f in MAILBOX_FILES if (run_dir / f).is_file()]
    if not present:
        return ""
    blocks = []
    for name, path in present:
        text = path.read_text()
        # STATE / VERDICT / LOG shown open; the large prose ones collapsed.
        open_ = name in ("VERDICT.md", "HISTORY.md")
        blocks.append(
            f"<details {'open' if open_ else ''}><summary><b>{esc(name)}</b></summary>"
            f"<pre>{esc(text)}</pre></details>"
        )
    return section("A · Mailbox — the agents' shared state", "".join(blocks), open_=False)


EDITOR_CSS = """<style>
 .pr-grid { display:grid; grid-template-columns:1fr 1fr; gap:1rem; }
 #pr-md { width:100%; min-height:540px; font-family:ui-monospace,SFMono-Regular,monospace;
          font-size:13px; line-height:1.45; border:1px solid var(--border); border-radius:8px;
          padding:.8rem; resize:vertical; box-sizing:border-box;
          background:var(--card-bg); color:var(--fg); }
 .pr-preview { border:1px solid var(--border); border-radius:8px; padding:.8rem 1rem; overflow:auto;
               min-height:540px; background:var(--card-bg); }
 .pr-preview img { max-width:100%; }
 .pr-preview table { margin:.5rem 0; }
 .pr-toolbar { margin:.5rem 0; }
 .pr-toolbar button { font-size:13px; padding:4px 12px; border:1px solid var(--border); border-radius:6px;
                      background:var(--pre-bg); color:var(--fg); cursor:pointer; }
 .pr-toolbar button:hover { border-color:var(--link); }
 .pr-status { margin-left:10px; color:#16a34a; font-size:13px; }
 @media (max-width: 820px) { .pr-grid { grid-template-columns:1fr; } }
</style>"""

PR_PREVIEW_SCRIPT = """
<script type="module">
  const ta = document.getElementById("pr-md");
  if (ta) {
    const prev = document.getElementById("pr-preview");
    const status = document.getElementById("pr-status");
    let marked = null, mermaidLib = null, purify = null;
    const mTheme = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "neutral");
    try { marked = (await import("https://cdn.jsdelivr.net/npm/marked@12/lib/marked.esm.js")).marked; }
    catch (e) { /* offline: raw text fallback */ }
    try { purify = (await import("https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.es.mjs")).default; }
    catch (e) { /* offline: sanitizer unavailable — fall back to text below */ }
    try {
      mermaidLib = (await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs")).default;
      mermaidLib.initialize({ startOnLoad: false, theme: mTheme() });
    } catch (e) { /* offline: mermaid stays as code block */ }

    async function render() {
      // pr_body.md is partly derived from an untrusted issue body; never inject raw HTML into
      // this file:// page. Render markdown only when it can be sanitized; else show raw text.
      if (marked && purify) { prev.innerHTML = purify.sanitize(marked.parse(ta.value)); }
      else { prev.textContent = ta.value; }
      if (mermaidLib) {
        const nodes = [];
        prev.querySelectorAll("code.language-mermaid").forEach((c) => {
          const div = document.createElement("div");
          div.className = "mermaid";
          div.textContent = c.textContent;
          (c.closest("pre") || c).replaceWith(div);
          nodes.push(div);
        });
        if (nodes.length) { try { await mermaidLib.run({ nodes }); } catch (e) {} }
      }
    }
    let t;
    ta.addEventListener("input", () => { clearTimeout(t); t = setTimeout(render, 250); });
    render();
    // Re-theme the preview's own diagrams when the global toggle flips.
    document.addEventListener("pr-loop-theme", () => {
      if (mermaidLib) mermaidLib.initialize({ startOnLoad: false, theme: mTheme() });
      render();
    });

    const copyBtn = document.getElementById("pr-copy");
    copyBtn && copyBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(ta.value); status.textContent = "copied ✓"; }
      catch (e) { status.textContent = "copy failed — select & Ctrl-C"; }
      setTimeout(() => { status.textContent = ""; }, 2000);
    });
    const dlBtn = document.getElementById("pr-download");
    dlBtn && dlBtn.addEventListener("click", () => {
      const blob = new Blob([ta.value], { type: "text/markdown" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "pr_body.md";
      a.click();
      URL.revokeObjectURL(a.href);
      status.textContent = "downloaded pr_body.md — replace the run-dir file with it";
      setTimeout(() => { status.textContent = ""; }, 3000);
    });
  }
</script>"""


def pr_draft_section(run_dir: Path) -> str:
    pr_path = run_dir / "pr_body.md"
    if not pr_path.exists():
        return section("0 · PR description draft — editable",
                       "<p><i>pr_body.md not drafted yet (the Report node writes it).</i></p>", open_=False)
    body = (
        f'<p>Edit the markdown on the left — the preview updates live. This page cannot write to '
        f'disk, so save your edits with <b>Download pr_body.md</b> (replaces '
        f'<code>{esc(pr_path)}</code>) or <b>Copy</b> and paste. The orchestrator re-reads that file at '
        f'PR-creation time, so your edits win.</p>'
        f'<div class="pr-toolbar">'
        f'<button id="pr-copy" type="button">Copy markdown</button> '
        f'<button id="pr-download" type="button">Download pr_body.md</button>'
        f'<span id="pr-status" class="pr-status"></span></div>'
        f'<div class="pr-grid">'
        f'<textarea id="pr-md" spellcheck="false">{esc(pr_path.read_text())}</textarea>'
        f'<div id="pr-preview" class="pr-preview"></div>'
        f'</div>'
    )
    return section("0 · PR description draft — editable (raw + live preview)", body, open_=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("run_dir")
    parser.add_argument("--open", action="store_true", help="open report.html in the browser when done")
    parser.add_argument("--package-prefix", default="", help="strip this dotted prefix in 'used by' chips")
    args = parser.parse_args()

    run_dir = Path(args.run_dir)
    for required in ("report_data.json", "graph.json"):
        if not (run_dir / required).is_file():
            raise SystemExit(
                f"pr-loop: {required} not found in {run_dir}. "
                f"Assemble report_data.json and run build_graph.py --out {run_dir}/graph.json first."
            )
    data = json.loads((run_dir / "report_data.json").read_text())
    graph = json.loads((run_dir / "graph.json").read_text())
    pr_section = pr_draft_section(run_dir)
    product = data.get("product") or "pr-loop"

    spec_rows = "".join(
        f"<tr><td>{s['id']}</td><td>{esc(s['text'])}</td><td>{badge(s['status'])}</td>"
        f"<td><code>{esc(s.get('proving_test'))}</code></td></tr>"
        for s in data.get("spec", [])
    )
    primer = "".join(
        f"<div class='card'><b>{esc(p['api'])}</b> — {esc(p['what'])}<br>"
        f"<i>Why here:</i> {esc(p['why_used'])} "
        f"<a href='{esc(p['doc_url'])}'>docs ↗</a></div>"
        for p in data.get("concept_primer", [])
    )
    cards = "".join(
        f"<div class='card' id='{esc(c['symbol'])}'>"
        f"<b>{esc(c['symbol'])}</b> <small>({esc(c['kind'])})</small> "
        f"{badge(c['status'])} {badge(c['verdict'])}"
        f"<br><b>What:</b> {esc(c['what'])}<br><b>Why:</b> {esc(c['why'])}"
        f"<br><b>Impact:</b> {esc(c['impact'])}</div>"
        for c in data.get("change_cards", [])
    )
    compliance = "".join(
        f"<tr><td>{esc(r['rule'])}</td><td>{badge(r['status'])}</td>"
        f"<td>{esc(r.get('evidence'))}</td></tr>"
        for r in data.get("agents_md_compliance", [])
    )
    attacks = "".join(
        f"<tr><td>{esc(a.get('attack'))}</td>"
        f"<td>{badge('survived' if str(a.get('result') or '').startswith('survived') else 'blocker')}"
        f" {esc(a.get('result'))}</td></tr>"
        for a in data.get("adversarial_attempts", [])
    )
    integ = data.get("integration", {})
    integ_html = (
        f"<p><b>Preflight:</b> {esc(integ.get('auth'))}</p>"
        f"<p><b>Why these tests:</b> {esc(integ.get('why'))}</p>"
        f"<ul>{''.join(f'<li><code>{esc(t)}</code></li>' for t in integ.get('selected', []))}</ul>"
        f"<p><b>Result:</b> {esc(integ.get('result'))}</p>"
    )
    iterations = "".join(
        f"<li><b>Iteration {i['n']}:</b> {esc(i['summary'])}</li>"
        for i in data.get("iterations", [])
    )
    trace = decision_trace_section(run_dir)
    mermaid = mermaid_source(graph)
    ov_mermaid = overview_mermaid(graph)
    detail_cards = symbol_detail_cards(graph, args.package_prefix)
    mailbox = mailbox_section(run_dir)

    doc = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{esc(data.get('title'))} — {esc(product)} report</title>
<style>
 :root {{
   --bg:#ffffff; --fg:#111111; --muted:#555555; --border:#dddddd;
   --card-bg:#ffffff; --pre-bg:#f6f8fa; --chip-bg:#eef2ff; --chip-fg:#3730a3;
   --link:#2563eb; --banner-bg:#fafafa; --thead-bg:#f6f8fa;
 }}
 /* Auto dark (system) unless the user has forced light via the toggle. */
 @media (prefers-color-scheme: dark) {{
   :root:not([data-theme="light"]) {{
     --bg:#0d1117; --fg:#e6edf3; --muted:#9da7b3; --border:#30363d;
     --card-bg:#161b22; --pre-bg:#161b22; --chip-bg:#1f2a44; --chip-fg:#a5b4fc;
     --link:#58a6ff; --banner-bg:#161b22; --thead-bg:#161b22;
   }}
 }}
 /* Explicit dark, forced by the toggle even on a light system. */
 :root[data-theme="dark"] {{
   --bg:#0d1117; --fg:#e6edf3; --muted:#9da7b3; --border:#30363d;
   --card-bg:#161b22; --pre-bg:#161b22; --chip-bg:#1f2a44; --chip-fg:#a5b4fc;
   --link:#58a6ff; --banner-bg:#161b22; --thead-bg:#161b22;
 }}
 html {{ color-scheme: light dark; }}
 body {{ font-family: ui-sans-serif, system-ui, sans-serif; max-width: 1000px;
        margin: 2rem auto; padding: 0 1rem; color: var(--fg); background: var(--bg);
        transition: background .15s ease, color .15s ease; }}
 a {{ color: var(--link); }}
 .card {{ border: 1px solid var(--border); border-radius: 8px; padding: .8rem; margin: .5rem 0;
         background: var(--card-bg); }}
 .sec {{ margin: .5rem 0 1.5rem; }}
 table {{ border-collapse: collapse; width: 100%; }}
 td, th {{ border: 1px solid var(--border); padding: 6px 10px; font-size: 14px; text-align: left; }}
 th {{ background: var(--thead-bg); }}
 pre {{ background: var(--pre-bg); padding: 1rem; border-radius: 8px; overflow-x: auto; }}
 code {{ background: var(--pre-bg); padding: 1px 4px; border-radius: 4px; }}
 summary {{ cursor: pointer; margin: 1rem 0 .5rem; }}
 .legend span {{ margin-right: 12px; }}
 .chip {{ display: inline-block; background: var(--chip-bg); color: var(--chip-fg); border-radius: 10px;
         padding: 1px 8px; margin: 2px; font-size: 12px; font-family: monospace; }}
 .theme-toggle {{ position: fixed; top: 12px; right: 12px; z-index: 10; font-size: 13px;
        padding: 5px 12px; border: 1px solid var(--border); border-radius: 8px;
        background: var(--card-bg); color: var(--fg); cursor: pointer; }}
 .theme-toggle:hover {{ border-color: var(--link); }}
</style></head><body>
<button id="theme-toggle" class="theme-toggle" type="button">☾ dark</button>
<h1>{esc(data.get('title'))}</h1>
<p>branch <code>{esc(data.get('branch'))}</code>
{f'&nbsp;·&nbsp;<a href="{esc(data["issue_url"])}">issue ↗</a>' if data.get('issue_url') else ''}</p>

{ship_banner(data.get('ship_state', ''), data.get('mode', 'graph'))}

{pr_section}

{section("1 · Concept primer — what you need to know", primer or "<p>none</p>", open_=False)}

{section("2 · Impact overview — modules changed, packages affected", f'''
<p class="legend">{badge("added")} {badge("modified")} {badge("impacted")}</p>
<div class="mermaid">{esc(ov_mermaid)}</div>
<details><summary>overview source (fallback if offline)</summary><pre>{esc(ov_mermaid)}</pre></details>''')}

{section("3 · Changed classes & functions — what each does, who uses it", detail_cards or "<p>none</p>")}

{section("3b · Full symbol-level graph (advanced — dense)", f'''
<div class="mermaid">{esc(mermaid)}</div>
<details><summary>graph source (fallback if offline)</summary><pre>{esc(mermaid)}</pre></details>''', open_=False)}

{section("4 · Frozen SPEC — every item proven by a named test",
         f"<table><tr><th>#</th><th>Acceptance criterion</th><th>Status</th><th>Proving test</th></tr>{spec_rows}</table>")}

{section("5 · Verifier change cards — why & impact — every touched class/function", cards or "<p>none</p>")}

{section("6 · Agent-rules compliance — checked every iteration",
         f"<table><tr><th>Rule</th><th>Status</th><th>Evidence</th></tr>{compliance}</table>")}

{section("7 · Adversarial verification",
         f"<table><tr><th>Attack attempted</th><th>Result</th></tr>{attacks}</table>"
         f"<ul>{iterations}</ul>", open_=False)}

{trace}

{section("8 · Integration tests (selected subset)", integ_html, open_=False)}

{mailbox}

{section("9 · Raw logs", f"<h3>unit tests</h3><pre>{esc(data.get('unit_test_log'))}</pre>"
         f"<h3>lint</h3><pre>{esc(data.get('lint_log'))}</pre>", open_=False)}

<script type="module">
  const KEY = "pr-loop-theme";
  const root = document.documentElement;
  const sysDark = () => window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolve = () => localStorage.getItem(KEY) || (sysDark() ? "dark" : "light");
  const btn = document.getElementById("theme-toggle");
  function apply(t) {{
    root.dataset.theme = t;
    if (btn) btn.textContent = t === "dark" ? "☀ light" : "☾ dark";
  }}
  apply(resolve());

  let mermaidLib = null;
  try {{
    mermaidLib = (await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs")).default;
  }} catch (e) {{ /* offline: <pre> fallback already visible */ }}
  const mermaidTheme = () => (root.dataset.theme === "dark" ? "dark" : "neutral");
  async function renderMermaid() {{
    if (!mermaidLib) return;
    // Report diagrams only — the PR-preview pane manages its own mermaid nodes.
    const nodes = Array.from(document.querySelectorAll(".mermaid")).filter(n => !n.closest("#pr-preview"));
    for (const n of nodes) {{
      if (!n.dataset.src) n.dataset.src = n.textContent;
      n.removeAttribute("data-processed");
      n.innerHTML = n.dataset.src;
    }}
    mermaidLib.initialize({{ startOnLoad: false, theme: mermaidTheme() }});
    try {{ await mermaidLib.run({{ nodes }}); }} catch (e) {{}}
  }}
  renderMermaid();

  btn && btn.addEventListener("click", () => {{
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem(KEY, next);
    apply(next);
    renderMermaid();
    // Tell the PR-preview pane to re-theme its own diagrams.
    document.dispatchEvent(new CustomEvent("pr-loop-theme", {{ detail: next }}));
  }});
</script>
</body></html>"""

    doc = doc.replace("</head>", EDITOR_CSS + "</head>", 1)
    doc = doc.replace("</body></html>", PR_PREVIEW_SCRIPT + "\n</body></html>", 1)

    out = run_dir / "report.html"
    out.write_text(doc)
    print(f"report -> {out.resolve()}")
    if args.open:
        webbrowser.open(out.resolve().as_uri())
        print("opened report.html in the default browser")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
