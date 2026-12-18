# CI

- Push to main: every job runs.
- Pull request that changes only Markdown or `docs/`: only `what changed` and `typecheck, lint, unit, build` run. The data, python, runner and e2e jobs are skipped.
- Any other pull request: all jobs run. e2e runs as three parallel groups: `visual` (baseline, screenshot diff, allowed differences, performance), `behavior` (filmed behavior, prototype behavior, interaction checklist) and `state` (persistence, ingest, axe).
