<!--
Generic pull-request body format for the pr-loop skill. Copy/adapt to mirror your repo's own
.github/pull_request_template.md, then point `pr_template_file` in config.yaml at your copy.

How the Report node fills it:
- ## Summary — 1-3 plain-language sentences on WHAT changed and WHY. Then the change-card table
  (symbol | change) and the ```mermaid impact graph (renders natively on GitHub).
- ## Linked issues — a GitHub closing keyword ("Resolves #<n>") when an issue was given.
- ## Tests — check the boxes that actually apply this run, plus a short note naming the decisive
  tests and the lint/gate result.
- Title — a conventional-commit prefix (feat/fix/…) or a plain descriptive sentence.
-->

## Summary

<one-to-three-sentence summary of what changed and why>

| Symbol | Change |
|---|---|
| … | … |

<optional: blast-radius note + ```mermaid impact graph>

## Linked issues

Resolves #<n>

## Tests

- [ ] manually tested
- [ ] added unit tests
- [ ] added integration tests
- [ ] added end-to-end tests

<short prose: decisive tests by name + lint/gate result>

## Documentation

- [ ] added/updated docs
- [ ] no docs needed (transparent at the API surface)
