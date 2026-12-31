# T7 — Bridgestruct, round 7: subagents and delegation

Date: 2026-12-30. Branch `feat/subagents-round7` → `staging` → `main`.
Version stays `0.9.0`. No publish, no tag.

## What was asked

The approved design: a `subagents` capability (`native` / `pool` / `none`), one
`delegate(task, { title, isolation, policy })` surface, a policy that never loses
a task on fallback, and a `buildBrief` helper so a caller cannot forget that a
child has no history.

## What shipped

**The capability.** `subagents` sits on the bridge next to `capabilities`,
`inbound` and `delivery`, and every adapter and every fixture declares one.

| Adapter | `subagents` | Why |
|---|---|---|
| `openhands` | `native` | The service can launch a child; see the verdict below |
| `freebuff` | `none` | No verified contract, no invented endpoint |
| `vant` | `none` | Same |
| `kilo-cloud` | `none` | Same |

**The pool.** `createDelegator(bridge)` / `delegate(bridge, input)`:

- finds a conversation by **exact** title and sends the brief there;
- refuses with `sandbox_gone` when the found conversation's sandbox is dead;
- starts a new conversation when nothing matches, and returns its id;
- returns the child's final answer as the result.

**`findByTitle` on OpenHands.** Real: `GET /api/v1/app-conversations/search?
title__contains=…&limit=50`, then an exact comparison in the adapter, because the
service's filter is a substring match. Two exact matches are `ambiguous_title`.

**The policy.** `native`, `pool`, `auto` (default). `auto` falls back on a
`CapabilityError`, an `UnsupportedError`, a `RateLimitError`, or an HTTP `402`,
`403` or `429`, and never on a `401`. The brief is the same text on both paths.

**`buildBrief`.** `{ goal, context?, constraints?, paths?, report? }` → one
self-contained text that opens with the no-history line. An empty goal is a
`UsageError`, not a send.

**One surface.** `delegate` returns a handle with `status()`, `result({ waitMs })`
and `cancel()`. Every result carries `path` (`native` or `pool`),
`conversationId`, `state`, and `fallbackReason` when a fallback happened.

## The native verdict for OpenHands: declared, not available

Verified against `https://app.all-hands.dev/openapi.json` (312 paths) on
2026-12-30:

- The only child-launch operation is
  `POST /api/v1/webhooks/conversations/{conversation_id}/children`.
- Its security scheme is `APIKeyHeader`, which is the **`X-Access-Token`** header
  — the token of the sandbox that calls — not the account bearer key every other
  endpoint takes.
- Its own description: "Start a child of `conversation_id` for the sandbox that
  calls … `isolation` is not applicable here: children share the parent's
  sandbox", and the request schema is "sent by the `start_child_conversation`
  tool to a child-launch endpoint".

So `launchChild` on the OpenHands bridge throws a `CapabilityError` that names
the tool and the header, and `auto` falls through to the pool, which runs the
child as its own conversation. Nothing was faked and no endpoint was invented.

What the account key *can* do, and what the pool uses: search conversations
(`title__contains`, `include_sub_conversations`), read a conversation, read its
events, send a message, start a conversation on a repository and branch.

`cancel()` refuses for the same class of reason: the only stop in the spec is
`POST /api/organizations/{org_id}/conversations/{id}/stop`, which needs an
organization id the library does not hold. A `cancel` that returns while the
child keeps running would be worse than one that says no.

## Tests

`npm test`: **146 tests, 146 pass, 0 fail** (116 before this round; 30 new).

New files:

| File | What it pins |
|---|---|
| `test/delegate-pool.test.ts` (12) | reuse by exact title, `sandbox_gone` refusal with nothing sent or started, start when nothing matches, start when the adapter cannot search, final answer, finished-without-answer is `failed`, wait through running, wait timeout, no-start refusal, empty-adapter refusal, `cancel` refusal, empty task refused |
| `test/delegate-auto.test.ts` (7) | native succeeds and the pool is never touched; native refuses → pool runs with the same brief; plan limit → pool; adapter `none` → pool; `native` policy on a pool adapter is a `CapabilityError`; a `401` is not a fallback; `isNativeFallback` table |
| `test/brief.test.ts` (5) | all four sections present, default report, empty sections omitted, blank goal refused, deterministic text |
| `test/find-by-title.test.ts` (6) | exact match with the `title__contains` request, substring is not a match, `ambiguous_title`, blank title refused without a request, the native refusal names the tool and the header and calls nothing, the empty slots declare `none` |

`test/cli.test.ts` updated for the `subagents:` column in `bridgestruct services`.

## Gates

| Gate | Result |
|---|---|
| `npm run lint` | pass |
| `npm run typecheck` | pass |
| `npm test` | 146/146 |
| `npm run build` | pass |
| `npm run site:check` | 41 gates ran, 13 skipped; `DOCS LINKS` and `DOCS STYLE` see 12 files |
| `npm run sync:check` | pass |

## Receipt from the built artifact

`node --input-type=module` against `dist/index.js`, with a fake bridge:

```
--- brief ---
You are a fresh conversation with no history from the conversation that delegated this task. ...

Goal
Make site:check pass
findByTitle: site-check fix
send to conv-existing brief bytes: 442
path: pool | reused: true | state: done | answer: the gate was the docs nav
openhands subagents: native
native refuses: capability - openhands launches a child from inside a running sandbox (the start_child_conversation too...
```

`bridgestruct services` now prints the mode:

```
openhands | implemented | configured: no | capabilities: list, read, send, start, status | inbound: poll | delivery: midstream | subagents: native
freebuff  | not implemented yet | ... | delivery: none | subagents: none
```

## Docs

- `docs/delegate.md` — "Delegating work": the three modes, the policy table
  (including what each policy does per adapter mode), the brief rule, the reuse
  rules, the `cancel` refusal, and the OpenHands verdict with the spec evidence.
- `docs/_data/nav.yml` — the page is in the menu, so the docs-links gate reaches it.
- `docs/index.md` — a "Delegating work" section with the call and the fallback rule.
- `README.md` — the same, shorter, with the mode table.
- PRD `## 9. Subagents and delegation (built)` — the design, the policy table,
  and what is implemented versus not. Later sections renumbered; `§9a`/`§9b`
  references became `§10a`/`§10b`.
- `AGENTS.md` — three invariants: a declared capability is not an available one,
  the brief is the same text on both paths, and the pool never sends into an
  archived sandbox or picks between identical titles.
- `CHANGELOG.md` — the round's additions.

## What still needs the owner

1. **The native path on OpenHands.** It exists as a tool inside a running
   sandbox. Reaching it from outside would need a call made *with the sandbox's
   session credentials* — the adapter already holds `session_api_key` and
   `conversation_url` for a parent conversation, so a "launch from this running
   parent" path may be possible. That is a design decision (it couples delegation
   to a live parent), and it needs a real key to verify. Not attempted here.
2. **`cancel`.** Either take an organization id setting to reach
   `/api/organizations/{org_id}/conversations/{id}/stop`, or accept that cancel
   is a UI action. A setting is one line; the org id is not something the
   library can infer today.
3. **`isolation` for the pool.** A pooled child gets its own sandbox rather than
   a worktree of the parent's. If worktree parity matters, the pool would need to
   create a branch or worktree itself before starting the child, which changes
   what "start a conversation" means.
4. **The version cut.** Still `0.9.0`, nothing published. Round 7 is a feature
   round, so the next release is a minor bump whenever the owner calls it.

## Not touched

`package.json` version, the tag list (`v0.9.0` only), npm, the three empty
adapters' bodies, and `send`'s wait-rather-than-queue behaviour.
