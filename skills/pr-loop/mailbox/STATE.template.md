# STATE — {{RUN_ID}}

> A human-readable snapshot of where the run is, written by the bootstrap node, then by the
> integrator each round and the reporter at the end. The *authoritative* loop state lives in the
> pr-graph script's variables — this file exists so a person (or a resumed session) can see the
> shape of the run without reading the workflow transcript.

- **Run id:** {{RUN_ID}}
- **Product:** {{PRODUCT}}
- **Pipeline:** {{MODE}}
- **Created:** {{TIMESTAMP}}
- **Branch:** <feature branch>
- **Models:** implementer=<resolved> · verifier=<resolved> · leads=<session model or resolved>
- **Graph shape:** max_iterations=<n> · implementers=<n> · refuters=<n>
- **Phase:** bootstrap | plan | implement | gate | verify | integration | report
- **Iteration:** 0 / <max>
- **Last decision:** —
- **Ship state:** ITERATE | SHIP | BLOCKED
