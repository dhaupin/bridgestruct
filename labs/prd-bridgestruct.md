# PRD — bridgestruct

Status: draft · 2026-12-30 · lane `CORE`
Companions: [README](../README.md) · [docs](../docs/index.md) · [AGENTS](../AGENTS.md) · [CHANGELOG](../CHANGELOG.md)

## 1. The shape of the thing

One bridge shape for coding-agent clouds.

A developer already has accounts on several: OpenHands Cloud today, others
tomorrow. Each has its own verbs, its own event model, its own idea of what a
"message" is, and its own way of stopping an idle agent. Every tool that wants
to touch two of them writes the same translation twice, and then a third time.

bridgestruct is that translation, once. A bridge gives `list`, `read`, `send`,
`start`, `status` and `subscribe`. A message is the same shape whichever service
produced it. A router forwards new messages from any bridge to any other, in
either direction, through that one interface.

It is a **library and a CLI**, not a service. It runs on the developer's box, it
reads the developer's key, and it stops when the process stops.

## 2. Who it is for

A developer on a Linux, macOS or Windows dev box who:

- works across more than one coding-agent cloud, or expects to;
- wants one script, one cron job or one router instead of N SDKs;
- wants to read a conversation, add a follow-up, and start new work from the
  same terminal;
- wants the key to stay on their machine.

The CLI is the first surface because it needs no framework. The library is the
second, because a router is a loop, and a loop belongs in a program.

## 3. Non-goals

- **Not a hosted service.** There is no bridgestruct account, no bridgestruct
  relay, no bridgestruct-hosted anything. The site at `bridgestruct.creadev.org`
  presents the tool; it does not run it.
- **Not a key store.** Keys are read from the environment or a local
  `keys.json`. The tool never holds a key on the user's behalf, never mints one,
  and never sends one anywhere but the service it belongs to.
- **Not an agent.** bridgestruct starts conversations on other people's agents
  and relays their words. It does not plan, prompt or decide.
- **Not a scheduler.** `route` polls while it runs. Durable scheduling is
  queuing (§10a), and queuing is not built.

## 4. What exists today

Shipped on `staging` and promoted to `main` as `0.9.0`, tested against a mocked
`fetch`:

| Piece | Where | State |
|---|---|---|
| Bridge contract: `list`, `read`, `send`, `start`, `status`, `subscribe` | `src/types.ts` | Shipped |
| Registry: one line per service | `src/registry.ts` | Shipped |
| Keys: env var, then `keys.json`, with a permission warning | `src/keys.ts` | Shipped |
| Redaction: key values, headers, query params, JSON secret fields, token shapes | `src/redact.ts` | Shipped |
| Normal message shape, cursor reads, `hasMore` | `src/adapters/openhands.ts` | Shipped |
| `subscribe`: polling, persisted cursor, backoff, clean `close()` | `src/services/subscribe.ts` | Shipped |
| Per-service timing block, with the shipped globals as the fallback | `src/settings.ts` | Shipped |
| `idle` and `resumable` on the state, from the service's own two fields | `src/adapters/openhands.ts` | Shipped |
| Resume wait: bounded, terminal-aware, clock-injected | `src/services/resume.ts` | Shipped |
| Delivery capability (`midstream`/`queued`/`none`) and the caller's busy policy | `src/types.ts`, `src/services/delivery.ts` | Shipped |
| Heartbeat on a quiet subscription, reported through `onState` | `src/services/subscribe.ts` | Shipped |
| Outbox: what `send` delivered | `src/services/outbox.ts` | Shipped |
| Router: forward between two bridges, three-part loop guard | `src/services/router.ts` | Shipped |
| Capability gate: a key is released only for a declared capability | `src/gate.ts` | Seam shipped |
| Inbound seam: webhook receiver contract, registry, no invented endpoints | `src/services/inbound.ts` | Seam shipped |
| CLI: `services`, `list`, `last`, `send`, `start`, `status`, `follow`, `route` | `src/srv/cli.ts` | Shipped |

