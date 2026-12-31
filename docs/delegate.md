---
permalink: delegate/
layout: default
title: Delegating work
description: Three ways to run a task in a child conversation, the policy table, and the brief rule that makes a child able to answer.
nav_order: 5
---

# Delegating work

A bridge can run a task in a child conversation: a second agent that starts with
none of your history and reports back. `delegate` is the one surface for it.

```ts
import { buildBrief, delegate, getBridge } from 'bridgestruct';

const bridge = getBridge('openhands');

const handle = await delegate(bridge, {
  task: buildBrief({
    goal: 'Make `npm run site:check` pass on this branch.',
    constraints: ['Do not change the package version', 'Do not publish'],
    paths: ['docs/adapters.md', 'scripts/site-check.mjs'],
    report: 'Reply with the failing gate name and the fix you made.',
  }),
  title: 'site-check fix',
  policy: 'auto',
});

const status = await handle.status();   // which path ran, and where it stands
const result = await handle.result({ waitMs: 10 * 60_000 });
if (result.state === 'done') console.log(result.answer);
```

Every result carries `path` (`native` or `pool`), `conversationId` and `state`
(`running`, `done`, `failed`, `cancelled`). A fallback adds `fallbackReason`, so
a caller can see why the other path ran.

## The three modes

An adapter declares one of these as `subagents` on the bridge, next to
`capabilities`, `inbound` and `delivery`.

| Mode | What it means | Who launches the child |
|---|---|---|
| `native` | The service can launch a child itself: a sandbox tool, or an API call that starts a linked conversation. | The service |
| `pool` | No native launch. Bridgestruct runs the child as an ordinary conversation through the bridge calls. | Bridgestruct |
| `none` | No delegation declared. `auto` still tries the pool, which refuses with the capability it is missing. | Nobody |

`pool` needs only `send` or `start`, so it works on any adapter that can do
either. That is why it is the fallback everywhere.

## The policy table

`policy` says which path you want. The default is `auto`.

| `policy` | Adapter `native` | Adapter `pool` | Adapter `none` |
|---|---|---|---|
| `native` | Native. A refusal is thrown to you. | `CapabilityError`: no native launch. | `CapabilityError`: no native launch. |
| `pool` | Pool. | Pool. | Pool, or a `CapabilityError` naming the missing capability. |
| `auto` | Native, then pool on a refusal, a plan limit or a rate limit. | Pool. | Pool, or a `CapabilityError` naming the missing capability. |

`auto` falls back on a `CapabilityError`, an `UnsupportedError`, a
`RateLimitError`, or an HTTP `402`, `403` or `429`. It does not fall back on a
`401`: a bad key fails the same way on both paths, and a fallback would hide it
behind a second error.

**A fallback never loses the task.** The brief is the same text on both paths.
It is not rewritten, shortened or re-derived, because a task that changes shape
on the way to the child is a different task.

## The brief rule

A child conversation has none of your history. It cannot see what you were
looking at, which error you just hit, or what you already ruled out. A task that
says "fix the failing test" is unanswerable: which test, in which repo, and what
counts as done.

`buildBrief` writes the four things a child needs into one text:

```ts
buildBrief({
  goal: 'Make `npm run site:check` pass on this branch.',
  context: 'The docs nav gate fails after a new page landed.',
  constraints: ['Do not change the package version'],
  paths: ['docs/adapters.md'],
  report: 'Reply with the failing gate name and the fix you made.',
});
```

The output opens with the one fact a child most needs - it has no history - and
then names the goal, the constraints, the paths that matter, and the way back. An
empty goal is refused rather than sent: a brief with no goal is a task the child
will invent for itself.

## Reuse: the pool's title rule

The pool looks for a conversation by **exact title** first, and sends the brief
there. That is what makes a second task for the same child cheap: the child keeps
its context and its workspace.

- **Exact** means exact. The OpenHands search filters with `title__contains`,
  which is a substring match, so the adapter compares the title itself.
- **Two matches are an error** (`ambiguous_title`), not a guess. Sending a brief
  to the wrong child looks exactly like success.
- **A dead sandbox is a refusal** (`sandbox_gone`). If the found conversation's
  sandbox is gone, nothing sent there will run, so the pool stops and tells you
  to pass a different title instead of quietly starting a second child.
- **No title, no reuse.** Without a title the pool starts a new conversation.

```ts
const first = await delegate(bridge, { task: brief, title: 'site-check fix' });
// ... later, same child, keeps its context
const second = await delegate(bridge, { task: nextBrief, title: 'site-check fix' });
```

## What cannot be cancelled

`cancel()` throws `UnsupportedError` on OpenHands: no stop endpoint for an app
conversation is reachable with an account key (the only stop is org-scoped and
needs an organization id). Stop the child in the service's own UI, or let it
finish. A `cancel` that returns while the child keeps running would be worse
than one that says no.

## OpenHands: native is declared and unavailable

OpenHands declares `subagents: 'native'` because the service can launch a child:
a running sandbox has the `start_child_conversation` tool, and the child is
linked to its parent. That is not reachable with an account API key.

Verified against `https://app.all-hands.dev/openapi.json` on 2026-12-30:

- The only child-launch operation is
  `POST /api/v1/webhooks/conversations/{conversation_id}/children`.
- It authenticates with the `X-Access-Token` header - the sandbox's token - not
  the account API key.
- Its own description says it is "sent by the `start_child_conversation` tool to
  a child-launch endpoint", and the child shares the parent's sandbox.

So `launchChild` refuses with that reason, and `auto` falls through to the pool,
which runs the child as its own conversation. This is a declared-but-unavailable
capability, not a broken one: the refusal names the tool and the header, so the
next reader does not have to re-derive it.

`findByTitle` on that adapter is real, and it is what makes the pool work there.

## Plan before the sandbox

A delegation is the action that spends the most, so it is planned like a send:
`createActions({ bridge }).plan({ kind: 'delegate', service, task, title })` answers
with the path it would take (`native` or `pool`, and whether `auto` may fall back),
the child it would make, the lane permission it needs (`lane:spawn`, not
`lane:send`), the budget it would spend and every refusal before a sandbox exists.
The CLI has the same door:

```bash
bridgestruct openhands delegate "Run the site check." --title=site-check --repo=dhaupin/bridgestruct --dry-run
```

What the plan cannot know is whether the pool would reuse a child with that title,
because that is a read of the service's conversations. The plan says
`reuse: 'unknown until the pool reads its titles'` instead of guessing.

A committed delegation leaves a `delegated` receipt with the child id and the path
that ran. It is recorded and **not replayed**: the same task and title run again is
a second delegation, and the pool decides by title whether that reuses the child or
starts one. A send is replayed because sending the same words twice is never what
the caller meant; a delegation is not, because running a task again often is.

`cancel` has no plan, because there is no id to plan against until the child exists:
it is a method on the handle you already hold.

## What a delegation costs

A pooled child is a real conversation: it has its own sandbox, its own turns and
its own bill. `delegate` does not poll in the background; `status` is one read
and `result` waits only as long as you ask it to.
