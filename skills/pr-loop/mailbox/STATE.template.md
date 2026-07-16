# STATE — {{RUN_ID}}

> Loop metadata maintained by the ORCHESTRATOR. One source of truth for "where are we".
> Update the phase and iteration after every step so the run is resumable.

- **Run id:** {{RUN_ID}}
- **Product:** {{PRODUCT}}
- **Mode:** {{MODE}}
- **Models:** lead=<resolved> · evaluator=<resolved> · worker=<resolved>
- **Created:** {{TIMESTAMP}}
- **Mission signature:** <hash of GOAL acceptance criteria — detects goal drift>
- **Phase:** 0-rules | 1-spec | 2-loop | 3-integration | 4-report | 5-pr
- **Iteration:** 0 / 3
- **Last decision:** —
- **Ship state:** ITERATE
- **Branch:** <feature branch>