| Service | Adapter | Inbound | State |
|---|---|---|---|
| OpenHands Cloud | `src/adapters/openhands.ts` | `poll` | **Real.** Endpoints read from `openapi.json`; calls verified against a mock, not live |
| Freebuff | `src/adapters/freebuff.ts` | `none` | **Slot.** No capability, no endpoint, throws `UnsupportedError` |
| Vant | `src/adapters/vant.ts` | `none` | **Slot.** No endpoint, throws `UnsupportedError` |
| Kilo Cloud | `src/adapters/kilo-cloud.ts` | `none` | **Slot.** Same |

A slot is a promise about *shape*, not about API: it holds the key name, the
registry entry and the refusal. It becomes an adapter the day its API contract
is verified, and not before. Guessing endpoints is how a library starts lying.

## 5. Architecture

The struct-family layer law, applied to a bridge instead of a server:

| Layer | May | May not | Why |
|---|---|---|---|
| `src/adapters/` | Translate one service's payloads into the normal shapes | Dial, read a file, schedule, import `node:fs`/`node:net`/`node:timers`/`node:child_process` | Translation is testable without a network; a dialing adapter is not a translation |
| `src/connectors/` | Shape a request and hand it to an injected transport, the only layer that dials | Open a socket itself, read a key off disk, keep one between calls | One place to audit egress, one place to inject a fake |
| `src/services/` | Hold state across events: cursors, outbox, pollers, router | Dial directly, translate | State lives here because the other two layers refuse it |
| `src/srv/` | Assemble services into a process | Hold domain logic | The CLI is wiring |
| `src/` (root) | The contract (`types.ts`), the gate and keys, the registry, the composition root | — | What a consumer imports |

`src/types.ts` is the contract. `src/registry.ts` is the library's composition
root: `getBridge(name)` and `configuredBridges()`.

### Adding a service

One adapter file and one registry line.

1. `src/adapters/<name>.ts` exports one factory `(ctx: AdapterContext): Bridge`.
   It translates; it does not dial.
2. If the service has endpoints, they live in `src/connectors/<name>.ts` over
   the injected `HttpClient`.
3. `src/registry.ts` gains one import and one `REGISTRY` entry.
4. A test file with a mocked `fetch`.

The CLI, `configuredBridges()` and the router pick the service up with no other
change. That is the whole extension story, and it is the reason the layer law is
worth its cost.

## 6. Per-endpoint config, poll, heartbeat and idle (built)

The same three numbers do not fit every service. A poll loop that suits a
service with a live event stream is noise against a service that charges per
call, and a heartbeat that suits one may keep another's agent awake.

So the numbers move to the endpoint, and the global stays the default:

| Setting | Default | Meaning |
|---|---|---|
| `BRIDGESTRUCT_POLL_INTERVAL_MS` | `5000` | Global poll interval, as shipped; the endpoint name wins |
| `BRIDGESTRUCT_POLL_MAX_INTERVAL_MS` | `60000` | Global backoff ceiling, as shipped; the endpoint name wins |
| `BRIDGESTRUCT_<SERVICE>_POLL_MS` | `5000`, inherits the global | Poll interval for one endpoint |
| `BRIDGESTRUCT_<SERVICE>_POLL_MAX_MS` | `60000`, inherits the global | Backoff ceiling for one endpoint |
| `BRIDGESTRUCT_<SERVICE>_HEARTBEAT_MS` | `300000`, `0` turns it off | How often a quiet subscription makes a cheap `status` read, not an event read |
| `BRIDGESTRUCT_<SERVICE>_IDLE_AFTER_MS` | `600000` | How long the conversation must be quiet before the first heartbeat |
| `BRIDGESTRUCT_<SERVICE>_RESUME_TIMEOUT_MS` | `180000`, `0` turns the wait off | How long `send` waits for an idle agent to come back |
| `BRIDGESTRUCT_<SERVICE>_RESUME_POLL_MS` | `5000` | Status probe while waiting |

`<SERVICE>` is the service name upper-cased with dashes as underscores, the same
rule as the key: `BRIDGESTRUCT_OPENHANDS_POLL_MS`.

