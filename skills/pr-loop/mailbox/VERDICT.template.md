# VERDICT — {{RUN_ID}}

> Written by the EVALUATOR each iteration. The machine-readable verdict lives in
> `verdict_iter<n>.json` (schema in agents/evaluator.md); this file is the human-readable
> summary. The orchestrator reads `decision` to choose the next step.

- **Iteration:** <n>
- **Decision:** SHIP | ITERATE | BLOCKED

## Why this decision

<1–3 sentences. SHIP only if zero reproducible blockers, every SPEC item has a passing proving
test, and every agent-rules compliance entry is pass or justified n/a.>

## Blockers (each REQUIRES a committed failing repro test)

| Symbol | Claim | Repro test | SPEC item |
|--------|-------|------------|-----------|
| …      | …     | `path::test` | #  |

## Notes (non-blocking observations)

- …

## Agent-rules compliance

| Rule | Status | Evidence |
|------|--------|----------|
| …    | pass/fail/n/a | … |
