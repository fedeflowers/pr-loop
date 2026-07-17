# Changelog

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