Every default is the value the code already used, so an install that sets nothing
behaves exactly as it did. A value that is not a number, or falls outside the
documented range, is a config error whose message names the variable and the
range: `BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS must be between 0 and 3600000
(got 99999999999)`. Silent clamping was the alternative and it was rejected:
a typo that quietly becomes a default is a bug that survives a deploy.

**`IDLE_AFTER_MS` is a gate on the heartbeat, not a second opinion about
idleness.** The code measures `idle` from the service's own state, because a
local quiet timer would call an agent idle while it is thinking. What the quiet
timer is good for is deciding when a probe is worth spending: before
`IDLE_AFTER_MS` the poll loop is already reading events, so a heartbeat there
buys nothing. After it, the heartbeat reads the state every `HEARTBEAT_MS`, and
any message resets the clock.

**Why a heartbeat is separate from a poll.** A poll reads events and costs a
payload; a heartbeat reads one status field. While a conversation is quiet, the
heartbeat is what notices that the agent was stopped and the sandbox is still
alive, which is exactly the state that makes the next `send` look broken when it
is not.

### The idle case, stated plainly

OpenHands Cloud Canvas stops an idle agent. A resume takes one to two minutes.
The current `send` would look like a failure in that window: the POST is
accepted, nothing happens for ninety seconds, and a caller that expects a
message back assumes the bridge dropped it.

The design:

1. `status` reports both halves, so a caller can tell "stopped" from "broken":

   ```ts
   interface ConversationState {
     running: boolean | null;   // is the agent executing right now
     status: string;            // the raw service status
     sandbox?: string;          // the raw sandbox status
     idle?: boolean;            // agent stopped, sandbox alive, a send resumes it
     resumable?: boolean;       // the service will accept a send and resume
     lastActivityAt?: string;   // newest message or status change
   }
   ```

2. `send` **waits** rather than fails. If `idle` is true, it posts, then probes
   `status` every `RESUME_POLL_MS` until `running` is true, the timeout passes,
   or the state becomes terminal. It returns:

   ```ts
   interface SendResult {
     id: string;
     ok: boolean;
     message: BridgeMessage;
     resumed?: boolean;   // the agent was idle and came back
     waitedMs?: number;   // how long the resume took
   }
   ```

3. A timeout is **not an error**. The service accepted the message; it is queued
   on their side. `ok: true, resumed: false` says "accepted, not yet moving",
   which is the truth, and leaves the decision with the caller.

4. A heartbeat also refreshes `lastActivityAt`, so `idle` is a measurement, not
   a guess from the last message we happened to read.

### What shipped, and what it cost

- `send` reads the state before it posts. That is one extra GET per send, which
  is the price of knowing whether to wait; `RESUME_TIMEOUT_MS=0` skips the wait
  but keeps the read, and a caller that wants to skip both can read `status`
  itself and use `send` directly. The read is done with the `send` capability's
  key, so a bridge that declares `send` but not `status` still works.
- The wait stops early on a terminal state: a conversation that finished or
  failed is not coming back, and waiting out three minutes would only delay the
  answer.
- A probe that fails is not a failed send. The message is already accepted, so
  the wait remembers the error and keeps asking until the deadline.
- The wait is driven by an injected `Clock` (`now` and `sleep`), which is what
  makes "resumes in 15 seconds" and "times out at 180" testable without a real
  minute passing. The poller takes an injected `PollerTimers` for the same
  reason, and the tests assert that nothing is pending after `close()`.

One thing the PRD got wrong, and the code corrected: the first draft had
`idle` derived from the quiet timer. It cannot be. A running agent that thinks
for eleven minutes is not idle, and no local clock can tell the difference
between that and a stopped sandbox. The service's `execution_status` and
`sandbox_status` are the only evidence, so `idle` comes from them and the quiet
only decides when to ask.

## 7. Delivery while busy: the capability and the policy

Two services, two behaviours. OpenHands accepts a message while a turn is
running and the agent sees it now. Freebuff holds the message until the turn
ends. A caller that cannot tell those apart cannot know whether "sent" means
"the agent knows" or "the queue knows", and that ambiguity is where a bridge
starts to lie.

So there are two facts, and they live in different places.

