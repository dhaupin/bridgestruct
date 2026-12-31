---
permalink: /
layout: default
title: bridgestruct docs
description: The wire for agent work - one call as a Vant tr/1 traveller with a receipt, or the same call as a full enterprise with org, roles, teams, agents and leases.
nav_order: 1
---

# bridgestruct

**The short version.** bridgestruct is the wire between you and the agents that do
the work. One call goes out as a traveller - Vant's `tr/1` envelope, version-tagged,
owned by one lane, carrying a policy that can only tighten - and it comes back with
a receipt naming the lane, the roles and the repository that let it through. The same
call can be run as a full enterprise: an org, roles, teams, agents and leases in
front of it, on the same API.

Nothing here invents a vocabulary. Vant's traveller is the packet, pipestruct's
registry and permission model are the policy words, and `org`, `role`, `team` and
`agent` are the fields those two already use. bridgestruct speaks them instead of
inventing a private dialect, and it runs on its own when neither peer is installed.

## One call, and the receipt that comes back

A lane call is admitted before it runs. Four layers answer, and a refusal names every
one that was missing:

```typescript
import { describeTraveller, getBridge, lanePolicyFrom, poolAdmits, poolReceipt } from 'bridgestruct';

const lane = getBridge('vant');
const decision = poolAdmits({
  tree,                                  // Vant's orgchart, as Vant stores it
  lane: { org: 'org_1', dept: 'dept_1', team: 'team_1' },
  roleId: 'role_2',
  policy: lanePolicyFrom(tree),
  permission: 'lane:send',
  repository: 'dhaupin/bridgestruct',    // our side: where the work touches
  busy: false,                           // our side: can it take work now
});
if (!decision.ok) throw new Error(decision.reason);   // decision.missing names the layers

await lane.send(conversationId, 'run the failing test suite');
const receipt = poolReceipt({
  service: lane.name,
  conversationId,
  state: 'finished',
  answer: 'all green',
  admission: decision,
  repository: 'dhaupin/bridgestruct',
  traveller: describeTraveller(packet, lease),
});
```

The receipt carries `lane`, `roles`, `repository`, the traveller label
(`tr/1 team:qa@agent-7`) and the time. An answer without them is an answer from
nowhere: nobody can tell whether it was asked of the right team or produced in the
right tree.

## Or the same call as a full enterprise

The enterprise layer is the same four layers with more names attached, and the parts
that ship today are the ones a call already answers to:

| Layer | Ships in 1.0.0 | Where |
| --- | --- | --- |
| Org, roles, teams, agents | Yes: the five lane kinds, the role chain, deny by default | [Vant lanes]({{ '/vant-lane/' | relative_url }}) |
| Leases | Yes: one owner, one holder, a TTL, an expired lease can be taken | [Travellers]({{ '/traveller/' | relative_url }}) |
| Bounds | Yes: per-version step and byte ceilings, a carried policy may only tighten | [Travellers]({{ '/traveller/' | relative_url }}) |
| Budgets, audit, hitl | Planned: the policy engine's levers, receipts and human gates | [The policy engine](#the-policy-engine-is-pipestruct) |

A caller that only ever makes one call never meets the rest: `getBridge('openhands')`
and `send` work with no tree, no policy and no lane.

## A plan before every action

Every action that changes something is planned first and committed second, and both
paths run the same checkpoints in the same order from the same function. A dry run
cannot lie about what the real call does, because there is no second implementation to
drift.

```ts
const actions = createActions({ bridge, gate, ledger: createFileLedger(receiptFilePath()) });

const plan = actions.plan({ kind: 'send', service: 'openhands', conversationId, message });
// plan.verdict   'pass' | 'refuse'
// plan.refusal   { code, checkpoint, reason, cause? } - a code from PLAN_REFUSALS
// plan.checkpoints  every layer, in order, with its own words
// plan.estimate  { steps, bytes, messages, opensConversation, changes }
// plan.cost      { unit, estimated, limit, spent, remaining, verdict }
// plan.grant     { capability, verdict, source, envVar } - never the key

const run = await actions.run(action, { dryRun: true });   // the same thing, by another door
const done = await actions.run(action);                    // commits, and leaves a receipt
```

The checkpoints are `input`, `service`, `capability`, `grant`, `traveller`, `lease`,
`lane`, `pool`, `budget`. A refusal stops the walk and names one code from the closed
registry in `PLAN_REFUSALS`, with the code of the layer below kept in `cause`.

A plan touches nothing: no request, no file, no ledger row, no lock. It asks the gate
for a *verdict* (`planFor`) and never for a key, so a broker-backed gate can plan a
call it would refuse. `run()` plans again from the action rather than accepting a plan
as an argument, so a stale plan cannot be replayed as a token after the world moved.

What a plan cannot know is named, not guessed: whether the agent is mid-turn is the
service's answer at send time, and a provider may refuse at send time for a reason no
local check can see. `plan.would` and `plan.estimate` say what it would do; the commit
says what it did.

