---
description: Run the verified-PR agent graph on an issue number, PR, or task description. Freezes the GOAL with you, then launches the pr-graph dynamic workflow.
argument-hint: <issue-number | PR | task description> [--iterations N] [--implementers N] [--refuters N] [--implementer-model M] [--verifier-model M] [--lead-model M] [--skip-integration]
allowed-tools: ["Bash(echo:*)", "Bash(ls:*)", "Bash(command:*)", "Bash(date:*)"]
---

## Context

```!
echo "SKILL_DIR=${CLAUDE_PLUGIN_ROOT}/skills/pr-loop"
echo "RUN_STAMP=$(date -u +%Y%m%d-%H%M)"
ls "${CLAUDE_PLUGIN_ROOT}/skills/pr-loop/SKILL.md" >/dev/null 2>&1 && echo "OK: SKILL.md found" || echo "WARN: falling back to the on-disk lookup in SKILL.md"
```

## Run the pipeline

Read `${CLAUDE_PLUGIN_ROOT}/skills/pr-loop/SKILL.md` **by that absolute path** and follow it for:
**$ARGUMENTS**

The pipeline is a dynamic workflow — an agent graph — not a loop you drive turn by turn. Your job
in this session is the four steps in the SKILL:

1. **Scout inline.** Read the config with `scripts/_config.py`; resolve the issue/PR with `gh`.
2. **Freeze the GOAL and get the user to confirm it.** One short message, then wait. This is a hard
   gate: a running workflow accepts no user input, so an unconfirmed GOAL cannot be fixed later.
3. **Launch the graph.** Call the **Workflow** tool with `{name: "pr-loop:pr-graph", args: {...}}`,
   passing the confirmed `goal`, the `issue`, the `RUN_STAMP` above as `timestamp`, and the graph
   knobs from the config's `graph:`/`models:` blocks overridden by any flags in `$ARGUMENTS`. Pass
   `args` as real JSON, not a JSON-encoded string. The run goes to the background — `/workflows`
   shows live progress.
4. **Report the outcome.** On SHIP, `report.html` has already opened; point the user at it and at
   `pr_body.md`. On BLOCKED, surface the surviving blockers with their repro tests and stop.

Do **not** create the PR. That is a second explicit human gate (SKILL step 5), and it runs only if
the user asks for it later, after they have seen `pr_body.md`.