**The service declares what it can do.** `Bridge.delivery` is `midstream`,
`queued` or `none`. OpenHands is `midstream`. Freebuff's documented behaviour is
`queued`, but no contract is verified, so its slot declares `none` until one is:
a slot that claims `queued` without a contract is a guess wearing a type.

**The caller chooses the policy.** `send(id, text, { whenBusy })`:

| `whenBusy` | On a busy agent | On an idle agent |
|---|---|---|
| `queue` (the default) | post, `delivery: 'queued'` | post, `delivery: 'delivered'` |
| `inject` | post, `delivery: 'injected'` | post, `delivery: 'delivered'` |
| `error` | do not post, `ok: false`, `delivery: 'refused'` | post, `delivery: 'delivered'` |

An idle agent is delivered to under every policy: there is no turn to inject
into and none to wait for, so the policy has nothing to decide.

`inject` on a service that cannot is refused before the request is made, with a
`CapabilityError` that names the service and the alternative:

```text
freebuff cannot inject into a running turn: it queues mid-turn messages until
the turn ends. Use whenBusy: 'queue' (the default), which waits for the turn to
end.
```

Never a silent queue. A silent queue is indistinguishable from a delivered
message to the caller that asked for injection, which is the failure this
section exists to prevent.

`refused` is a result, not an exception, when the caller chose `error`: that is
a runtime condition the caller said it wanted to handle, and the result carries
`reason`. A capability mismatch is an exception, because no retry fixes it. The
two refusals are different in kind, so they are different in shape.

### The router's rule

The router is a caller, and it decides by intent rather than by service:

- **`intent: 'task'` (the default) uses `queue`.** Anything that starts or
  continues work must not land in the middle of the turn it is about, and must
  not be lost. Queued, it arrives at the end of the turn, in order.
- **`intent: 'amendment'` uses `inject`, while the text is short.** A correction
  to work already running is only useful now; queued, it arrives after the
  mistake is finished. The bound is `maxAmendmentChars`, 280 by default: past
  that the text is a new instruction, so it is queued rather than injected into
  a turn it may not belong to.

An amendment route into a service that cannot inject fails loudly, per the rule
above. That route is misconfigured, and a router that silently degraded it would
turn a configuration mistake into a behaviour nobody chose.

### What it cost

- `delivery` is required on every `SendResult`, so each adapter must classify
  what it did. A bridge that cannot say whether the message landed, queued or
  was refused cannot honestly claim `ok`.
- The policy helpers live in `src/services/delivery.ts`, not in each adapter, so
  the words and the refusal read the same everywhere and a new adapter inherits
  the rule instead of re-deciding it.
- `send` still reads the state before it posts, so "busy" is the service's own
  answer rather than a local guess about the last message we saw.

## 8. Two-way flow

- **One message shape.** `service`, `conversationId`, `id`, `role`, `text`,
  `kind` (`message`/`action`/`final`), `timestamp`, `raw`.
- **Cursor reads.** A message-id cursor is exact; a timestamp cursor is
  strictly-after. `hasMore` says whether the service had more beyond the page.
- **Subscribe.** Poll, persist the cursor, back off on failure, leave no timer
  behind. With no cursor, record a baseline instead of replaying history.
- **Outbox.** `send` stores what it sent, so a router can tell its own message
  from a new one.
- **Router.** Forward new messages between two bridges with a three-part loop
  guard: agent roles only by default, a source message once per process, and
  text already delivered not delivered again.
- **Capability gate.** A key leaves the process in exactly one place, and only
  for a capability the bridge declared. An empty slot's key is never read.

## 9. Subagents and delegation (built)

A bridge can run a task in a child conversation. The design is three parts: a
capability, one caller surface, and a rule for what the child is told.

### The capability

`subagents: 'native' | 'pool' | 'none'` sits on the bridge next to
`capabilities`, `inbound` and `delivery`, and every adapter declares one.

- **`native`**: the service launches the child itself. OpenHands has
  `start_child_conversation` inside a running sandbox; the Cloud API starts
  conversations on a repository and branch.
- **`pool`**: bridgestruct's own delegator. It uses separate conversations as
  subagents through the ordinary bridge calls, so it works on any adapter that
  can `send` or `start`, and it is the fallback everywhere.