The actions that spend are planned: `send`, `start` and `delegate`. `cancel` has no
plan, because there is no id to plan against until the child exists - it is a method
on the handle you already hold.

A commit leaves a receipt - `outcome` (`sent`, `started`, `delegated`, `refused`, `failed`,
`cancelled`), the delivery, the traveller, the layers that admitted it, and never a
key. `createFileLedger` appends one JSON line per attempt to `receipts.jsonl` beside
`keys.json`. The same action twice is one commit: the second call finds the completed
row, sends nothing, and returns the original result. A failure is not a completed row,
so a retry is allowed - and a crash between the provider call and the append can still
send twice, which the ledger records rather than hides.

## The policy engine is pipestruct

A write falls into four classes - `read`, `serial`, `coalescible`, `squashable` - and
an unrecognised write is always serial. Four levers bound it: budget, coalesce, squash
and pace. Packs decide, and the strictest pack wins; a refusal is a registered code,
never a free string; tiers never widen without a grant; and the ledger is durable, so
a receipt survives the process that wrote it.

That is pipestruct, and bridgestruct does not build a second one. The seam is
`CapabilityGate` in `src/gate.ts`: `keyFor` is the one place a key is handed out, so a
broker-backed gate can hold the credential, run the policy and return a key or a
refusal without an adapter changing. pipestruct is published and its `runPipe` plus
pack contract is the right place to broker that key, but routing every bridge call
through its event and pipe model is a design decision, not a drop-in, so 1.0.0 ships
the seam and not the engine. The mapping (which bridge verb is which write class, which
lever bounds which call) is in `labs/prd-bridgestruct-part2.md` (section 21).

