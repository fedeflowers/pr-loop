# VERDICT — {{RUN_ID}}

> Written by the VERIFY-LEAD each iteration; the machine-readable twin lives in
> `verdict_iter<n>.json`. The **decision is computed by the graph**, not chosen here: the script
> counts the refutation votes and the verify-lead records the outcome. The implement-lead reads
> this file at the top of the next round.

- **Iteration:** <n>
- **Decision:** SHIP | ITERATE | BLOCKED

## Why this decision

<1–3 sentences. SHIP only when no candidate blocker survived refutation, every SPEC item has a
passing proving test, and every agent-rules compliance entry is pass or justified n/a.>

## Blockers — survived the refutation quorum

Each one REQUIRES a repro test that fails today. A majority of the independent refuters failed to
refute it, and at least one of them reproduced it first-hand.

| Symbol | Claim | Repro test | SPEC item | Votes (refuted / total) |
|--------|-------|------------|-----------|-------------------------|
| …      | …     | `path::test` | #       | 0 / 2                   |

## Refuted candidates (recorded, never blocking)

| Symbol | Claim | Why it was refuted |
|--------|-------|--------------------|
| …      | …     | …                  |

## Notes (non-blocking observations)

- …

## Agent-rules compliance

| Rule | Status | Evidence |
|------|--------|----------|
| …    | pass/fail/n/a | … |