- **`none`**: no delegation declared. The three empty slots say `none` and say
  nothing else; no endpoint is invented for Freebuff, Vant or Kilo Cloud.

### One surface, three policies

`delegate(task, { title, isolation, policy })` returns a handle with `status`,
`result` and `cancel`, and every result records which path ran.

| `policy` | Adapter `native` | Adapter `pool` | Adapter `none` |
|---|---|---|---|
| `native` | Native; a refusal is thrown | `CapabilityError` | `CapabilityError` |
| `pool` | Pool | Pool | Pool, or `CapabilityError` naming the gap |
| `auto` | Native, else pool | Pool | Pool, or `CapabilityError` naming the gap |

`auto` falls back on a refusal, a plan limit or a rate limit - a
`CapabilityError`, an `UnsupportedError`, a `RateLimitError`, or an HTTP `402`,
`403` or `429`. It does not fall back on a `401`: a bad key fails the same way on
both paths, and a fallback would hide it behind a second error.

**A fallback never loses the task.** The brief is the same text on both paths.
It is not shortened, re-derived or re-prompted, because a task that changes shape
on the way to the child is a different task.

### The brief rule

A child has none of the caller's history, so the task text has to carry
everything. `buildBrief({ goal, context, constraints, paths, report })` writes
those into one text, opens with the fact that the child has no history, and
refuses an empty goal rather than sending a task the child will invent for
itself.

### The pool's reuse rule

Find a conversation by **exact title** first and send the brief there; start a
new conversation only when nothing matches. Exact matters: the OpenHands search
filters with `title__contains`, a substring match, so the adapter compares the
title itself. Two exact matches are an `ambiguous_title` error, not a guess,
because sending a brief to the wrong child looks exactly like success. A found
conversation whose sandbox is gone is a `sandbox_gone` refusal, not a silent
second child.

### What is implemented, and what is not

**Implemented:** the flag on every adapter and every fixture; the pool delegator
(reuse, refuse, start, final answer); `findByTitle` on OpenHands; the `auto`
policy with its three tested outcomes; `buildBrief`; `cancel`'s honest refusal.

**Not implemented, deliberately:**

1. **Native on OpenHands.** Declared, and refused with the reason. Verified
   against `https://app.all-hands.dev/openapi.json` on 2026-12-30: the only
   child-launch operation is
   `POST /api/v1/webhooks/conversations/{conversation_id}/children`, and it
   authenticates with the `X-Access-Token` of the sandbox that calls, not the
   account API key. Its own description says it is "sent by the
   `start_child_conversation` tool", and the child shares the parent's sandbox.
   So the service can launch a child and this key cannot; `auto` runs the pool.
2. **`cancel`.** There is no verified stop for an app conversation with an
   account key. The only stop in the spec is
   `/api/organizations/{org_id}/conversations/{id}/stop`, which needs an
   organization id the library does not hold. `cancel` throws
   `UnsupportedError` naming that, rather than returning while the child runs.
3. **`isolation` for the pool.** Only the native path has one (`worktree` or
   `shared`) and only a service that honours it will apply it. A pooled child is
   an ordinary conversation with its own sandbox, which is a different isolation
   model; the docs say so instead of implying parity.

### What it cost

The pool is a second lifecycle - find, check, send-or-start, read, wait - and
each step is a place to be wrong. The tests pin each one: reuse, ambiguous
title, dead sandbox, no match, final answer, finished-without-answer, wait
timeout, missing capability, empty task. The native verdict cost the most time
and bought the most: reading the spec instead of assuming the sandbox tool had a
REST twin.

## 10. Future wins, each with its trigger

Not promises. Each is worth building when its trigger fires, and not before.

### a. Lightweight queuing

**Trigger:** the router needs a delivery guarantee, or a busy service starts
dropping messages.

Today `route` is a loop over a cursor. If the process dies between the read and
the send, the message is read again next time and sent again: at-least-once by
accident, with no record of it. That is fine for a person watching a terminal
and wrong for a bridge carrying work.

The hard parts, named:

- **Order.** Two messages on one route must not arrive swapped. One worker per
  route, or a sequence number the destination can check, and not both.
