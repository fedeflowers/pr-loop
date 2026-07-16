---
description: Run the mailbox-driven verified-PR pipeline on an issue number or task description (optional --mode budget|team; per-role model overrides).
argument-hint: <issue-number | task description> [--mode budget|team] [--lead-model M] [--evaluator-model M] [--worker-model M]
---

Invoke the **pr-loop** skill to run the full verified-PR pipeline for: $ARGUMENTS

Follow `skills/pr-loop/SKILL.md` exactly — Phases 0–4 run automatically; Phase 5 (creating the PR)
runs only on an explicit later command from the user after they have seen the report.
