# pr-loop

A **verified-PR pipeline** for Claude Code, driven by a small team of adversarial agents that
communicate through **markdown mailboxes** instead of one long, rotting conversation. It turns a
GitHub issue or a task description into a reviewed pull request — with a frozen spec, an
implement/verify loop, mandatory agent-rules compliance checks, a selected integration-test gate, a
**Mermaid impact chart**, and a self-contained **`report.html` that auto-opens in your browser when
the change is ready to ship**.

It generalizes the repo-specific `dqx-pr` skill into a repo-agnostic, installable Claude Code plugin.

## Why mailboxes instead of one chat context

Each role (Lead, Evaluator, and — in team mode — parallel Workers) starts from a **fresh context**
and reads only the mailbox files its job needs:

| File | Written by | Read by |
|------|-----------|---------|
| `GOAL.md` | orchestrator (once, frozen) | everyone |
| `PLAN.md` | Lead | Evaluator (independently, before REPORT) |
| `REPORT.md` | Lead / merged Workers | Evaluator (last, to avoid anchoring) |
| `VERDICT.md` | Evaluator | orchestrator |
| `STATE.md` | orchestrator | resumability / audit |
| `LOG.md` | everyone (append-only) | audit trail |

Benefits over a single in-context loop: **no context rot** (fresh reads per iteration), **enforced
adversarial separation** (the Evaluator forms its verdict from tests *before* reading the
implementer's narrative), **resumability** (state is on disk), and a **git-diffable audit trail**.

## Two cost modes (chosen per run)

- **budget** (default) — 1 orchestrator + **2** adversarial subagents (Lead, Evaluator), run **one
  at a time**. Designed for limited plans.
- **team** (expensive) — Lead + **N parallel Workers** + Evaluator. Faster on large changes.

Pick per run: `/pr-loop 123 --mode team`. The default comes from `modes.default` in your config.

## Models

The **Lead and Evaluator default to Opus-level** (they do the reasoning-heavy planning and
adversarial verification); team-mode workers default to a cheaper model. Set defaults in
`models.{lead,evaluator,worker}`, or override per run:

```
/pr-loop 123 --lead-model opus --evaluator-model opus --worker-model sonnet
```

Accepted values: `opus | sonnet | haiku | fable` (the model-family aliases the Agent tool accepts).

## Report

`report.html` is a single self-contained file (opens via `file://`, auto-opens on ship) with a
**dark mode** — it follows your OS light/dark preference and has a toggle (top-right) that persists
your choice; the Mermaid chart re-themes with it.

## Install

```
/plugin marketplace add fedeflowers/pr-loop
/plugin install pr-loop@pr-loop
```

(or add this repo as a local marketplace with a filesystem path.)

Then in your target repo, create a config:

```bash
mkdir -p .pr-loop
cp <plugin>/skills/pr-loop/config.example.yaml .pr-loop/config.yaml
# edit commands/paths/branch/preflight for your repo
cp <plugin>/skills/pr-loop/pr_template.example.md .pr-loop/pr_template.md   # optional
```

A ready-made example for Databricks Labs DQX lives in [`examples/dqx.config.yaml`](examples/dqx.config.yaml).

## Use

```
/pr-loop 123                 # resolve GitHub issue #123 (budget mode)
/pr-loop 123 --mode team     # same, with parallel workers
/pr-loop https://github.com/org/repo/pull/1319       # work an existing PR
/pr-loop add retry to the S3 uploader with backoff   # free-text task
```

The pipeline runs Phases 0–4 automatically and **stops at a human approval gate**: it opens
`report.html` in your browser and writes an editable `pr_body.md`. It creates the PR only when you
explicitly ask (Phase 5) after reviewing the report.

## Configuration

Everything repo-specific is in one file (`.pr-loop/config.yaml`); see
[`skills/pr-loop/config.example.yaml`](skills/pr-loop/config.example.yaml) for every key. Highlights:

- `commands.*` — your test / lint / format / pytest commands and integration env prefix.
- `paths.*` — `src_root`, optional `package_prefix` (collapses the overview chart), test dirs, run dir.
- `agent_rules_file` — the contribution/agent-rules file (e.g. `AGENTS.md`) read in Phase 0 and
  checked in every verdict.
- `integration_preflight` — optional one-shot auth/setup command before the integration gate.
- `git.*` — default branch, GPG signing, co-author trailer policy.
- `modes.default` — `budget` or `team`.

## Deterministic scripts (zero LLM tokens)

Under `skills/pr-loop/scripts/` — the orchestrator uses these instead of spending agent turns:

- `init_run.py` — create the run dir + seed the mailbox from templates.
- `build_graph.py` — hunk-level 1-hop impact graph → `graph.json` (feeds the Mermaid chart).
- `select_integration_tests.py` — pick only the integration tests relevant to the diff.
- `render_report.py` — build the self-contained `report.html` (`--open` auto-opens the browser).
- `preflight.sh` — run the configured integration preflight (or cleanly skip).
- `diff_symbols.py` / `_config.py` — shared helpers (config loading needs no third-party deps).

## Repo layout

```
.claude-plugin/{plugin.json, marketplace.json}
commands/pr-loop.md                     # /pr-loop slash command
skills/pr-loop/
  SKILL.md                              # the orchestration (phases, modes, mailbox rules)
  config.example.yaml                   # copy to <repo>/.pr-loop/config.yaml
  pr_template.example.md
  agents/{lead,worker,evaluator}.md     # role prompt templates
  mailbox/*.template.md                 # GOAL/PLAN/REPORT/VERDICT/STATE/LOG seeds
  scripts/*.py, preflight.sh
examples/dqx.config.yaml
```

## Troubleshooting

- **`Unknown command: /pr-loop`** — the plugin's commands load at session start. After
  `/plugin install pr-loop@pr-loop`, **restart Claude Code** (or start a new session) so the command
  registers. You can also invoke the skill directly by name: `/pr-loop:pr-loop <args>`.
- **`Failed to locate pr-loop SKILL.md` / scripts not found / no subagents spawned** — this was the
  0.1.0 bug: the skill referenced its bundled files by relative path, which resolve against your
  target repo, not the plugin. Fixed in 0.2.0 — update the plugin (below).
- **After editing this repo, the change doesn't take effect** — Claude Code runs the **installed**
  copy from `~/.claude/plugins/cache/...`, not your working tree. Push your changes, then
  `/plugin marketplace update pr-loop` and `/plugin install pr-loop@pr-loop` (or reinstall). To test
  local edits without publishing, launch Claude Code with `--plugin-dir <path-to-this-repo>`.

## Credit

The mailbox / fresh-context-per-role idea is inspired by
[albiol2004/trio-agent-loop](https://github.com/albiol2004/trio-agent-loop).

## License

MIT — see [LICENSE](LICENSE).