- **Retries.** A retry needs a boundary: per message, per batch, or per poll.
- **Duplicates.** Without an idempotency key on the service side, a retry after
  a timeout is a duplicate. OpenHands' `send-message` has no such key today, so
  the honest guarantee is at-most-once with a visible gap, not at-least-once
  with a silent double.
- **What "delivered" means.** A service with no ack has no delivery. The best
  available proof is "the event appears in a later read", which is a
  confirmation loop, not an ack, and costs another read per message.

### b. Encrypted link-drop channel

**Trigger:** a user needs to move a conversation between two machines that share
no network, or wants a bridge with no live connection at all.

The shape: encrypt on the sender, store the ciphertext on a relay or any dumb
static host, put the key in the link fragment so the host never sees it, decrypt
on the receiver. A file on a stick is the same shape with no host at all, so an
airgapped box can play.

**Do not rebuild what exists.** The family already ships this:

| Repo | What it already does |
|---|---|
| `dhaupin/gistory` | One-time secret links `/s/<id>#k=<url-key>`: the key stays in the fragment, the relay stores a wrapped file key, ciphertext and a SHA-256 verifier, and the payload burns on reveal. Plus a sync relay. |
| `dhaupin/mycelium-sync` | A self-hosted blind relay for encrypted snapshots |
| `dhaupin/vant` | Horcrux (an encrypted brain inside an image) and stegoframe (`lib/stego.js`, a proof of concept for an LSB wire) |

Bridgestruct's job is a **drop bridge**: `put(payload) -> link` and
`fetch(link) -> payload`, with one of those wired behind it. A drop is not a
`Bridge` in the six-verb sense, because it has no conversations, so it is its
own small interface, and the router gains a `drop` destination rather than a
sixth method on every adapter.

Hard part worth writing down now: **a link with the key in the fragment must
never reach the host.** A browser does not send fragments; a CLI that puts the
link in `argv` puts it in `ps` and in shell history. The drop CLI reads the link
from stdin or a file, and never echoes it.

### c. Pipestruct-backed capability gate

**Trigger:** someone wants a key brokered, held, audited and released by a
policy, rather than read from the local environment.

The seam ships now: `CapabilityGate` is two methods, `keyFor` and `hasKey`, and
it is the only place a key leaves the process. Wiring pipestruct means routing
every bridge call through `runPipe` and its pack contract, which is a decision
about this library's core loop, not a drop-in. Its own round.

### d. Adapter conformance suite (mine)

**Trigger:** the first non-OpenHands adapter lands, or the second person reports
a bridge that "works but behaves oddly".

A slot that declares no capabilities is safe. An adapter that declares them all
and gets one wrong is not: it can drop `final`, invert `running`, or page a
cursor that never advances. A conformance suite is a fixed set of cases over a
recorded payload set, and every adapter passes the same table before it
publishes. The cases are cheap to write once the second adapter exists, and
nearly impossible to write honestly with one.

A smaller cousin ships with it: `bridgestruct doctor`, which proves key, host,
reachability, one read and one cursor advance, and prints which of the five
failed. **Trigger:** the first support question about a router that forwards
nothing.

### e. The task board as the work queue

**Trigger:** a run has to be chosen rather than named - the first time someone
wants bridgestruct to pick up work instead of relaying a conversation a person
started.

A bridge carries messages; the work those messages are about lives in
`@creadev.org/tasks`, which every repo in this family keeps as a directory - one
file per lane, a dated log, keys minted at allocation. The two meet at one verb:
`creadev-tasks next --json` returns the rows a runner can start now and the rows
still waiting, each with the blockers it waits on.

The loop, and what each step already guarantees:

```sh
creadev-tasks next --claim runner-1              # take the first claimable row
bridgestruct start --service openhands --task T052-PAY-EJ2DK
# poll status/read until final, then
creadev-tasks close T052-PAY-EJ2DK --link <conversation url>
creadev-tasks log --title "T052 shipped" --body "..."
```

- **Ready is the board's word, not the runner's.** A row is claimable when it is
  `todo`, unowned, and every blocker it names is `done`. A runner that
  reimplemented that rule would disagree with the next runner about one row, and
  the row is worked twice or never.