The auth story is the engine's too, and it is written down there rather than here:
[auth refresh and the levers](https://docs.creadev.org/pipestruct/reference/auth-refresh)
answers the question bridgestruct #44 asked - whether a refresh and a reacquisition can
be paced without a second limiter in the bridge. A refresh throttle is a subject budget,
one refresh at a time is an in-flight cap, and a credential that cannot be refreshed is
a refusal rather than a deferral.

## The vocabulary is Vant's

The packet is Vant's `tr/1` envelope, and this library grades it the way Vant does:
`tr/1` and `tr/0` are known and a version with no row refuses typed rather than being
guessed forward; the owner is a canonical scope line (`org:`, `dept:`, `team:`,
`agent:`); the carried policy may only tighten the row; and one packet has one owner
and at most one holder at a time. `src/services/traveller.ts` is the implementation,
[Travellers]({{ '/traveller/' | relative_url }}) is the page, and
[Vant integration]({{ '/vant-integration/' | relative_url }}) is the cross-reference
that names the two places Vant's own code goes further than this one.

A traveller is Vant's object, so the words are Vant's too: a call carries a permission
and an object, the permission is what the lane's role chain has to grant
(`permissionFor` derives it from the action, so it is never the caller's guess), and the
object travels in `slots`, which this library hands on without interpreting. The caps
come from the version's row, not from the caller: `tr/1` is 512 steps and 512 KiB with
`onExpire: 'refuse'`, frozen in `TRAVELLER_PROFILES` and pinned by a test, so a hop past
either ceiling refuses before it moves.

## What is optional

bridgestruct runs alone. `npm install bridgestruct`, a key in the environment, and a
call. The peers are optional, and each one adds a layer rather than replacing one:

- **pipestruct** - the policy engine: write classes, levers, packs, the refusal
  registry, tiers, the durable ledger.
- **vant** - the enterprise shape and the packet: org, roles, teams, agents, lanes,
  leases, and `tr/1`.
- **appstruct** - the site and app shell. Its assistant frame,
  `@creadev.org/assistant`, is a consumer that uses bridgestruct as one of its tools,
  so the assistant can reach an agent without holding a service key of its own.

With none of them installed, the six bridge verbs, the gate, the cursor, the queue,
the router and the delegator all work against whichever adapter has a key.

## The bridges door

A Vant install serves the same calls over HTTP at `/bridges`, so a caller outside the
Vant process reaches a lane without one. `GET /bridges` lists the roster and the
contract, `GET /bridges/<lane>` answers one lane, `POST /bridges/<lane>/send` and
`POST /bridges/<lane>/start` act. The spawn goes through the capability gate and
then through the sandbox floor: a door that asks the gate but not the sandbox would
spawn a child with whatever the gate happened to allow, so the door asks both, and a
refusal is the door's own words rather than a spawn that half-happens.

The door bridgestruct itself serves is `src/srv/vant.ts`, mounted at `srv/vant/`
inside a Vant process, with six routes and Vant's own authentication.
[Vant integration]({{ '/vant-integration/' | relative_url }}) has both shapes and the
two deliberate differences between them.

## Where to go next

| Page | What it answers |
| --- | --- |
| [Install](#install) | npm, the CLI, and a first call |
| [Adapters]({{ '/adapters/' | relative_url }}) | what ships, what each adapter declares, how to add a service |
| [Delegating work]({{ '/delegate/' | relative_url }}) | `delegate`, the three subagent modes, and the brief |
| [Vant lanes]({{ '/vant-lane/' | relative_url }}) | org, roles, teams, agents, and the permission check |
| [Travellers]({{ '/traveller/' | relative_url }}) | the `tr/1` packet, its bounds and its lease |
| [Vant integration]({{ '/vant-integration/' | relative_url }}) | the in-process connector, the HTTP connector, the door, the pool |
| [Publish and release]({{ '/release-lanes/' | relative_url }}) | the two lanes, and where 1.0.0 stands |
| [Connectors]({{ '/connectors/' | relative_url }}) | one connector per registry |
| [App integrations]({{ '/apps/' | relative_url }}) | the provider seam for apps inside a site |
| [A monorepo's docs]({{ '/packages/' | relative_url }}) | one docs site for many packages |
| [CLI (coreforge)]({{ '/shell-cli/' | relative_url }}) | the shell's own verbs, which build and gate this site |
| [Theme]({{ '/theme/' | relative_url }}) | the token scales and the primitives |
| [Release posts]({{ '/discussions/' | relative_url }}) | one post per release |

## Install

The CLI, from 1.0.0 onward (the `0.9.0` cut on npm installs a CLI that exits `0` and
does nothing, because its entry guard compared a symlink with a real path):

```bash
npm install -g bridgestruct
bridgestruct services
```

The library, in a project:

```bash
npm install bridgestruct
```

Then a first call, with a key in the environment:

```bash
export BRIDGESTRUCT_OPENHANDS_KEY="your key here"
```

```typescript
import { getBridge } from 'bridgestruct';

const openhands = getBridge('openhands');
const runs = await openhands.list({ limit: 10 });
const latest = await openhands.read(runs[0].id, { limit: 5 });
console.log(latest.finalAnswer);
```

If that prints an answer, the install, the key and the network path are all
working. `bridgestruct services` says which adapters have a key, which are
implemented and what each one declares.

Requires Node 24 or newer. ESM only. Runtime dependencies are the struct-family
components `@creadev.org/api`, `@creadev.org/config`, `@creadev.org/log` and
`@creadev.org/network` (and their `@creadev.org/qos` dependency).

## Services

| Service | Adapter | Inbound | State |
| --- | --- | --- | --- |
| `openhands` | `src/adapters/openhands.ts` | `poll` | Implemented and tested |
| `freebuff` | `src/adapters/freebuff.ts` | `none` | **Not implemented yet.** Slot and config shape only. |
| `vant` | `src/adapters/vant.ts` | `none` | Implemented in-process: lanes, memory, the bus, and Vant's own attenuated spawn. |
| `kilo-cloud` | `src/adapters/kilo-cloud.ts` | `none` | **Not implemented yet.** Slot and config shape only. |

An empty slot declares all capabilities as `false`, reports `inbound: 'none'`
and throws `UnsupportedError` on every method, including `subscribe`. It has no
endpoints, because no API contract has been verified for Freebuff, Vant or Kilo
Cloud. Do not guess endpoints for them.

## The bridge contract

```typescript
import { createRouter, getBridge } from 'bridgestruct';

const bridge = getBridge('openhands');

await bridge.list({ limit: 20 });                        // ConversationSummary[]
await bridge.read(id, { limit: 3 });                     // ConversationRead
await bridge.read(id, { cursor });                       // only what is newer
await bridge.send(id, 'follow up');                      // SendResult + stored message
await bridge.start({ repository, message });             // StartedConversation
await bridge.status(id);                                 // ConversationState
const subscription = await bridge.subscribe(id, onMessage, { intervalMs: 5000 });
await subscription.close();
```

| Type | Fields |
| --- | --- |
| `BridgeMessage` | `service`, `conversationId`, `id`, `role`, `text`, `kind` (`message`, `action` or `final`), `timestamp`, `raw` |
| `ConversationSummary` | `id`, `title?`, `status?`, `repository?`, `branch?`, `updatedAt?` |
| `ConversationState` | `id`, `running` (`true`, `false` or `null`), `status` (raw), `sandbox?`, `idle?`, `resumable?`, `lastActivityAt?`, `title?`, `repository?`, `branch?` |
| `ConversationRead` | `id`, `state`, `messages` (oldest first), `finalAnswer?`, `cursor?`, `hasMore?` |
| `SendResult` | `id`, `ok`, `delivery` (`delivered`, `queued`, `injected` or `refused`), `message` (the stored `BridgeMessage`), `reason?`, `resumed?`, `waitedMs?` |
| `StartedConversation` | `id`, `state?` |
| `Subscription` | `closed`, `close()` |

Every bridge exposes `name`, `implemented`, `capabilities` (`list`, `read`,
`send`, `start`, `status`), `inbound` (`poll`, `webhook` or `none`) and
`delivery` (`midstream`, `queued` or `none`). Check `capabilities` before a
call, and `delivery` before asking for an injection.

`raw` is the service's own payload. It is there for a field the normal shape does
not carry, and it is the only field that differs between services.

`configuredBridges()` returns every registered service that has a key. A caller
can loop over them:

```typescript
for (const bridge of configuredBridges()) {
  if (!bridge.capabilities.list) continue;
  const runs = await bridge.list();
  console.log(bridge.name, runs.length);
}
```

## Reading after a cursor

`read` without a cursor returns the newest page, which is what `last` in the CLI
uses. `read` with a cursor returns only messages after it:

```typescript
const page = await openhands.read(id, { limit: 20 });
const next = await openhands.read(id, { cursor: page.cursor, limit: 20 });
```

- A **message id** cursor is exact: the adapter looks the event up, filters from
  its timestamp and drops the cursor message itself, so siblings that share its
  timestamp are still returned.
- An **ISO timestamp** cursor is strictly after: it filters from that timestamp
  and drops everything at or before it, so a sibling with the same timestamp can
  be skipped. Prefer the id.
- `cursor` in the result is the last returned message id, and `hasMore` says
  whether the service had more beyond the page.

For OpenHands this is a real page walk: the events endpoint is called with
`sort_order=TIMESTAMP` and `timestamp__gte=<cursor timestamp>`, then with
`page_id=<next_page_id>` until the page budget (`maxPages`, default 3) or the
message limit is reached. The newest-page read uses `sort_order=TIMESTAMP_DESC`
and `limit=100`.

## Subscribing

`subscribe` is the inbound path for a service that has no webhook. It is a
poller in `src/services/subscribe.ts`, not in the adapter, because a poller
holds state and schedules:

- The cursor is persisted through a `MessageStore`. The default is a JSON file
  with mode `600` in the state folder, so a restart resumes where the last
  process stopped; `createMemoryCursorStore()` keeps it in memory for a test.
- With no cursor and no stored one, the first poll records the newest message as
  the baseline and delivers nothing. History is not replayed.
- A failed poll calls `onError`, multiplies the interval by the backoff factor
  (default 2) up to the ceiling (default 60 s) and keeps going. A good poll
  resets the interval.
- `close()` clears the pending timer and waits for the in-flight poll to settle.
  No timer survives it, and an aborted `signal` closes the loop the same way.

## Two-way: outbox and router

`send` stores what it sent in the outbox, so a caller can tell its own message
from a new one. The router forwards messages from one bridge to another:

```typescript
const router = createRouter({
  bridges: { openhands, freebuff },
  store,                      // cursor per route, optional
  outbox,                     // optional; the bridges' outbox works too
});

await router.forwardOnce({
  from: { service: 'openhands', conversationId: 'a' },
  to: { service: 'freebuff', conversationId: 'b' },
  roles: ['assistant', 'agent'],   // default
  kinds: ['message', 'final'],     // default
});

await router.start(route, { intervalMs: 5000 });  // poll and forward
await router.close();
```

The loop guard has three parts:

1. **Roles.** Only agent output is forwarded by default. A forwarded message
   arrives at the destination as a user message, so it cannot bounce straight
   back.
2. **Seen ids.** A source message is forwarded once per process.
3. **Sent text.** Text this router already delivered is not delivered again
   (bounded memory), which stops an A -> B -> A echo even when both routes allow
   user messages.

`start` records a baseline first, so starting a router does not dump history into
the destination. `forwardOnce` forwards what the read returns, which is what
`route --once` in the CLI uses.

The destination does not have to be implemented. A slot without `send` refuses
the route with `CapabilityError`, which is a clear answer rather than a silent
drop.

## State on disk

Three things survive the process, all in one folder:
`~/.config/bridgestruct/` on Linux and macOS,
`%APPDATA%\bridgestruct\` on Windows.

| Path | What | Written by |
| --- | --- | --- |
| `keys.json` | One key per service | You, by hand |
| `cursors.json` | The last delivered message id per subscription and per route | `subscribe`, `route` |
| `queue/` | One JSON file per message that could not be delivered yet | `route` |

The cursor store is one instance per path, and it re-reads the file before it
writes, so two bridges in one process do not overwrite each other's cursor. A
queue entry is written to a temporary name and renamed into place, so a reader
never sees half an entry; a damaged entry is reported and skipped, and the rest
of the queue still delivers. A message parked by one process is delivered by the
next one, which is the whole point: a restart does not drop it.

The guarantee is exactly once in the tested path. A crash between "the service
accepted it" and "the entry was removed" can deliver twice, because the bridge
contract has no idempotency key to hand the service.

## When a call fails

Every failure is a `BridgeError` with a `code`, and the four a caller acts on
have their own class, so a `catch` switches on the class instead of reading a
message:

| Class | `code` | What happened | What to do |
| --- | --- | --- | --- |
| `MissingKeyError` | `missing_key` | No key for the service | Set the env var or the `keys.json` entry; the message names both |
| `CapabilityError` | `capability` | The adapter never declared this call, or cannot inject | Check `capabilities` and `delivery` first |
| `UnsupportedError` | `unsupported` | The adapter slot has no verified contract | Use an implemented adapter |
| `RateLimitError` | `rate_limit` | The service answered 429 | Wait `retryAfterMs`, or let the router park it |
| `NotFoundError` | `not_found` | The conversation or message is gone | Check the id |
| `UsageError` | `usage` | The CLI arguments do not parse | Fix the call |
| `BridgeError` | `config`, `http`, `network`, `bad_url`, `host_not_allowed` | Everything else | The message says what, and carries no key |

## Inbound: who can push

| Service | Receiver today | How |
| --- | --- | --- |
| `openhands` | Yes | Polling (`Bridge.subscribe`) |
| `freebuff` | No | n/a |
| `vant` | No | n/a |
| `kilo-cloud` | No | n/a |

No service has a webhook receiver in this version. `src/services/inbound.ts`
defines the seam: an `InboundReceiver` with a `transport` (`poll` or `webhook`),
a `verify` and a `parse`, held in a registry. `createWebhookReceiver` takes the
caller's own verifier and parser, because a signature scheme is a decision about
the service, not something this library can invent. The registry refuses a
delivery for a service with no receiver and says plainly that OpenHands receives
by polling.

## Keys, the gate and redaction

Lookup order per service:

| Order | Source | Example |
| --- | --- | --- |
| 1 | Environment variable | `BRIDGESTRUCT_OPENHANDS_KEY` |
| 2 | Config file | `~/.config/bridgestruct/keys.json` (Linux, macOS) or `%APPDATA%\bridgestruct\keys.json` (Windows) |
| 3 | OS keychain | Not implemented yet |

The config file is a flat JSON object. If it is readable by group or other
users, bridgestruct prints a warning with the file mode and the fix:
`chmod 600 <path>`. The key is still used. Malformed JSON gives an error that
names the file and does not echo its content.

### The capability gate

A bridge declares its capabilities. The gate (`src/gate.ts`) releases the key
only for a call the bridge declared:

```typescript
const key = gate.keyFor('openhands', 'send', capabilities);
```

- An undeclared capability raises `CapabilityError` before the key is read.
- A missing key raises `MissingKeyError` naming the env var and file.
- An empty slot declares nothing, so its key is never read.

`CapabilityGate` is a two-method interface, and it is the seam pipestruct plugs
into: a brokered gate holds the credential, runs the policy and returns a key or
a refusal, with no adapter change. It is not wired to pipestruct in this round
(see below).

### Redaction

Keys are never printed. These pass through the redactor before they leave the
process:

- CLI stdout and stderr.
- HTTP error messages and network error messages.
- Message text read from conversations.

The redactor removes the known key value, session key values, `Bearer` and
`Basic` headers, `X-Session-API-Key`, `Authorization`, token query parameters,
JSON secret fields, common token prefixes, JWTs and long mixed-case random
strings. A 32-character lowercase hex conversation id is not a token and stays
readable. The shape pass is `@creadev.org/log`'s `redactString`, extended with
the shapes agent-service payloads carry.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_OPENHANDS_BASE` | `https://app.all-hands.dev` | OpenHands base URL |
| `BRIDGESTRUCT_HTTP_TIMEOUT_MS` | `30000` | Per-request timeout |
| `BRIDGESTRUCT_HTTP_RETRIES` | `0` | Retries for a GET; a POST is never retried |
| `BRIDGESTRUCT_HTTP_RETRY_DELAY_MS` | `500` | Base delay between retries |
| `BRIDGESTRUCT_ALLOWED_HOSTS` | *(empty: any public host)* | Comma-separated host allowlist |
| `BRIDGESTRUCT_ALLOW_PRIVATE_HOSTS` | `0` | Allow loopback and private addresses |
| `BRIDGESTRUCT_POLL_INTERVAL_MS` | `5000` | Global `subscribe` interval (the endpoint name wins) |
| `BRIDGESTRUCT_POLL_MAX_INTERVAL_MS` | `60000` | Global backoff ceiling (the endpoint name wins) |

The timing block is per service, so one endpoint's poll does not set another's.
`<SERVICE>` is the service name upper-cased with dashes as underscores:
`BRIDGESTRUCT_OPENHANDS_POLL_MS`, `BRIDGESTRUCT_KILO_CLOUD_POLL_MS`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_<SERVICE>_POLL_MS` | `5000` | Event poll interval |
| `BRIDGESTRUCT_<SERVICE>_POLL_MAX_MS` | `60000` | Backoff ceiling for a failed poll |
| `BRIDGESTRUCT_<SERVICE>_HEARTBEAT_MS` | `300000`, `0` turns it off | State probe cadence once the conversation is quiet |
| `BRIDGESTRUCT_<SERVICE>_IDLE_AFTER_MS` | `600000` | Quiet time before the first heartbeat |
| `BRIDGESTRUCT_<SERVICE>_RESUME_TIMEOUT_MS` | `180000`, `0` turns the wait off | How long `send` waits for an idle agent |
| `BRIDGESTRUCT_<SERVICE>_RESUME_POLL_MS` | `5000` | State probe cadence while waiting |

Every default is what the code did before the block existed, so an install that
sets nothing behaves as it did. A value that is not a number, or is outside the
range, is a config error that names the variable it came from.

Settings are read through `@creadev.org/config` with the injected environment
checked first, so a test never has to touch `process.env`.

The host allowlist and the private-address check come from
`@creadev.org/network`: a base URL pointed at `169.254.169.254` is refused
before a socket is opened, and `BRIDGESTRUCT_ALLOWED_HOSTS` narrows a bridge to
the hosts it is meant to reach.

A mutation is never retried by default. A 5xx on `send-message` may mean the
message was stored, and a retry would send it twice.

## Delivery while the agent is busy

**Look at the lane state before you act on it.** `status` tells you idle,
running, gone or failed, and `send` reads that state first.

Two services, two behaviours: OpenHands accepts a message inside a running turn
and the agent sees it now, while Freebuff holds the message until the turn ends.
A caller that cannot tell those apart cannot know whether "sent" means "the
agent knows" or "the queue knows".

So the service declares what it can do, in `bridge.delivery`, and the caller
chooses what should happen:

| `whenBusy` | On a busy agent | On an idle agent |
| --- | --- | --- |
| `queue` (the default) | post, `delivery: 'queued'`, with a midstream warning | post, `delivery: 'delivered'` |
| `inject` | post, `delivery: 'injected'`, with a midstream warning | post, `delivery: 'delivered'` |
| `error` | do not post, `ok: false`, `delivery: 'refused'` | post, `delivery: 'delivered'` |
| `wait` | wait for idle, then post and resume | post, `delivery: 'delivered'` |

A send into a running lane warns plainly that midstream delivery may be
recorded without starting a turn. A gone or failed lane is refused and named.

```typescript
await bridge.send(id, 'carry on');                              // queue
await bridge.send(id, 'also update the docs', { whenBusy: 'inject' });
await bridge.send(id, 'hold this', { whenBusy: 'error' });
```

| `delivery` | Meaning |
| --- | --- |
| `delivered` | Accepted, and the agent was not mid-turn |
| `queued` | Accepted, and the service will handle it when the turn ends |
| `injected` | Accepted into a turn that was already running |
| `refused` | Nothing was sent; `ok` is `false` and `reason` says why |

`inject` on a service that cannot inject is refused before the request is made,
and the refusal names the service and the alternative:

```text
freebuff cannot inject into a running turn: it queues mid-turn messages until
the turn ends. Use whenBusy: 'queue' (the default), which waits for the turn to
end.
```

Never a silent queue. A silent queue is indistinguishable from a delivered
message to the caller that asked for injection, which is the failure this
contract exists to prevent.

`refused` is a result rather than an exception when the caller chose `error`:
that is a runtime condition the caller said it wanted to handle. A capability
mismatch is an exception, because no retry fixes it.

### The router's rule

The router is a caller, and it decides by intent rather than by service:

- **`intent: 'task'` (the default) queues.** Anything that starts or continues
  work must not land in the middle of the turn it is about, and must not be
  lost.
- **`intent: 'amendment'` injects, while the text is short.** A correction to
  work already running is only useful now. The bound is `maxAmendmentChars`,
  280 by default: past that the text is a new instruction, so it is queued.

An amendment route into a service that cannot inject is queued, not refused: the
router asks only for what the bridge declared. A direct caller that asks for
`inject` from such a bridge still gets the loud `CapabilityError`, because that
call is the mistake.

### What happens when a delivery fails

A rate limit, a dropped connection and a 5xx are all reasons to try again later,
so the router parks the message instead of dropping it: the cursor has already
moved past it, and a dropped message is indistinguishable from a delivered one
unless something keeps it. The queue is a folder of one file per message under
the state folder, so a message parked by one process is retried by the next one
and a restart does not lose it. See [state on disk](#state-on-disk).

## Delegating work

A bridge can run a task in a child conversation. An adapter declares how, next
to its capabilities: `native` when the service launches the child itself,
`pool` when bridgestruct runs it as an ordinary conversation, `none` when there
is no delegation at all.

```typescript
import { buildBrief, delegate, getBridge } from 'bridgestruct';

const handle = await delegate(getBridge('openhands'), {
  task: buildBrief({
    goal: 'Make `npm run site:check` pass on this branch.',
    constraints: ['Do not change the package version'],
    paths: ['docs/adapters.md'],
  }),
  title: 'site-check fix',
  policy: 'auto',
});

const result = await handle.result({ waitMs: 10 * 60_000 });
```

`policy` is `native`, `pool` or `auto` (the default). `auto` tries native when
the adapter declares it and falls back to the pool on a refusal, a plan limit or
a rate limit - never on a `401`. The brief is the same text on both paths, so a
fallback never loses the task.

`buildBrief` exists because a child has none of your history: it writes the
goal, the constraints, the paths and the way back into one text, and refuses an
empty goal.

OpenHands declares `native` and refuses it with the verified reason (its child
launch wants the sandbox's own token, not an account key), so `auto` runs the
pool there. [Delegating work](/bridgestruct/delegate/) has the policy table and
the reuse rules.

## Idle agents, and the send that waits

A cloud sandbox stops an agent that sits idle, and a resume takes one to two
minutes. A `send` that returned the moment the POST came back would look like a
dropped message in that window, so the state names the case and the send waits
for it.

`status` reports both halves of the picture:

| Field | Meaning |
| --- | --- |
| `running` | The agent is executing right now (`true`, `false`, or `null` when the service did not say) |
| `status` | The service's raw status string |
| `sandbox` | The service's raw sandbox status |
| `idle` | The agent is stopped and the sandbox is alive, so a send resumes it |
| `resumable` | The service will accept a send now and resume the agent |
| `lastActivityAt` | The service's own newest activity timestamp, when it gives one |

`idle` is absent when the service said nothing usable, and `false` when the agent
is running or the sandbox is gone. A bridge never guesses: a state it cannot
read is not called idle.

`send` reads the state first. Against an idle agent it posts, then probes
`status` every `RESUME_POLL_MS` until the agent runs again, the state goes
terminal, or `RESUME_TIMEOUT_MS` passes:

```typescript
const result = await bridge.send(id, 'carry on');
// { ok: true, resumed: true, waitedMs: 15000, message: { ... } }
// { ok: true, resumed: false, waitedMs: 180000, message: { ... } }
// { ok: true, message: { ... } }   // the agent was already running
```

A timeout is not a failure. The service accepted the message and queued it, so
`ok` stays `true` and `resumed` says what happened; the message is in the outbox
either way. Only the POST can fail, and a refused POST is still an error.

`subscribe` watches a quiet conversation too: once nothing has arrived for
`IDLE_AFTER_MS`, it reads the state every `HEARTBEAT_MS` and hands it to
`onState`, so an agent that stops between messages is visible without a message
to prove it.

## CLI

```bash
bridgestruct services
bridgestruct openhands list [limit]
bridgestruct openhands last <id> [count]
bridgestruct openhands send <id> <message...> [--when=queue|inject|error|wait]
bridgestruct openhands start <repo|-> <message...>
bridgestruct openhands delegate <task...> [--title=x] [--repo=owner/name] [--policy=native|pool|auto]
bridgestruct openhands status <id>
bridgestruct openhands follow <id> [--interval=ms] [--from=cursor] [--max=n]
bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms] [--intent=task|amendment]
bridgestruct --version
```

`send` adds a follow-up to the same conversation. `start` creates a new one, so
it is for new work only. `delegate` runs a task in a child conversation, natively
or in the pool (see [Delegating work](/bridgestruct/delegate/)). `last` prints the most recent messages and the final
answer, then the state line. `follow` prints messages as they arrive until
Ctrl-C or `--max`, and prints the state line when a heartbeat reports one.

`status` prints the state line, which names an idle agent:

```text
880023951d16497a9b91d1dc39643d7b | status: finished (finished) | sandbox: running | idle: yes, resumable: yes
```

`send` says what happened, and whether it waited:

```text
sent to 880023951d16497a9b91d1dc39643d7b (delivered)
sent to 880023951d16497a9b91d1dc39643d7b (injected into the running turn)
sent to 880023951d16497a9b91d1dc39643d7b (queued for the end of the turn)
sent to 880023951d16497a9b91d1dc39643d7b (delivered, agent was idle, resumed after 10s)
```

`route` forwards between two services; `--once` runs a single pass and exits,
which is what a test or a cron job wants.

Every command takes `--dry-run`, which prints the plan as JSON and changes nothing -
no request, no file, no ledger row. `send` and `start` also take `--budget=<steps>`
and `--spent=<steps>`, so a caller can be told before it acts that the next hop would
pass its ceiling:

```bash
bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the tests" --dry-run
bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the tests" --dry-run --budget=5 --spent=5
# { "verdict": "refuse", "refusal": { "code": "E_BUDGET", "checkpoint": "budget", ... }, ... }
```

A flag a command does not take is a usage error, so a mistyped `--dryrun` cannot
commit the send it was meant to hold back. `--dry-run=yes` is a usage error too: the
switch takes no value.

A committed `send` or `start` appends a receipt to `receipts.jsonl` next to
`keys.json`, and sending the same words to the same conversation twice sends once
when the first send started a turn: the second call prints
`already sent as <id>: nothing was sent again`. If the text was recorded but no
turn started, or the lane went idle with no reply, the resend is a good-faith
try: it is exempt from the dedupe, rate and budget gates, up to 3 tries in
total. Each try records its case (`recorded_not_started`, `transport_miss` or
`typed_refusal`); transport or server faults follow QoS (`retry-after`, then
backoff, one try at a time), and a typed refusal is not retried. After 3 misses
or a 4th attempt the report names the lane state plainly.

Exit codes: `0` ok or planned clean, `1` failed, `2` usage error, `3` refused -
nothing was sent.

The CLI keeps subscription and route cursors in `cursors.json` next to
`keys.json`, so a restart resumes instead of replaying.

## Add a service

One adapter file plus one registry line:

1. Write `src/adapters/<name>.ts` with one factory
   `(ctx: AdapterContext): Bridge`. Translate payloads into the normal shapes.
   No socket, no file, no timer.
2. If the service has endpoints, put them in `src/connectors/<name>.ts` over the
   injected `HttpClient` from `src/connectors/http.ts`.
3. Add the import and one entry to `REGISTRY` in `src/registry.ts`.
4. Add a test file with a mocked `fetch`.

The CLI, `configuredBridges()` and the router pick the service up with no other
change. [Adapters](/bridgestruct/adapters/) carries the same steps with a skeleton and the
two flags that decide behaviour, `capabilities` and `delivery`.

## Layout

```text
src/adapters/    translate only; no dial, no fs, no timers, no child_process
src/connectors/  the only layer that dials, with the transport injected
src/services/    the only layer that holds state across events
src/srv/         assembles services into a process; no domain logic
```

`src/types.ts` is the contract. `src/gate.ts` and `src/keys.ts` are
configuration. `src/registry.ts` is the library's composition root.

## Family reuse, and what did not fit

| Component | Used for |
| --- | --- |
| `@creadev.org/log` | The shape pass in redaction; the logger a caller can hand to a bridge |
| `@creadev.org/network` | Host allowlist and private-address check before a dial |
| `@creadev.org/config` | Settings, with the injected environment taking precedence |
| `@creadev.org/api` | `parseRetryAfter`, so `Retry-After` is honoured |
| `@creadev.org/qos` | `withRetry` around a request |

`@creadev.org/api`'s `ApiClient` is not used as the HTTP client: it dials
through the global `fetch` with no injection point, and an injectable transport
is the one thing the connector layer cannot give up - it is what keeps tests off
the network. Its `parseRetryAfter` is reused instead, and `@creadev.org/qos`
runs the retry loop.

pipestruct is published (1.1.1) and its `runPipe` plus pack contract is the
right place to broker a key, but consuming it means routing every bridge call
through its event and pipe model. That is a design decision, not a drop-in, so
this tree ships the seam (`CapabilityGate`) and keeps the engine a peer. See
[The policy engine is pipestruct](#the-policy-engine-is-pipestruct).

coreforge is wired in, and this page is one of its docs pages: `site.config.js`
holds the identity once, `npm run sync` derives the docs and landing surfaces
from it, and `npx coreforge check` runs the 41 gates that keep them honest.
`docs/shell-cli.md` is coreforge's own verb reference, not bridgestruct's CLI;
that one is `bridgestruct <service> <verb>` and is described under [CLI](#cli).

## Verified, and not verified

The OpenHands endpoints were checked against
`https://app.all-hands.dev/openapi.json` on 2026-12-30: the `page_id`,
`timestamp__gte`, `sort_order` and `limit` parameters, the
`{ items, next_page_id }` page shape, and the `id` and `timestamp` fields on an
event. That is a read of the published spec, not a call with a key.

Everything else is verified against a mocked `fetch`, and the durable queue and
cursor are verified by two real processes: one parks a message and exits, the
next delivers it once (`test/durable.test.ts`). No test needs a real key, and no
test calls the real API. A live smoke test (list one conversation, read its
events, send one follow-up) is the owner's to run with a real key.

## The build to use

`1.0.1` is what npm serves today, and it is the good build: the tarball carries no `.map` files, and the root export answers `require` as well as `import`. `1.0.0` shipped 38 `dist/**/*.js.map` files and an `exports` map with no `require` condition, so `require('bridgestruct')` failed against it. A published version is immutable, so `1.0.0` could not be re-verified or re-cut; the fix is [#39](https://github.com/dhaupin/bridgestruct/pull/39) - the build emits no maps, and `exports["."]` gains a `require` condition beside `import` - and `1.0.1` is the version that carries it. The ladder that refuses both defects now runs before the upload rather than after it (coreforge 1.11.4, pinned in this tree), so a tarball with either one is refused before it can become a version.

## Not in this version

- Freebuff and Kilo Cloud adapters (slots only). Vant is implemented in-process.
- Webhook receivers for any service: `src/services/inbound.ts` is the seam.
- A queue in front of `send`: a direct `send` waits for the resume and gives up
  after `RESUME_TIMEOUT_MS`. Only the router parks a message it could not
  deliver, and only for a delivery it attempted.
- The pipestruct-backed capability gate: 1.0.0 has the seam and the refusal-first
  checks, not the engine. The plan/commit dry run that rides with the gate is built
  (see [A plan before every action](#a-plan-before-every-action)).
- Budgets, audit and hitl as bridge fields. The lane, role, lease and bound
  layers ship; those three are the enterprise round.
- OS keychain lookup.
- Hosted bridge for phone-only users.
- A PyPI package. bridgestruct ships to npm only.

## License

MIT
