# pr-loop

A **verified-PR agent graph** for Claude Code. It turns a GitHub issue or a task description into a
reviewed pull request — with a frozen spec, parallel implementers, a deterministic test+lint gate,
adversarial verifiers whose findings must survive independent refutation, a selected
integration-test gate, a **Mermaid impact chart**, and a self-contained **`report.html` that
auto-opens in your browser when the change is ready to ship**.

Since 0.3.0 the pipeline is a [**dynamic
workflow**](https://code.claude.com/docs/en/workflows) — [`workflows/pr-graph.js`](workflows/pr-graph.js),
a JavaScript script the workflow runtime executes in the background while your session stays free.

## Graph engineering, not loop engineering

The old design was a *loop*: the main session read a procedure, spawned a Lead, read its report,
spawned an Evaluator, read its verdict, decided whether to go again. Every plan, diff, test log and
verdict landed in one context window, and the orchestrator's judgement drifted as that window filled.

The new design moves the plan **into code**. The loop condition, the fan-out, the refutation quorum
and the thrash guard are branches in a script; intermediate results live in script variables; your
session sees one final answer.

|  | loop (≤ 0.2.0) | graph (0.3.0) |
|---|---|---|
| Who decides what runs next | the session, turn by turn | the script |
| Where intermediate results live | the session's context window | script variables |
| Agents per run | 2–5, mostly sequential | dozens, fanned out |
| The convergence rule | prose the orchestrator interprets | `if (blockers.length)` |
| Resumability | re-read the mailbox and hope | `resumeFromRunId`, cached agent results |
| What's repeatable | the instructions | the orchestration itself |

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

### Two orchestrators, two fleets

The implement side and the verify side each have a lead that decides *what* to do, and a fleet of
cheap agents that do it:

- **implement-lead** turns the plan (and last round's blockers) into a set of tasks that own
  **disjoint files**, then N **implementers** run in parallel on `sonnet`. An integrator merges
  them into `IMPLEMENTATION.md` and runs the deterministic gate.
- **verify-lead** forms its own expectation from GOAL + PLAN + the tests *before* it ever reads
  `IMPLEMENTATION.md`, then derives one check per lens. N **verifiers** run in parallel on `sonnet`,
  each trying to *break* the code. Every candidate blocker then faces K **refuters** prompted to
  refute it.

If the verify side disagrees — a blocker survives the refutation quorum — the script loops back to
the implement side with the failing repro test in hand. If it agrees, the run proceeds to the
integration gate and the report.

## The explainability page

Every run ends with a self-contained `report.html` (Mermaid impact chart, editable PR draft, dark
mode, opens via `file://`). Because the orchestration now runs in a background workflow rather than
in your session, the report also has to explain **the run itself** — section **7b · How the graph
decided** does that:

- the path the run actually took, as a diagram — rounds, gate results, which round skipped
  verification because the gate was red
- per round: the tasks dispatched and the files each owned, the gate result (including failures
  classified as local-environment, with the reason), and the checks the verify side derived
  *together with the expectation it formed before reading the implementation*
- per candidate blocker: the repro, the refutation vote (`refuted by 2 / 2`), the ruling, and —
  when it was dismissed — **the refuters' actual reasons**

That section is rendered from `graph_run.json`, which the script emits and the reporter node copies
to disk **verbatim**. The script is the only thing that observed every round, so the page is
grounded in its record rather than an agent's retelling. `render_report.py` reads that file
directly; nothing paraphrases it.

## Everything is written down

Nodes coordinate through markdown files in the run directory, not through a shared context:

| File | Written by | Read by |
|------|-----------|---------|
| `GOAL.md` | bootstrap, once | everyone — frozen, it never grows |
| `PLAN.md` | planner + implement-lead | verify-lead, *independently* |
| `IMPLEMENTATION.md` | integrator | verify-lead, **last**, to avoid anchoring |
| `VERDICT.md` | verify-lead | implement-lead, next round |
| `HISTORY.md` | **both sides**, every round | you — how the change converged, or why it didn't |
| `LOG.md` | every single-instance node | you — the append-only flight recorder |
| `STATE.md` | integrator + reporter | you |
| `backlog.md` | anyone | you — out-of-scope discoveries, and nowhere else |

**Write-race rule:** only single-instance nodes touch the shared mailbox. Fan-out agents write one
scratch file each (`impl/<task>.md`, `verify/<check>.md`) and their lead merges. Nothing needs locking.

## The invariants, enforced in code

Not instructions an agent may reinterpret — branches in `pr-graph.js`, each covered by a test:

1. **Falsification gate** — a finding is a blocker only with a repro test that fails *today*. Everything else is a note, and notes never block.
2. **Refutation quorum** — a blocker survives only if a majority of independent refuters fail to refute it *and* at least one personally reproduced it.
3. **Gate before verify** — a red unit-test or lint run loops straight back to the implementers. Not one verifier token is spent on code that fails the deterministic gate.
4. **Anti-anchoring** — the verify side forms its verdict before reading the implementers' narrative of success.
5. **Thrash guard** — two identical surviving-blocker sets in a row escalate to BLOCKED instead of burning another round.
6. **Scope lock** — verifiers see changed files and their 1-hop neighbours only. The GOAL never grows.
7. **Integration runs once**, after convergence, never inside the loop.
8. **The report always renders, but only auto-opens on SHIP.** A run that did not converge must not present itself as ready.

## Models

The fan-out roles are numerous and mechanical, so **implementers, verifiers and refuters default to
`sonnet`**. The lead roles do the reasoning-heavy work and **inherit your session model** unless you
name one. Set defaults in `models.*`, or override per run:

```
/pr-loop 123 --implementer-model sonnet --verifier-model opus
```

Accepted values: `opus | sonnet | haiku | fable`.

## Install

Requires Claude Code **v2.1.154+** with dynamic workflows enabled (on Pro, turn them on from the
Dynamic workflows row in `/config`).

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
/pr-loop 123                                         # resolve GitHub issue #123
/pr-loop 123 --implementers 8 --refuters 3           # wider fan-out, stricter quorum
/pr-loop https://github.com/org/repo/pull/1319       # work an existing PR
/pr-loop add retry to the S3 uploader with backoff   # free-text task
```

**Two human gates, both outside the workflow** — a running workflow accepts no user input, so
sign-off happens before and after, never mid-run:

1. Claude scouts the issue, drafts a frozen GOAL, and **waits for you to confirm it**. Then it
   launches the graph; `/workflows` shows live progress while your session stays free.
2. When the run returns SHIP, `report.html` opens and `pr_body.md` is waiting. **It creates the PR
   only when you explicitly ask**, after you've reviewed the draft.

## The plugin knows nothing about your stack

That is deliberate, and it is the whole portability story. The graph never names a language; every
stack-specific string is read at bootstrap from **two documents that live in your repo**:

| Document | What it carries | Who reads it |
|---|---|---|
| `.pr-loop/config.yaml` | how to build and check this repo — `unit_test`, `lint`, `format`, `repro_test`, paths, branch policy | the bootstrap node, which threads the commands into every downstream prompt |
| `agent_rules_file` (your `AGENTS.md`, `CONTRIBUTING.md`, …) | how to write code here | read **in full** at bootstrap, distilled into a numbered checklist that every verdict must answer rule by rule |

`repro_test` is the command that runs **one named test** rather than the whole suite — verifiers use
it for repro tests, and the integration gate uses it for the selected subset. It falls back to the
legacy `pytest` key, then to `unit_test`, so a Go or JS repo never sees a Python command:

```yaml
commands:
  unit_test:  npm test          # or: pytest -q tests/unit · go test ./...
  lint:       npm run lint      # or: ruff && mypy · golangci-lint run
  repro_test: npx vitest run    # or: pytest · go test -run
```

If a repo has **no** `.pr-loop/config.yaml`, `/pr-loop` will not launch the graph. It reads your
`Makefile` / `package.json` / CI workflow, drafts a config, **runs `unit_test` and `lint` once to
prove the commands work**, and asks you to confirm it — then it belongs in git, so the next run and
the next contributor inherit it. A config that has not been run is a guess.

## Configuration

Everything repo-specific is in one file (`.pr-loop/config.yaml`); see
[`skills/pr-loop/config.example.yaml`](skills/pr-loop/config.example.yaml) for every key. Highlights:

- `commands.*` — your test / lint / format / pytest commands and integration env prefix.
- `paths.*` — `src_root`, optional `package_prefix` (collapses the overview chart), test dirs, run dir.
- `agent_rules_file` — the contribution/agent-rules file (e.g. `AGENTS.md`) read at bootstrap and
  checked in every verdict.
- `graph.*` — `max_iterations`, `max_implementers`, `refuters`, and the verifier `lenses`.
- `integration_preflight` — optional one-shot auth/setup command before the integration gate.
- `git.*` — default branch, GPG signing, co-author trailer policy.

## Deterministic scripts (zero LLM tokens)

Under `skills/pr-loop/scripts/` — graph nodes call these instead of spending agent turns:

- `init_run.py` — create the run dir + seed the mailbox from templates, git-exclude the run root.
- `build_graph.py` — hunk-level 1-hop impact graph → `graph.json` (feeds the Mermaid chart and the verifiers' scope lock).
- `select_integration_tests.py` — pick only the integration tests relevant to the diff.
- `render_report.py` — build the self-contained `report.html` (`--open` auto-opens the browser).
- `preflight.sh` — run the configured integration preflight (or cleanly skip).
- `diff_symbols.py` / `_config.py` — shared helpers (config loading needs no third-party deps).

## Tests

The graph's orchestration is testable without spending a token: `tests/graph_harness.js` stubs the
workflow runtime (`agent`/`parallel`/`pipeline`/`phase`/`log`/`args`) and enforces its documented
restrictions, and `tests/test_graph.js` drives the real `pr-graph.js` through scripted scenarios.

```bash
python3 tests/run_graph_tests.py           # uses node if present, else an embedded QuickJS
uv run --with quickjs python tests/run_graph_tests.py   # no node needed
```

It asserts the behaviour that matters: verifiers agree → SHIP in one round; a surviving blocker
loops the implementers with the repro in hand; a refuted finding does *not* loop; a red gate skips
verification entirely; an identical blocker set twice escalates to BLOCKED; fan-out roles run on
sonnet and leads inherit; a dead agent doesn't crash the run.

## Repo layout

```
.claude-plugin/{plugin.json, marketplace.json}
workflows/pr-graph.js                   # THE GRAPH — the whole orchestration
commands/pr-loop.md                     # /pr-loop slash command (scout · confirm · launch)
skills/pr-loop/
  SKILL.md                              # how the session launches and gates the graph
  config.example.yaml                   # copy to <repo>/.pr-loop/config.yaml
  pr_template.example.md
  mailbox/*.template.md                 # GOAL/PLAN/IMPLEMENTATION/VERDICT/HISTORY/STATE/LOG seeds
  scripts/*.py, preflight.sh
tests/{graph_harness.js, test_graph.js, run_graph_tests.py}
examples/dqx.config.yaml
```

Node prompts live **only** in `workflows/pr-graph.js`. There is no `agents/` directory any more —
the 0.2.0 role templates were merged into the graph so there is exactly one source of truth.

## Troubleshooting

- **`Unknown command: /pr-loop`** — the plugin's commands load at session start. After
  `/plugin install pr-loop@pr-loop`, **restart Claude Code** (or start a new session) so the command
  registers. You can also invoke the skill directly by name: `/pr-loop:pr-loop <args>`.
- **"Dynamic workflows are not enabled for this session"** — turn them on in `/config` (Pro), or ask
  your admin: they can be disabled org-wide via `disableWorkflows` in managed settings.
- **The run stops for permission prompts mid-flight** — workflow subagents inherit your tool
  allowlist. Add the test/lint/`gh` commands the nodes need to your allowlist before a long run.
- **After editing this repo, the change doesn't take effect** — Claude Code runs the **installed**
  copy from `~/.claude/plugins/cache/...`, not your working tree. Push your changes, then
  `/plugin marketplace update pr-loop` and `/plugin install pr-loop@pr-loop` (or reinstall). To test
  local edits without publishing, launch Claude Code with `--plugin-dir <path-to-this-repo>`.

## Credit

The mailbox / fresh-context-per-role idea is inspired by
[albiol2004/trio-agent-loop](https://github.com/albiol2004/trio-agent-loop). The graph shape follows
Anthropic's [dynamic workflows](https://claude.com/blog/introducing-dynamic-workflows-in-claude-code)
patterns — pipeline-by-default, adversarial verify, loop-until-dry.

## License

MIT — see [LICENSE](LICENSE).
