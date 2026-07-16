# Changelog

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
