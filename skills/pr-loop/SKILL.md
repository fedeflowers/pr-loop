---
name: pr-loop
description: End-to-end verified-PR pipeline driven by a small team of adversarial agents that communicate through markdown mailboxes (GOAL/PLAN/REPORT/VERDICT/STATE/LOG). Resolves a GitHub issue or task description into a reviewed PR with a monotonic implement/verify loop, mandatory agent-rules compliance checks, a selected integration-test gate, a Mermaid impact chart, and a self-contained report.html that auto-opens in the browser when the change is ready to ship. Two cost modes — budget (1 orchestrator + 2 sequential adversarial subagents) and team (Lead + parallel workers + Evaluator). Use when the user asks to resolve an issue, build a feature/bugfix PR, or invokes /pr-loop.
---

# /pr-loop — mailbox-driven verified PR pipeline

Input: `$ARGUMENTS` = a GitHub issue number (e.g. `123`) or a free-text task description,
optionally followed by `--mode budget` or `--mode team` (default from `modes.default`) and/or
per-role model overrides (`--lead-model`, `--evaluator-model`, `--worker-model`).
Example: `/pr-loop 123 --mode team --evaluator-model opus --worker-model sonnet`.

## Model selection (Lead + Evaluator are Opus-level by default)

The Lead and the Evaluator do the reasoning-heavy work, so they **default to Opus-level**; team-mode
workers default to a cheaper model. Defaults live in `models.{lead,evaluator,worker}` in the config.
Override per run from the prompt: `--lead-model`, `--evaluator-model`, `--worker-model` accept
`opus | sonnet | haiku | fable` (the aliases the Task/Agent tool's `model` argument accepts;
a bare model family, not a full model id). Resolve each role's
model as **prompt flag → config `models.<role>` → default** (lead/evaluator default opus, worker
sonnet), record the three resolved models in `STATE.md`, and pass the resolved value as the `model`
argument every time you spawn that role's subagent.

You (the main session) are the **orchestrator**. You never write production code yourself — you
sequence agents, run deterministic scripts, and maintain the mailbox. The agents talk to each
other **only through markdown files** in the run directory, so every role starts from a fresh
context reading only what its job needs (no context rot) and the run is fully resumable/auditable.

