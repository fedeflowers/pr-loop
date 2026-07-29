---
name: pr-loop
description: End-to-end verified-PR pipeline built as a dynamic workflow — a JavaScript agent graph that plans, fans work out to parallel implementers, runs a deterministic gate, fans out adversarial verifiers whose findings must survive independent refutation, and loops the implementers again whenever the verify side disagrees. Nodes coordinate through markdown files (GOAL/PLAN/IMPLEMENTATION/VERDICT/HISTORY/LOG) and the run ends with a Mermaid impact chart and a self-contained report.html. Use when the user asks to resolve an issue, build a feature/bugfix PR, or invokes /pr-loop.
---

# /pr-loop — a verified-PR agent graph

The pipeline is **not** a loop you drive turn by turn. It is a [dynamic
workflow](https://code.claude.com/docs/en/workflows): a JavaScript script the workflow runtime
executes in the background, spawning subagents according to control flow written in code.

- The graph: [`workflows/pr-graph.js`](../../workflows/pr-graph.js) at the plugin root.
- Your job in this session: **scout, freeze the GOAL, get the user to confirm it, launch the
  workflow, and hold the two human gates.** You do not orchestrate the iterations — the script does.

> **This is a procedure to execute, not a document to summarize.** The pipeline is worthless unless
> you actually (a) freeze a GOAL the user confirms and (b) **call the Workflow tool**. If you find
> yourself explaining what the graph would do, or hand-spawning Lead/Evaluator subagents with the
> Agent tool, stop — that is the pre-0.3.0 design and it is gone. One `Workflow` call runs the
> whole pipeline.
>
> Invoking this skill **is** the opt-in that authorizes the Workflow tool. You do not need the user
> to say "use a workflow" or type `ultracode`, and you must not ask them to.

> Why a graph and not a loop: with a session loop, every intermediate result — every plan, diff,
> test log, and verdict — lands in one context window, and the orchestrator's judgement drifts as
> it fills. In a graph, the loop condition, the fan-out, the refutation quorum and the thrash guard
> are *code*. Intermediate results live in script variables. The session sees one final answer.

---

## The graph

```mermaid
graph TD
  B[Bootstrap<br/><i>config · run dir · frozen GOAL · rules checklist</i>] --> P[Plan<br/><i>disjoint work breakdown</i>]
  P --> IL[implement-lead<br/><i>dispatch</i>]
  IL --> I1[implementer ×N<br/><i>sonnet, parallel</i>]
  I1 --> G[Gate<br/><i>integrator: merge + unit tests + lint</i>]
  G -->|RED| IL
  G -->|GREEN| VL[verify-lead<br/><i>derive checks, anti-anchored</i>]
  VL --> V1[verifier ×N<br/><i>sonnet, one per lens</i>]
  V1 --> R[refuter ×K per candidate<br/><i>sonnet, try to REFUTE</i>]
  R --> Q{blockers survive<br/>the quorum?}
  Q -->|yes, and iter < cap| IL
  Q -->|yes, and cap or repeat| BL[BLOCKED]
  Q -->|no| INT[Integration gate<br/><i>diff-selected subset</i>]
  INT --> REP[Report<br/><i>impact graph · report.html · pr_body.md</i>]
  BL --> REP
```

Two roles fan out, and both run on a cheap model because their work is bounded and mechanical:

| Node | Count | Model | Writes |
|------|-------|-------|--------|
| bootstrap / planner / implement-lead / integrator / verify-lead / reporter | 1 each | inherits the session model | the shared mailbox |
| **implementer** | one per task, parallel | `sonnet` | `impl/<task>.md` only |
| **verifier** | one per lens, parallel | `sonnet` | `verify/<check>.md` + repro tests |
| **refuter** | `refuters` per candidate blocker | `sonnet` | nothing |

**Write-race rule.** Only single-instance nodes touch the shared mailbox. Fan-out agents write
one scratch file each, and their lead merges. That is why no file needs locking.

**Isolation rule.** Implementers deliberately share one working tree — no `isolation:'worktree'`.
The implement-lead assigns **disjoint files**, and an implementer that needs a file outside its
assignment must stop and report rather than widen scope.

## The mailbox

`init_run.py` seeds these under `<run_dir>/<run-id>/`:

| File | Written by | Read by |
|------|-----------|---------|
| **GOAL.md** | bootstrap, once | everyone — it is frozen and never grows |
| **PLAN.md** | planner + implement-lead | verify-lead, *independently*, before it sees the implementation |
| **IMPLEMENTATION.md** | integrator | verify-lead, **last**, after it has formed its own verdict |
| **VERDICT.md** | verify-lead | implement-lead on the next round |
| **HISTORY.md** | **both sides**, every round | humans — the story of how the change converged |
| **LOG.md** | every single-instance node | humans — the append-only flight recorder |
| **STATE.md** | integrator + reporter | humans |
| `backlog.md` | anyone | humans — out-of-scope discoveries go here and nowhere else |

## The invariants the graph enforces in code

These are not instructions an agent may reinterpret; they are branches in `pr-graph.js`.

1. **The falsification gate.** A finding is a blocker only with a repro test that fails today,
   written under `<run>/repro/`. Anything else is a note, and notes never block.
2. **Refutation quorum.** Every candidate blocker faces `refuters` independent agents prompted to
   *refute* it, defaulting to refuted when uncertain. It survives only if a majority fail to
   refute **and** at least one of them personally reproduced it. The script counts the votes.
3. **The gate comes first.** A red unit-test or lint run loops straight back to the implementers.
   Not one verifier token is spent on code that fails the deterministic gate.
4. **Anti-anchoring.** The verify-lead reads GOAL and PLAN, runs the tests, forms its own
   expectation, and only *then* reads IMPLEMENTATION.md.
5. **Thrash guard.** Two identical surviving-blocker sets in a row escalate to BLOCKED instead of
   burning another round.
6. **Scope lock.** Verifiers may only touch changed files and their 1-hop neighbours from
   `build_graph.py`. The GOAL never grows.
7. **The integration gate runs once**, after the loop converges — never inside it.
8. **The report always renders**, but only auto-opens on SHIP. A run that did not converge must
   not present itself as ready.

## What you do in this session

### 1. Scout (inline, before launching anything)

- Resolve the skill dir and interpreter, then read the config:
  ```bash
  PY="$(command -v python3 || command -v python)"
  SKILL_DIR="${CLAUDE_PLUGIN_ROOT:+$CLAUDE_PLUGIN_ROOT/skills/pr-loop}"
  [ -f "$SKILL_DIR/SKILL.md" ] || SKILL_DIR="$(ls -dt "$PR_LOOP_SKILL_DIR" \
      "$HOME"/.claude/plugins/cache/*/pr-loop/*/skills/pr-loop \
      "$HOME"/.claude/plugins/marketplaces/*/skills/pr-loop \
      "$HOME"/.claude/plugins/marketplaces/*/*/skills/pr-loop 2>/dev/null | head -1)"
  "$PY" "$SKILL_DIR/scripts/_config.py"
  ```
- If `$ARGUMENTS` is an issue number: `gh issue view <n> --json title,body,labels,url`.
  If it is a PR: `gh pr view <n> --json title,body,labels,url,headRefName` (and `gh pr checkout <n>`
  when asked to work an existing PR). Otherwise use the task description as given.

**Config gate — the plugin knows nothing about this repo.** Everything stack-specific comes from
the repo's own `.pr-loop/config.yaml`. `_config.py` prints which file it resolved; if it fell back
to the plugin's `config.example.yaml`, this repo has no config yet and the generic `make test` /
`make lint` defaults will simply fail partway through the run.

When that happens, do **not** launch the workflow. Instead:

1. Work out how this repo actually builds and checks itself — read its `Makefile`, `package.json`
   scripts, `pyproject.toml`, `justfile`, CI workflow, and its `AGENTS.md`/`CONTRIBUTING.md`.
   The CI workflow is usually the most reliable source: it is what the repo runs for real.
2. Write `<repo>/.pr-loop/config.yaml` from `$SKILL_DIR/config.example.yaml`, filling in
   `commands.*`, `paths.*`, `agent_rules_file`, and `git.default_branch`.
3. **Verify it before trusting it** — actually run `commands.unit_test` and `commands.lint` once
   and show the user the result. A config that has not been run is a guess.
4. Show the user the file and get it confirmed alongside the GOAL, then commit it to the repo. It
   is a normal repo document, not a run artifact: it belongs in git so the next run and the next
   contributor inherit it.

The same applies to `agent_rules_file`. If the repo has no `AGENTS.md`/`CONTRIBUTING.md`, say so
and agree with the user what to point at — the bootstrap node hard-stops on an unreadable rules
file rather than proceeding without a compliance checklist.

### 2. Freeze the GOAL and get it confirmed — **the first human gate**

Draft a numbered acceptance checklist of **observable behaviours** (not implementation details),
plus regression constraints and explicit out-of-scope items. Show it to the user and wait for a
reply. The workflow refuses to start without it, and it can never be renegotiated mid-run: the
runtime takes no user input once a workflow is running.

### 3. Launch the graph — this is the step the whole skill exists for

Call the **Workflow** tool with `{name: "pr-loop:pr-graph", args: {...}}`:

```json
{
  "goal": "<the confirmed GOAL text, verbatim>",
  "issue": "#123",
  "branch": "fix/123-widget-cache",
  "timestamp": "20260729-1200",
  "maxIterations": 3,
  "maxImplementers": 6,
  "refuters": 2,
  "models": { "implementer": "sonnet", "verifier": "sonnet" }
}
```

- `goal` is **required**. `timestamp` must be supplied by you (`date -u +%Y%m%d-%H%M`) — the
  workflow runtime has no clock, because that would break resume.
- Take `maxIterations` / `maxImplementers` / `refuters` / `lenses` / `models` from the config's
  `graph:` and `models:` blocks, overridden by any flags in `$ARGUMENTS`.
- Pass `args` as real JSON, never as a JSON-encoded string.
- The run happens in the background. `/workflows` shows live progress; the session stays free.
- Claude Code will show an approval card for the run (phases + a token caution). That is expected —
  it is the runtime's own gate, not a sign anything is wrong.
- If the name does not resolve (`Workflow "pr-loop:pr-graph" not found`), the installed plugin copy
  predates 0.3.0. Fall back to `{scriptPath: "$SKILL_DIR/../../workflows/pr-graph.js", args: {...}}`
  and tell the user to run `/plugin marketplace update pr-loop` then `/plugin install pr-loop@pr-loop`
  and restart.

### 4. When it returns

The workflow returns `{decision, runDir, iterations, rounds, blockers, report, nextStep}`.

- **SHIP** — `report.html` has already opened in the browser. Tell the user:
  - `report: file://<runDir>/report.html` — section 0 is the editable PR draft, section 2 the
    impact chart, section A the mailbox.
  - `PR description draft: <runDir>/pr_body.md`
- **BLOCKED** — do not spin. Surface the surviving blockers, each with its failing repro test, and
  point at `VERDICT.md` and `HISTORY.md`. Ask the user how to proceed.

**Stop here.** "Looks good" about the report is not PR approval.

### 5. Open the PR — **the second human gate**, only on an explicit later request

Precondition: the user explicitly asked to create the PR, in this session, after seeing
`pr_body.md`.

1. Re-read `pr_body.md` from disk (the edited version wins — the report's **Download pr_body.md**
   button replaces the file).
2. Run `commands.format`, commit (GPG-signed if `git.gpg_sign`; honour `git.co_author_trailer` —
   `none` means add no AI co-author trailer), push the branch.
3. `gh pr create --title <from pr_body.md> --body-file "<runDir>/pr_body.md"`.
4. Report the PR URL. Never enable auto-merge.

## Resuming, and iterating on the graph itself

Every Workflow invocation persists its script and returns `scriptPath` and `runId`. To resume a
stopped run: `Workflow({scriptPath, resumeFromRunId})` — completed `agent()` calls with unchanged
prompts return cached results instantly. Because the fan-out is many small agents rather than a few
long ones, a stopped run keeps most of its progress.

To change the orchestration, edit `workflows/pr-graph.js` and re-launch with `{scriptPath}`. Verify
the change first — `python3 tests/run_graph_tests.py` executes the graph against a stubbed runtime
and asserts the control flow (loop on disagreement, stop on agreement, gate-before-verify, thrash
guard, fan-out models) without spending a token.

## The deterministic scripts (zero tokens, called by the nodes)

| Script | Used by | What it does |
|--------|---------|--------------|
| `scripts/_config.py` | bootstrap | resolves the config |
| `scripts/init_run.py` | bootstrap | seeds the run dir + mailbox, git-excludes the run root |
| `scripts/build_graph.py` | verify-lead, reporter | the 1-hop import/impact graph |
| `scripts/diff_symbols.py` | build_graph, select_integration_tests | changed files and symbols |
| `scripts/select_integration_tests.py` | integration gate | the integration subset the diff actually touches |
| `scripts/preflight.sh` | integration gate | optional one-shot auth/service preflight |
| `scripts/render_report.py` | reporter | the self-contained `report.html` |

## Test-execution policy (applies to every test run in the graph)

1. **Iterate to green.** A RED result feeds back into the next round, within the iteration cap.
2. **Local-environment failures count as pass** — but only when the root cause is demonstrably the
   machine/account setup (missing or expired cloud auth, no service/DB available, a missing
   optional dependency, no network, an unpinned timezone/locale), and each one is logged with the
   test id and the concrete reason.
3. **Never fake or mask a real failure.** An assertion failure, an exception from the changed code,
   or a lint/type error is REAL. When in doubt, it is REAL.

## Cost

A graph run spawns dozens of agents and costs meaningfully more than a conversational pass. The
cheap controls, in order of effect: lower `maxIterations`, lower `maxImplementers`, drop `refuters`
to 1, trim `lenses`. `/workflows` shows per-agent token usage live and lets you stop a run.
