---
permalink: /
layout: default
title: bridgestruct docs
description: One bridge shape for coding-agent cloud services - list, read, send, start and status across adapters, in either direction.
nav_order: 1
---

# bridgestruct docs

bridgestruct gives every coding-agent cloud service one shape: `list`, `read`,
`send`, `start`, `status` and `subscribe`. One core holds the contract, the
registry and the capability gate. Each service adapter holds the fragile API
details, so one fix helps every consumer, and any two services wire together
through the same interface.

The [README](https://github.com/dhaupin/bridgestruct#readme) carries install and
the quickstart. This page carries the contract, the two-way rules, the key and
capability model, and what is not built yet.

## Install

```bash
npm install -g bridgestruct
```

Requires Node 24 or newer. ESM only. Runtime dependencies are the struct-family
components `@creadev.org/api`, `@creadev.org/config`, `@creadev.org/log` and
`@creadev.org/network` (and their `@creadev.org/qos` dependency).

## Services

| Service | Adapter | Inbound | State |
| --- | --- | --- | --- |
| `openhands` | `src/adapters/openhands.ts` | `poll` | Implemented and tested |
| `freebuff` | `src/adapters/freebuff.ts` | `none` | **Not implemented yet.** Slot and config shape only. |
| `vant` | `src/adapters/vant.ts` | `none` | **Not implemented yet.** Slot and config shape only. |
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

- The cursor is persisted through a `MessageStore`. The default is in memory;
  `createFileCursorStore(path)` writes a JSON file with mode `600`.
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

Two services, two behaviours: OpenHands accepts a message inside a running turn
and the agent sees it now, while Freebuff holds the message until the turn ends.
A caller that cannot tell those apart cannot know whether "sent" means "the
agent knows" or "the queue knows".

So the service declares what it can do, in `bridge.delivery`, and the caller
chooses what should happen:

| `whenBusy` | On a busy agent | On an idle agent |
| --- | --- | --- |
| `queue` (the default) | post, `delivery: 'queued'` | post, `delivery: 'delivered'` |
| `inject` | post, `delivery: 'injected'` | post, `delivery: 'delivered'` |
| `error` | do not post, `ok: false`, `delivery: 'refused'` | post, `delivery: 'delivered'` |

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

An amendment route into a service that cannot inject fails loudly. That route is
misconfigured, and a router that silently degraded it would turn a configuration
mistake into a behaviour nobody chose.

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
bridgestruct openhands send <id> <message...> [--when=queue|inject|error]
bridgestruct openhands start <repo|-> <message...>
bridgestruct openhands status <id>
bridgestruct openhands follow <id> [--interval=ms] [--from=cursor] [--max=n]
bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms] [--intent=task|amendment]
bridgestruct --version
```

`send` adds a follow-up to the same conversation. `start` creates a new one, so
it is for new work only. `last` prints the most recent messages and the final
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
``` `route` forwards between two services; `--once` runs a single
pass and exits, which is what a test or a cron job wants.

Exit codes: `0` ok, `1` error, `2` usage error.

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
change.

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
through its event and pipe model. That is a design decision for a later round,
not a drop-in, so this round ships the seam: `CapabilityGate`.

coreforge is the site and docs rig for `bridgestruct.creadev.org` and
`docs.creadev.org/bridgestruct`. Wiring it in adds a second toolchain (a landing
rig, a docs build and a prerender) to a repo whose CI is lint, typecheck, tests
and build. That does not fit inside this round without risking the green CI, so
the next round starts with `npx coreforge` against a `site.config.js` and moves
`docs/index.md` under the rig unchanged.

## Verified, and not verified

The OpenHands endpoints were checked against
`https://app.all-hands.dev/openapi.json` on 2026-12-30: the `page_id`,
`timestamp__gte`, `sort_order` and `limit` parameters, the
`{ items, next_page_id }` page shape, and the `id` and `timestamp` fields on an
event. That is a read of the published spec, not a call with a key.

Everything else is verified against a mocked `fetch`. No test needs a real key,
and no test calls the real API. A live smoke test (list one conversation, read
its events, send one follow-up) is the owner's to run with a real key.

## Not in this version

- Freebuff, Vant and Kilo Cloud adapters (slots only).
- Webhook receivers for any service.
- A queue in front of an idle agent: `send` waits for the resume, it does not
  hold the message across a restart.
- pipestruct-backed capability gate.
- OS keychain lookup.
- Hosted bridge for phone-only users.
- Publishing to npm or PyPI (the owner does that).

## License

MIT