All repo-specific values (commands, paths, branch, preflight) come from the pr-loop **config**
(`.pr-loop/config.yaml` in the target repo, or the plugin's `config.example.yaml` as defaults).
To port this pipeline to any repo, only that config file changes. Resolve the skill directory once
(the folder containing this SKILL.md) and call its `scripts/` and `agents/` by relative path.

## The two modes (chosen per run by prompt)

| | **budget** (default) | **team** (expensive) |
|---|---|---|
| Agents | orchestrator + **2** adversarial subagents, **one at a time** | orchestrator + Lead + **N parallel workers** + Evaluator |
| Lead role | plans AND implements (`agents/lead.md`) | plans + dispatches workers, merges (`agents/lead.md`) |
| Workers | none | `agents/worker.md`, one per PLAN row, run in parallel |
| Evaluator | `agents/evaluator.md`, sequential | `agents/evaluator.md` |
| Use when | limited plan / small change | large change, want speed, cost is acceptable |

Both modes use the **same mailbox and the same phases**. Only the implementation fan-out differs.
Read the mode from `$ARGUMENTS` (`--mode …`) else `modes.default`; record it in `STATE.md`.

## The mailbox (agents' shared state — one run directory)

`init_run.py` seeds these in `<run_dir>/<run-id>/`. Roles read/write per the rules in each file:

- **GOAL.md** — frozen mission (orchestrator writes once; agents read only).
- **PLAN.md** — Lead's approach + work breakdown (Evaluator reads it *independently*).
- **REPORT.md** — what was implemented (Evaluator reads it *last*, after forming its verdict).
- **VERDICT.md** — Evaluator's SHIP/ITERATE/BLOCKED decision + blockers + compliance.
- **STATE.md** — orchestrator's loop metadata (phase, iteration, ship state, branch).
- **LOG.md** — append-only flight recorder; add one row after every step.

## Test-execution policy (applies to EVERY test run in this skill)

1. **Run iteratively until all tests pass.** After each run, if any test is RED, fix the cause
   (feed the failure into the next Lead iteration, per the phase's iteration cap) and re-run.
   Keep looping — within the hard cap — until GREEN or every remaining failure is a
   local-environment failure. Never proceed past a gate while a *genuine* code/test failure is RED.
2. **Local-environment failures count as pass.** A failure is *local-environment* when its root
   cause is the machine/account setup, NOT the code under change (missing/expired cloud auth, no
   Spark/DB/service available, missing optional dependency or model, no network, timezone/locale
   not fixed by `integration_env`). Treat as passing but record each in `LOG.md` with the test id
   and the concrete environment reason.
3. **Do not fake or mask real failures.** A failure qualifies for rule 2 only if you can point to
   the concrete environment cause in the output. An assertion failure, an exception from the
   changed code, or a lint/type error is REAL and must be fixed. When in doubt, treat it as REAL.

## Phase 0 — MANDATORY: read the repo agent rules (never skip)

0. **Artifact hygiene**: the run directory (`run_dir` from config) is LOCAL ONLY — never commit it.
   `init_run.py` adds it to `.git/info/exclude`; before ANY commit verify `git status --porcelain`
   shows no run-dir paths and never `git add` them.
1. Read the config (see resolution order above). Determine the mode.
2. `python scripts/init_run.py <run-id> --mode <mode>` (run-id = `<branch-or-issue>-<yyyymmdd-HHMM>`).
   It prints the absolute run dir and seeds the mailbox. Set `STATE.md` phase = `0-rules`.
3. Read the file at `agent_rules_file` **in full**. Hard gate: if missing/unreadable, STOP and
   tell the user.
4. Distill it into a numbered compliance checklist and write it to
   `<run_dir>/agents_rules.md`. Every later agent prompt embeds this verbatim, and the
   Evaluator's verdict MUST contain a per-rule `agents_md_compliance` section — a verdict lacking
   it is INVALID; re-run the Evaluator.

## Phase 1 — Freeze the GOAL

1. If `$ARGUMENTS` starts with an issue number: `gh issue view <n> --json title,body,labels,url`.
   Otherwise use the task description directly.
2. Fill `<run_dir>/GOAL.md`: a numbered acceptance checklist (observable behaviours, not
   implementation details), regression constraints, and explicit out-of-scope items.
3. **The GOAL is frozen.** New concerns discovered later go to `<run_dir>/backlog.md` — they never
   reopen or expand this PR. Compute a mission signature (hash of the acceptance list) into `STATE.md`.
4. If not already on a feature branch, create one (never work on the default branch).
5. Ask the user to confirm the GOAL before writing code (one short message, wait for reply).

## Phase 2 — Implement/verify loop (max 3 iterations)

Set `STATE.md` phase = `2-loop`. Each iteration:

1. **Lead** (`agents/lead.md`, filled with: frozen GOAL/SPEC, agents_rules checklist, current
   failing-test output if any, Evaluator blockers if any, and the mode).
   - budget mode: spawn ONE Lead subagent that plans + implements + writes `PLAN.md` and `REPORT.md`.
   - team mode: spawn the Lead to write `PLAN.md`, then spawn one **Worker** (`agents/worker.md`)
     per work-breakdown row **in parallel** (independent files only), then have the Lead merge the
     worker results into `REPORT.md`.
2. **Deterministic gate** (0 tokens): run `commands.unit_test` then `commands.lint`, following the
   **Test-execution policy** — re-run until GREEN (or every remaining failure is a classified
   local-environment failure). A REAL RED failure feeds back into the next Lead iteration.
   **Do not run the Evaluator on code that fails the deterministic gate.**
3. **Evaluator** (`agents/evaluator.md`, filled with: frozen GOAL/SPEC, agents_rules checklist,
   `git diff` of the branch, test results, and the 1-hop graph from `scripts/build_graph.py`).
   It reads GOAL+PLAN, runs tests and forms its own expectation, **then** reads REPORT. It obeys:
   - **Falsification gate**: a finding is a `blocker` ONLY with a concrete failing repro test /
     reproducing input. No repro → it is a `note`, never blocks.
   - **Scope lock**: only changed files + their 1-hop neighbors from the graph.
   - Output = the JSON verdict in `agents/evaluator.md` (with the mandatory `agents_md_compliance`
     array) written to `verdict_iter<n>.json`, plus the human summary in `VERDICT.md`.
4. Every reproduced blocker's failing test is **committed to the suite permanently** (regression
   corpus) — it can never be "re-found" later.
5. **Decision** (from the Evaluator, recorded in `STATE.md` ship state + `LOG.md`):
   - **SHIP** = all SPEC tests green (classified local-env failures count as green) AND lint clean
     AND zero reproducible blockers AND every compliance entry pass/justified-n/a → go to Phase 3.
   - **ITERATE** = a reproducible blocker remains and iteration < 3 → next iteration.
   - **BLOCKED**, or iteration 3 still has a reproducible blocker → STOP and surface to the user.

## Phase 3 — Integration gate (once, after SHIP — never inside the loop)

Set `STATE.md` phase = `3-integration`.
1. `bash scripts/preflight.sh "<integration_preflight from config>"` (empty = clean skip). If a
   cloud login is triggered, OAuth may open a browser — tell the user that is expected.
2. `python scripts/select_integration_tests.py` → the subset of integration tests whose files
   import the changed modules or reference the changed symbols (falls back to the config smoke set
   if empty). Do NOT run the full integration suite.
3. Run the subset with `commands.pytest` prefixed by `commands.integration_env` (e.g.
   `TZ=UTC .venv/bin/pytest <selected tests>`), following the **Test-execution policy**. A REAL
   RED failure → one extra Lead pass with the failure, then re-run only the failed tests.
   Local-environment failures are classified/logged and treated as pass.

## Phase 4 — Report + human approval gate (hard stop)

Set `STATE.md` phase = `4-report`.
1. `python scripts/build_graph.py --out <run_dir>/graph.json` → the 1-hop impact graph.
2. Assemble `<run_dir>/report_data.json` (schema in `render_report.py` header): title, product,
   branch, `mode`, `ship_state`, spec items with proving tests, per-symbol change cards from the
   verdicts, the concept primer (below), integration results, iteration log, raw logs.
3. **Concept primer**: from the diff's imports, list only the third-party/library APIs the change
   actually uses. One line each: what it does, why this PR needs it, and a stable doc link from
   your own knowledge (no web fetching by default).
4. Draft the full PR description into `<run_dir>/pr_body.md` **before rendering** (the report
   embeds it as an editable pane). Follow `pr_template_file` from config (falls back to the
   plugin's `pr_template.example.md`): a summary + change-card table + the inlined ```mermaid
   impact graph, a `Resolves #<n>` linked-issues line when an issue was given, and checked test/doc
   boxes with a short prose note naming the decisive tests. Pick a title (conventional-commit prefix
   matching the issue label, or a plain descriptive sentence).
5. `python scripts/render_report.py <run_dir> --open --package-prefix "<paths.package_prefix>"`
   → writes `report.html` (self-contained; Mermaid chart + editable PR pane + mailbox panel)
   **and auto-opens it in the default browser** because the change is ready to ship. Section 0 is
   the editable PR draft; edits persist via the section's **Download pr_body.md** button (Phase 5
   re-reads the file, so a downloaded/replaced `pr_body.md` wins).
6. **STOP — the workflow ends here.** Tell the user:
   - `report: file://<abs path>/report.html` — opened in your browser; section 0 is the editable
     PR draft, section 2 is the impact chart, section A is the mailbox.
   - `PR description draft: <run_dir>/pr_body.md — edit inline in the report (then Download) or edit
     the file directly`
   Do NOT create the PR, push, or treat "looks good" about the report as PR approval. Phase 5 runs
   ONLY when the user explicitly asks to open the PR AFTER having seen pr_body.md.

## Phase 5 — PR (only on explicit user command, never automatic)

Precondition: the user explicitly asked to create the PR in this session, after pr_body.md was
shown. If in doubt, ask. Set `STATE.md` phase = `5-pr`.
1. Re-read `pr_body.md` from disk (the edited version wins).
2. Run `commands.format`, commit (GPG-signed if `git.gpg_sign`; honor `git.co_author_trailer` —
   `none` means add no AI co-author trailer), push the branch.
3. `gh pr create --title <from pr_body.md> --body-file <run_dir>/pr_body.md`.
4. Report the PR URL. Never enable auto-merge.

## Cost discipline (recap)

- Orchestrator = this session (free). It never writes production code.
- budget mode: max ONE live subagent at a time, two roles total (Lead, Evaluator).
- team mode: parallel workers allowed; still one Evaluator, run after the deterministic gate.
- Deterministic gates always run BEFORE any Evaluator spawn.
- Iteration caps are hard: 3 loop passes, 1 integration retry.
