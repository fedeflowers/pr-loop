# IMPLEMENTATION — {{RUN_ID}}

> Written by the INTEGRATOR node each iteration, by merging the implementers' `impl/*.md`
> fragments into one coherent document. The verify side reads this **last** — only after it has
> run the tests and formed its own expectation — so it never anchors on the implementers'
> narrative of success.
>
> Append a new `## Iteration <n>` section per round. Never delete an earlier one.

- **Run:** {{RUN_ID}}
- **Product:** {{PRODUCT}}
- **Created:** {{TIMESTAMP}}

## Iteration 1

- **Status:** green | red

### What changed

| File | Symbol | What / why | SPEC item |
|------|--------|------------|-----------|
| …    | …      | …          | #         |

### SPEC items addressed

- [ ] #1 — proven by `tests/…::test_…`

### Deterministic gate

- unit tests: <pass/fail + the decisive summary>
- lint / types: <pass/fail + the decisive summary>
- environment-classified failures: <test id — concrete environment reason> (these count as passing)

### Remaining (if red)

- …
