# Changelog

## Unreleased

- **`backlog.md` is now seeded like the rest of the mailbox.** It was documented in the mailbox
  table and named in three node prompts as the only place out-of-scope discoveries may go, but
  `init_run.py` never created it — so an agent that read-then-edited instead of appending could drop
  the finding rather than retry. Added to `MAILBOX` with a `backlog.template.md` stating the
  append-only, one-bullet-per-finding convention.
- **The fan-out scratch dirs (`impl/`, `verify/`, `repro/`) are created at seed time.** Only the
  implementer prompt hedged with "create the impl/ directory if needed"; the verifier and repro-test
  prompts did not, so a plain shell redirect (`cat > .../verify/x.md`) would fail on a missing
  parent. Creating all three up front makes the three write sites uniform, and the stale hedge in
  the implementer prompt is gone.

## 0.3.0 — graph engineering

Replaces the session-driven loop with a **dynamic workflow**: the orchestration is now a JavaScript
agent graph the workflow runtime executes, not a procedure the main session interprets turn by turn.

- **Added `workflows/pr-graph.js`** — the whole pipeline as one script. The loop condition, the
  fan-out, the refutation quorum, the thrash guard and the gate ordering are code, so intermediate
  results stay in script variables instead of filling the session's context window.
- **Two fan-out fleets, both on a cheap model.** The implement-lead dispatches N parallel
  **implementers** (`sonnet`) over disjoint files; the verify-lead derives one check per lens and
  dispatches N parallel **verifiers** (`sonnet`). Lead roles inherit the session model.
- **Refutation quorum.** Every candidate blocker now faces K independent **refuters** prompted to
  refute it, defaulting to refuted when uncertain. A blocker survives only on a majority plus at
  least one first-hand reproduction — so the implementers only loop again on findings that held up.
- **New mailbox files.** `IMPLEMENTATION.md` replaces `REPORT.md`, and `HISTORY.md` is new: an
  append-only change history that **both sides** write to every round. `LOG.md` stays the flight
  recorder. Fan-out agents write only their own `impl/`/`verify/` scratch file, so nothing races.
- **Removed `skills/pr-loop/agents/{lead,worker,evaluator}.md`.** Node prompts live in the graph, so
  there is exactly one source of truth. `budget`/`team` modes are gone with them — the graph shape is
  now `graph.max_implementers` / `graph.refuters` / `graph.lenses` in the config.
- **Added `tests/`** — a stubbed workflow runtime plus 40 scenario tests that execute the real graph
  and assert its control flow (loop on disagreement, stop on agreement, gate-before-verify, thrash
  guard, fan-out models, dead-agent tolerance) without spending a token. Runs on node or QuickJS.
- **The two human gates moved outside the workflow**, because a running workflow accepts no user
  input: the session freezes and confirms the GOAL *before* launching, and creates the PR only on an
  explicit later request.
- **Kept the repo-agnostic contract, and tightened it.** Everything stack-specific still comes
  from the target repo's own `.pr-loop/config.yaml` and `agent_rules_file` — the graph names no
  language. Added `commands.repro_test` (the command that runs ONE named test, used for verifier
  repros and the selected integration subset), falling back to the legacy `commands.pytest` and
  then to `commands.unit_test`, so a Go or JS repo never sees a Python command. Fixed the one place
  the rewrite had leaked an assumption: verifiers were told to write repros as `.py` files.
- **`/pr-loop` now refuses to launch without a repo config.** If `_config.py` falls back to the
  plugin's generic example, the session drafts `.pr-loop/config.yaml` from the repo's Makefile /
  package.json / CI workflow, *runs the commands once to prove they work*, and gets it confirmed
  alongside the GOAL — instead of failing halfway through a run on a generic `make test`.
- **Restored (and deepened) run explainability.** Moving the loop into a background workflow hid
  the reasoning that used to be visible in the session transcript, and the report's iteration log
  had collapsed to a one-line summary per round. The script now emits its full decision trace —
  tasks dispatched, gate results, derived checks, the verify side's independent expectation, and
  the refutation vote and dismissal reason behind every candidate blocker — which the reporter
  copies to `graph_run.json` verbatim. `render_report.py` renders it as section **7b · How the
  graph decided**, including a diagram of the path the run actually took. Degrades cleanly when
  the file is absent or malformed.
- Requires Claude Code v2.1.154+ with dynamic workflows enabled.

## 0.2.0
- **Fix: the pipeline never actually ran** (scripts weren't found, no subagents spawned, no mailbox).
  Root causes: the skill/command referenced bundled files by **relative** path (`scripts/…`,
  `agents/…`, `skills/pr-loop/SKILL.md`), which resolve against the *target repo's* cwd — not the
  plugin folder — so `init_run.py` and friends were never located; and it invoked `python`, which is
  absent on systems that only ship `python3`.
- Added a mandatory **BOOTSTRAP** step to `SKILL.md` that resolves the skill's absolute directory
  (`$SKILL_DIR`, via `CLAUDE_PLUGIN_ROOT` or an on-disk fallback) and the Python interpreter
  (`$PY = python3 || python`) once, and rewrote every script/agent reference to use those absolute
  values.
- Added an explicit **"How to spawn a role subagent"** section so the orchestrator reliably launches
  the Lead/Evaluator/Worker trio via the Agent/Task tool and coordinates through the markdown mailbox.
- `commands/pr-loop.md` now hands the skill an absolute path from `${CLAUDE_PLUGIN_ROOT}` instead of
  an unresolvable relative one.
- Accepts a PR URL/number as input (`gh pr view` / `gh pr checkout`), in addition to an issue number
  or free-text task.

## 0.1.0
- Initial release. Mailbox-driven verified-PR pipeline generalized from the DQX-specific `dqx-pr` skill.
- Markdown mailbox loop (GOAL/PLAN/REPORT/VERDICT/STATE/LOG) with fresh context per role.
- Two modes: `budget` (1 orchestrator + 2 sequential adversarial subagents) and `team`
  (Lead + parallel workers + Evaluator).
- Config-driven deterministic scripts (impact graph, integration-test selection, report render).
- Self-contained `report.html` with a Mermaid impact chart that auto-opens in the browser on ship.
- Packaged as an installable Claude Code plugin + single-plugin marketplace.
- Report has a dark mode (follows OS preference + persistent toggle; Mermaid re-themes with it).
- Per-role model selection: Lead + Evaluator default to Opus-level, workers cheaper; overridable
  via `models.*` config or `--lead-model` / `--evaluator-model` / `--worker-model` at prompt time.
