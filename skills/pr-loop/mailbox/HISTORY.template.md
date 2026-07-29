# HISTORY — {{RUN_ID}}

> The one file **both sides** write to. The implement side appends a row when it dispatches work
> and when work lands; the verify side appends a row when it decides what to check and when it
> reaches a verdict. Read top-to-bottom it is the story of how the change converged — or why it
> did not.
>
> Append-only. One row per event, newest at the bottom. Never rewrite a row: a claim that was
> later refuted stays in the history, followed by the row that refutes it.

| Time (UTC) | Iter | Side | Change | Evidence |
|------------|------|------|--------|----------|
| {{TIMESTAMP}} | 0 | — | run initialised | — |
