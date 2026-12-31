# Tasks

The rolling work log for bridgestruct. Every session appends a dated entry; the log is the memory.

## Initial stamp

- Stamped from the coreforge shell. Replace the landing (`web/src/pages/Home.jsx`), the docs home (`docs/index.md`), and the tagline/description in `site.config.js`.

## 2026-12-30 - Round 6: polish before the 1.0.0 cut

- Proved the shipped artifact in a clean directory and found the installed CLI
  was a silent no-op: the entry guard compared `argv[1]` with
  `import.meta.url`, and an installed `bin` is a symlink. Fixed, with an `EPIPE`
  fix alongside it.
- Exported the delivery types a caller needs and replaced the `NodeJS` namespace
  in the published declarations, so a consumer without `@types/node` typechecks.
- Made delivery and cursors survive the process: a file-backed queue for a
  message that could not be delivered, a file-backed cursor store shared per
  path, and two receipts that spawn real processes.
- Added `RateLimitError`, the demo (`examples/two-bridges/demo.ts`), the adapter
  docs page, and the install-to-first-call path in the README and docs.
- No publish and no tag this round. Report:
  `labs/reports/T6_BRIDGESTRUCT_POLISH.md`.

## 2026-12-30 - Round 7: subagents and delegation

- Added `subagents` to the bridge shape: `native`, `pool`, `none`. OpenHands
  declares `native`; the three empty slots declare `none` and nothing else.
- Built the pool delegator: reuse by exact title, `sandbox_gone` refusal, start
  when nothing matches, final answer as the result. `findByTitle` on OpenHands
  backs it, with `ambiguous_title` for two identical titles.
- `delegate(task, { title, isolation, policy })` with `native` / `pool` / `auto`,
  and `auto` falling back on a refusal, a plan limit or a rate limit but never
  on a `401`.
- `buildBrief` for the brief rule: a child has no history, so the goal, the
  constraints, the paths and the way back are written out, and an empty goal is
  refused.
- The native verdict: declared and unavailable. Verified against
  `app.all-hands.dev/openapi.json` - the child launch authenticates with the
  sandbox `X-Access-Token`, so an account key cannot call it. `auto` runs the
  pool. `cancel` refuses for the same reason: no verified stop.
- Docs: `docs/delegate.md`, the nav entry, the index and README sections, and
  PRD section 9 with what is implemented and what is not.
- No publish and no tag this round. Report:
  `labs/reports/T7_BRIDGESTRUCT_SUBAGENTS.md`.
