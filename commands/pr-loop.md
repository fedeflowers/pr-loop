---
description: Run the mailbox-driven verified-PR pipeline on an issue number, PR, or task description (optional --mode budget|team; per-role model overrides).
argument-hint: <issue-number | PR | task description> [--mode budget|team] [--lead-model M] [--evaluator-model M] [--worker-model M]
allowed-tools: ["Bash(echo:*)", "Bash(ls:*)", "Bash(command:*)"]
---

## Locate the pr-loop skill (absolute path — do not use relative paths)

```!
echo "SKILL_DIR=${CLAUDE_PLUGIN_ROOT}/skills/pr-loop"
ls "${CLAUDE_PLUGIN_ROOT}/skills/pr-loop/SKILL.md" >/dev/null 2>&1 && echo "OK: SKILL.md found" || echo "WARN: falling back to on-disk lookup in SKILL.md BOOTSTRAP"
```

## Run the pipeline

Read `${CLAUDE_PLUGIN_ROOT}/skills/pr-loop/SKILL.md` **by that absolute path** and execute it exactly
for: **$ARGUMENTS**

- Use the `SKILL_DIR` printed above as the skill directory for every script/agent reference (this is
  the skill's `BOOTSTRAP` step — if `CLAUDE_PLUGIN_ROOT` was empty, run the fallback resolver in the
  SKILL's BOOTSTRAP section instead).
- Phases 0–4 run automatically and stop at the human approval gate (the report opens in the browser).
- Phase 5 (creating the PR) runs ONLY on an explicit later command from the user, after they have
  seen the report and `pr_body.md`.
- You are the orchestrator: you must actually run the deterministic scripts AND spawn the Lead and
  Evaluator subagents via the Agent/Task tool — they coordinate through the markdown mailbox files.