- **The claim is atomic.** `next --claim` takes the same lock `claim` uses, so
  two runners polling at once cannot both get it, and exits 1 when nothing is
  claimable - which is a normal answer, not an error to retry.
- **A dead run is recoverable.** A run that dies between claim and close leaves a
  row in progress with no owner; `release <KEY> --status todo` puts it back.

**The first runner is the assistant frame.** `@creadev.org/assistant` in
appstruct claims its work this way: `runner.next()` asks the board for the next
claimable row through `nextTasks`, takes the claim under the same lock `claim`
uses, does the turn, and closes the row with a link to what it changed. It
never decides readiness itself, so the board stays the one source of truth
between two runners. That library needs `nextTasks` published from
`@creadev.org/tasks` before `next()` works for a consumer; today it refuses by
name instead of dying.

What is still missing, named:

- **No cursor.** The board is polled; there is no event stream, so a runner's
  latency is its poll interval. Fine for a queue drained by hand, wrong for one
  that has to react in seconds.
- **No idempotency key on `start`.** A runner that claims, starts, and dies
  before recording the conversation will start a second one on retry, and the
  board cannot tell a retry from new work.
- **Cross-repo blockers are strings.** `vant:T009-PAY-11111` in `blocked_by` is
  accepted and never walked, so a runner that needs to know whether it is done
  has to read the other store itself.

## 11. The repo is a site too

coreforge owns the shell, the site at `bridgestruct.creadev.org`, the docs at
`docs.creadev.org/bridgestruct`, and the publish and release lanes. The identity
lives once, in `site.config.js`; `coreforge sync` derives the rest. `docs/` is
the docs source, and `ci.yml` stays the package gate (lint, typecheck, test,
build) beside the shell's own battery.

Nothing is published or deployed by an agent. The lanes exist so the owner can
turn them on.

## 12. Decisions

1. **A slot declares nothing rather than throwing at import.** An empty adapter
   reports `implemented: false`, every capability `false`, `inbound: 'none'`,
   and throws `UnsupportedError` per call. A registry that throws at load cannot
   list what it has, and a router cannot route around what it cannot see.
2. **A key is released by capability, not by service.** The gate is the seam
   pipestruct plugs into, and it is what makes an empty slot safe: no capability,
   no key.
3. **A POST is never retried.** A 5xx on `send-message` may mean the message was
   stored. A retry would send it twice, and a duplicate message to an agent is
   worse than a missing one.
4. **The transport is injected, always.** `@creadev.org/api`'s `ApiClient` dials
   through the global `fetch` with no injection point, so the connector owns its
   own request shaping and reuses `parseRetryAfter` and `withRetry` instead.
   Tests never touch the network, and that is the point.
5. **Only agent output is forwarded by default.** A forwarded message arrives as
   a user message, so the role filter alone stops the common echo.
6. **`subscribe` seeds a baseline.** A subscription that replays history is a
   subscription that re-sends history into a router on every restart.
7. **No endpoint is invented.** A service without a verified contract is a slot,
   however obvious its API looks.

## 13. Still open

1. **What `final` means across services.** OpenHands has a `finish` tool
   observation. A service with no terminal event has no final answer, and
   `finalAnswer` will be absent rather than guessed. Whether a bridge should
   synthesise one from the last agent message is undecided.
2. **Whether a drop is a bridge.** `put`/`fetch` has no conversations, so it
   does not fit the six verbs. Either the router learns a second destination
   type, or a drop is a one-message pseudo-conversation. §10b assumes the former.
3. **Ordering across routes.** A conversation bridged into two destinations can
   deliver in two different orders. Per-route order is cheap; cross-route order
   needs a clock the services do not share.
4. **Where the idle numbers come from.** `RESUME_TIMEOUT_MS` is three minutes
   because a resume takes one to two. That is a guess with margin, not a
   measurement; it should become one from the heartbeat's own history.
5. **Who owns a cursor.** The CLI keeps `cursors.json`; the library defaults to
   memory. A router embedded in a long-lived process may want the store to be
   the app's decision every time, which argues for no default at all.
