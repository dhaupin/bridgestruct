# bridgestruct

> One bridge shape for coding-agent cloud services: list, read, message and start runs — and wire any two of them together, in either direction.

[Creadev](https://creadev.org) · [site](https://bridgestruct.creadev.org) · [docs](https://docs.creadev.org/bridgestruct) · [npm](https://www.npmjs.com/package/bridgestruct) · [source](https://github.com/dhaupin/bridgestruct)

[![npm](https://img.shields.io/npm/v/bridgestruct)](https://www.npmjs.com/package/bridgestruct)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

bridgestruct is a small TypeScript library and CLI. Each adapter turns one cloud coding-agent API into the same bridge shape: `list`, `read`, `send`, `start`, `status` and `subscribe`. Fragile per-service API details live in one adapter file, so one fix helps every consumer, and two services wire together through one interface.

## Status

| Service | Adapter | Inbound | Status |
| --- | --- | --- | --- |
| OpenHands Cloud | `src/adapters/openhands.ts` | `poll` | Implemented and tested |
| Freebuff | `src/adapters/freebuff.ts` | `none` | **Not implemented yet.** Slot and config shape only. |
| Vant | `src/adapters/vant.ts` | `none` | Implemented in-process for reads; writes (`send`, `start`) use Vant's `/bridges` HTTP door when `BRIDGESTRUCT_VANT_BASE` is set. |
| Kilo Cloud | `src/adapters/kilo-cloud.ts` | `none` | **Not implemented yet.** Slot and config shape only. |

The two empty adapters declare no capabilities, so the capability gate never releases their key, and every method throws `UnsupportedError`. They contain no endpoints, because no API contract has been verified for them.

Vant is different in kind: it is an agent OS with an orgchart, so a lane is a conversation. Reads (`list`, `read`, `status`) stay in the Vant process, authorised by its sandbox. Writes (`send`, `start`) go through Vant's `/bridges` HTTP door when `BRIDGESTRUCT_VANT_BASE` is set, so bridgestruct does not need an in-process sandbox write grant. With no base URL, writes keep the in-process path and refuse honestly when Vant withholds `canWrite`. See [Vant integration](https://docs.creadev.org/bridgestruct/vant-integration/).

Only OpenHands receives inbound messages today, and it does that by polling. No service has a webhook receiver in this version; `src/services/inbound.ts` is the seam one would plug into.

## Requirements

- Node 24 or newer.
- ESM only.
- Four runtime dependencies, all from the struct family: `@creadev.org/api`, `@creadev.org/config`, `@creadev.org/log`, `@creadev.org/network` (plus their `@creadev.org/qos` dependency).

## Quickstart on Linux

Install the CLI from npm:

```bash
npm install -g bridgestruct
bridgestruct services
```

Install the library in a project:

```bash
npm install bridgestruct
```

Or run from a source checkout:

```bash
git clone https://github.com/dhaupin/bridgestruct.git
cd bridgestruct
npm install
npm run build
npm link
```

Get an OpenHands Cloud API key, then export it for the current shell:

```bash
export BRIDGESTRUCT_OPENHANDS_KEY="your key here"
```

Run the commands:

```bash
bridgestruct services
bridgestruct openhands list
bridgestruct openhands last <conversation-id>
bridgestruct openhands send <conversation-id> "continue with the failing test"
bridgestruct openhands start owner/repo "fix the failing test"
bridgestruct openhands status <conversation-id>
bridgestruct openhands follow <conversation-id> --interval=5000
```

`send` reuses the same conversation. `start` creates a new one, so use it only when you want new work. `follow` prints messages as they arrive.

## See it run in 30 seconds

No key, no network, no build step. The demo is two bridges over scripted
transports with a router between them, so the busy rule is visible as output:

```bash
git clone https://github.com/dhaupin/bridgestruct.git
cd bridgestruct
npm install
node examples/two-bridges/demo.ts
```

```
planner -> runner (task, runner mid-turn): "run the failing test suite" -> queued for the end of the turn
planner -> runner (amendment, runner mid-turn): "use --filter=api instead" -> injected into the running turn
runner finished its turn
planner -> runner (task, runner idle): "and post the summary here" -> delivered
planner -> kilo-cloud refused before any call: kilo-cloud does not declare the "send" capability, so the route cannot use it
runner received 3: queued "run the failing test suite", injected "use --filter=api instead", delivered "and post the summary here"
```

A task never lands in the middle of a turn it is about, a short amendment goes
into the turn that is already running, and a slot with no contract refuses
before anything is sent. `test/examples.test.ts` runs the same demo and holds
those four outcomes.

## Two-way usage

### Read after a cursor

`read` can return only what arrived after a message id or an ISO timestamp, so a caller never re-reads a page it already has:

```typescript
const first = await openhands.read(id, { limit: 20 });
// first.messages: oldest first, each with service, conversationId, id, role,
// text, kind, timestamp and the service's own payload in `raw`
// first.cursor: the id to resume after

const next = await openhands.read(id, { cursor: first.cursor });
```

A message-id cursor is exact. A timestamp cursor is strictly-after, so it can skip a sibling that carries the same timestamp. `hasMore` says whether the service has more beyond the page.

### Subscribe

`subscribe` polls, remembers its cursor in an injectable store, backs off on failure and clears its timer on `close()`:

```typescript
const subscription = await openhands.subscribe(id, (message) => {
  console.log(message.role, message.text);
}, { intervalMs: 5000, onError: (error) => console.warn(error.message) });

// later
await subscription.close();
```

With no cursor and no stored one, the first poll records the newest message as the baseline and delivers nothing, so history is not replayed. The cursor is kept on disk (`~/.config/bridgestruct/cursors.json` on Linux and macOS), so a restart resumes where the last process stopped instead of re-delivering its last page. `createFileCursorStore(path)` puts it somewhere else; `createMemoryCursorStore()` keeps it in memory for a test.

### Delivery while the agent is busy

Services differ in whether a message can land mid-turn. OpenHands accepts one and the agent sees it now; Freebuff holds it until the turn ends. So each bridge declares `delivery` (`midstream`, `queued`, or `none` for a slot with no verified contract), and the caller picks the policy:

```typescript
await openhands.send(id, 'carry on');                              // queue: the default
await openhands.send(id, 'also update the docs', { whenBusy: 'inject' });
await openhands.send(id, 'hold this', { whenBusy: 'error' });      // refuse rather than wait
```

The result says what happened, so a caller never has to read logs:

| `delivery` | Meaning |
| --- | --- |
| `delivered` | Accepted, and the agent was not mid-turn |
| `queued` | Accepted, and the service will handle it when the turn ends |
| `injected` | Accepted into a turn that was already running |
| `refused` | Nothing was sent; `ok` is `false` and `reason` says why |

`inject` on a service that cannot inject is refused before the request, and the message names the service and the alternative. It is never a silent queue, because a silent queue looks exactly like a delivered message to a caller that asked for injection. `whenBusy: 'error'` returns `ok: false` with a `reason` instead of throwing, since that is a runtime condition the caller said it wanted to handle.

A router decides by intent: `intent: 'task'` (the default) queues, and `intent: 'amendment'` injects while the text is at most `maxAmendmentChars` (280), queueing anything longer because a long text is a new instruction. A bridge that declares it cannot inject is never asked to: the router queues instead of asking for a refusal on every pass.

When a delivery fails for a reason that may pass - a rate limit, a dropped connection, a 5xx - the router parks the message instead of dropping it. The queue is a folder of one file per message (`~/.config/bridgestruct/queue/`), written to a temporary name and renamed, so the next pass - in this process or the next one - retries it in order. A message parked by one process is delivered by another after a restart; `bridgestruct route --once` exits `1` while anything is still waiting, so a script can tell "sent" from "parked".

### Idle agents, and the send that waits

A cloud sandbox stops an idle agent, and a resume takes one to two minutes. A `send` that returned at once would look like a dropped message in that window, so `status` names the state and `send` waits:

```typescript
const state = await openhands.status(id);
// { running: false, status: 'finished', sandbox: 'running',
//   idle: true, resumable: true, lastActivityAt: '2026-12-30T20:04:11Z' }

const result = await openhands.send(id, 'carry on');
// { ok: true, delivery: 'delivered', resumed: true, waitedMs: 15000, message: { ... } }
```

- `idle` is `true` when the agent is stopped and the sandbox is still alive: a send will wake it. It is `false` when the agent is running or the sandbox is gone, and absent when the service did not say.
- `resumable` is `true` when the service will accept a send now and resume.
- `send` reads the state first. Against an idle agent it posts, then probes `status` every `RESUME_POLL_MS` until the agent is running, the state goes terminal, or `RESUME_TIMEOUT_MS` passes.
- A timeout is **not** a failure: the service accepted the message, so the result is `ok: true, resumed: false`, and the message is in the outbox either way. Only the POST can fail, and a refused POST is still an error.

`subscribe` also watches a quiet conversation: once nothing has arrived for `IDLE_AFTER_MS`, it reads the state every `HEARTBEAT_MS` and hands it to `onState`, so an agent that stops between messages is visible without a message to prove it.

### Route between two services

An outbox records what `send` delivered. A router forwards new messages from one bridge to another, in either direction, with a loop guard:

```typescript
import { createRouter, configuredBridges } from 'bridgestruct';

const bridges = Object.fromEntries(configuredBridges().map((bridge) => [bridge.name, bridge]));
const router = createRouter({ bridges });

const sent = await router.forwardOnce({
  from: { service: 'openhands', conversationId: 'a' },
  to: { service: 'freebuff', conversationId: 'b' },
});

await router.start(route, { intervalMs: 5000 }); // poll and forward
```

The loop guard has three parts: only agent output is forwarded by default, a source message is forwarded once per process, and text already delivered is not delivered again. The destination does not have to be implemented yet — a slot without the `send` capability refuses the route with `CapabilityError` instead of pretending.

From the CLI:

```bash
bridgestruct route openhands <from-id> openhands <to-id> --once
bridgestruct route openhands <from-id> openhands <to-id> --interval=5000
```

### Delegate to a child conversation

A bridge runs a task in a child conversation: a second agent that starts with none of your history and reports back.

```typescript
import { buildBrief, delegate, getBridge } from 'bridgestruct';

const handle = await delegate(getBridge('openhands'), {
  task: buildBrief({
    goal: 'Make `npm run site:check` pass on this branch.',
    constraints: ['Do not change the package version'],
    paths: ['docs/adapters.md'],
  }),
  title: 'site-check fix',   // the pool reuses a conversation with this exact title
  policy: 'auto',
});

const result = await handle.result({ waitMs: 10 * 60_000 });
console.log(result.path, result.state, result.answer); // pool done ...
```

An adapter declares how it can delegate, next to `capabilities`:

| `subagents` | Who launches the child |
|---|---|
| `native` | The service does, through its own tool or API |
| `pool` | Bridgestruct does, as an ordinary conversation (`send` or `start`) |
| `none` | Nobody; `auto` still tries the pool and it refuses with the missing capability |

`policy` is `native`, `pool` or `auto` (the default). `auto` tries native when the adapter declares it, and falls back to the pool on a refusal, a plan limit or a rate limit - never on a 401, which would hide a bad key behind a second error. The brief is the same text on both paths, so a fallback never loses the task.

`buildBrief` exists because a child cannot see your history: it writes the goal, the constraints, the paths and the way back into one text, and refuses an empty goal.

OpenHands declares `native` and refuses it with the verified reason: its only child-launch operation authenticates with the sandbox's `X-Access-Token`, which an account key cannot produce, so `auto` runs the pool there. `cancel()` says plainly that there is no verified stop. [Delegating work](https://docs.creadev.org/bridgestruct/delegate/) has the policy table and the reuse rules.

## CLI

```
bridgestruct services
bridgestruct <service> list [limit]
bridgestruct <service> last <id> [count]
bridgestruct <service> send <id> <message...> [--when=queue|inject|error]
bridgestruct <service> start <repo|-> <message...>
bridgestruct <service> status <id>
bridgestruct <service> follow <id> [--interval=ms] [--from=cursor] [--max=n]
bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms] [--intent=task|amendment]
bridgestruct --version
```

`services` lists every adapter, its implementation state, whether a key is configured, its capabilities, its inbound path and its delivery mode. Exit codes: `0` ok, `1` error (including a delivery refused or still waiting), `2` usage error. `send` prints what happened to the message - delivered, queued for the end of the turn, injected, or refused with the reason - so a script never parses a log.

## Library

```typescript
import { configuredBridges, getBridge } from 'bridgestruct';

const openhands = getBridge('openhands');
const runs = await openhands.list({ limit: 10 });
const latest = await openhands.read(runs[0].id, { limit: 5 });
console.log(latest.finalAnswer);

for (const bridge of configuredBridges()) {
  if (!bridge.capabilities.list) continue; // not implemented yet
  for (const run of await bridge.list()) {
    console.log(bridge.name, run.id, run.status);
  }
}
```

| Method | Returns | Notes |
| --- | --- | --- |
| `list({ limit? })` | `ConversationSummary[]` | `id`, `title`, `status`, `repository`, `branch`, `updatedAt` |
| `read(id, { limit?, eventLimit?, cursor?, maxPages? })` | `ConversationRead` | Messages in time order, plus `finalAnswer`, `state`, `cursor` and `hasMore` |
| `send(id, message)` | `SendResult` | Sends a follow-up and returns the stored message |
| `start({ repository?, message })` | `StartedConversation` | Starts a new conversation. Omit `repository` or pass `-` for none. |
| `status(id)` | `ConversationState` | `running` is `true`, `false`, or `null` when the raw status is not known |
| `subscribe(id, onMessage, options?)` | `Subscription` | Polls with a cursor, an interval and backoff |

Every message carries the same fields, whichever service produced it:

| Field | Meaning |
| --- | --- |
| `service` | Which adapter produced it, for example `openhands` |
| `conversationId` | The conversation it belongs to |
| `id` | The service's message id (a stable local id when the service gave none) |
| `role` | `user`, `assistant`, `agent`, or whatever the service calls it |
| `text` | The message text, already redacted |
| `kind` | `message`, `action` or `final` |
| `timestamp` | ISO 8601, or `''` when the service gave none |
| `raw` | The service's own payload, untouched |

Each bridge also declares `implemented`, `capabilities` (`list`, `read`, `send`, `start`, `status`), `inbound` (`poll`, `webhook` or `none`) and `delivery` (`midstream`, `queued` or `none`). Callers check them before they call a method.

### When a call fails

Every failure is a `BridgeError` with a `code`, and the four that a caller acts
on have their own class, so a `catch` can switch on the class instead of reading
a message:

| Class | `code` | What happened | What to do |
| --- | --- | --- | --- |
| `MissingKeyError` | `missing_key` | No key for the service | Set the env var or add the entry to `keys.json`; the message names both |
| `CapabilityError` | `capability` | The adapter never declared this call, or cannot inject | Check `capabilities` and `delivery` before the call |
| `UnsupportedError` | `unsupported` | The adapter slot has no verified contract | Use an implemented adapter |
| `RateLimitError` | `rate_limit` | The service answered 429 | Wait `retryAfterMs`, or let the router park the message |
| `NotFoundError` | `not_found` | The conversation or message is gone | Check the id |
| `UsageError` | `usage` | The CLI arguments do not parse | Fix the call |
| `BridgeError` | `config`, `http`, `network`, `bad_url`, `host_not_allowed` | Everything else | The message says what, and carries no key |

## Keys, config and settings

Lookup order for every service:

1. **Environment variable.** `BRIDGESTRUCT_` + upper-case service name, dashes as underscores, + `_KEY`.
   - `openhands` -> `BRIDGESTRUCT_OPENHANDS_KEY`
   - `freebuff` -> `BRIDGESTRUCT_FREEBUFF_KEY`
   - `vant` -> `BRIDGESTRUCT_VANT_KEY` (used over HTTP, including the `/bridges` door)
   - `kilo-cloud` -> `BRIDGESTRUCT_KILO_CLOUD_KEY`
2. **Config file.** A flat JSON object that maps service name to key.
   - Linux and macOS: `~/.config/bridgestruct/keys.json`
   - Windows: `%APPDATA%\bridgestruct\keys.json`
3. **OS keychain.** Not in this version.

If the config file is readable by group or other users, bridgestruct prints a warning and keeps going. Run `chmod 600` to close it.

A key is released only for a capability the bridge declared: the capability gate (`src/gate.ts`) is the single place a key leaves the process, which is also the seam a broker like pipestruct would plug into.

### Vant configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_VANT_LANE` | *(required)* | Orgchart lane path, for example `Acme Corp/Engineering/Frontend`. A bridge with no lane refuses. |
| `BRIDGESTRUCT_VANT_BASE` | *(unset)* | Vant's HTTP base URL, for example `http://127.0.0.1:3456`. When set, `send` and `start` post to `/bridges/<lane>/send` and `/bridges/<lane>/start`. |
| `BRIDGESTRUCT_VANT_CHANNEL` | `lane` | Channel prefix for an agent's inbox. |
| `BRIDGESTRUCT_VANT_KEY` | *(unset)* | Vant key sent as `x-api-key` to the `/bridges` door. Released only for `send` or `start` through the capability gate. |
| `BRIDGESTRUCT_VANT_ENV_FILE` | `.env` in the working directory | Path to the Vant install's `.env` file. The in-process connector reads `VANT_STORAGE_KEY` from this file when the environment does not already set one. |

Reads (`list`, `read`, `status`) stay in-process. Writes use the door only when `BRIDGESTRUCT_VANT_BASE` is set; with no base URL the adapter keeps the in-process path and its `E_SANDBOX` `canWrite` refusal, with no silent fallback. The door charges its own escrow on writes, and a `429 ESCROW_DENIED` refusal keeps that code. Keys are redacted from door errors.

In-process Vant requires Vant's modules directly, so Vant's own launcher is not there to load the install's `.env`. When the connector loads, it reads `VANT_STORAGE_KEY` from the Vant install's `.env` in the working directory (or from `BRIDGESTRUCT_VANT_ENV_FILE`) if the environment does not already set one. An exported `VANT_STORAGE_KEY` wins over the file. The key is never printed or logged, and it is redacted from error messages.

Vant's sandbox denies by default. With no sandbox configured, reads refuse before the call. Configure the sandbox's capability scopes for the install (`canRead`, `canWrite`, `canSpawn`), or set `VANT_GATE_STRICT=0` for local use. When `VANT_STORAGE_KEY` is missing, the refusal says to load the Vant install's `.env` or export `VANT_STORAGE_KEY`. When the sandbox refuses, it says to configure the sandbox's capability scopes or set `VANT_GATE_STRICT=0`.

Keys are never committed, never printed and never put in an error message. CLI output, HTTP errors, network errors and event text all pass through redaction: known key values, `Bearer` and `Basic` headers, `X-Session-API-Key`, token query parameters, JSON secret fields, known token prefixes, JWTs, and long mixed-case random strings. A 32-character lowercase hex conversation id is not a token and stays readable.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_OPENHANDS_BASE` | `https://app.all-hands.dev` | OpenHands base URL |
| `BRIDGESTRUCT_HTTP_TIMEOUT_MS` | `30000` | Per-request timeout |
| `BRIDGESTRUCT_HTTP_RETRIES` | `0` | Retries for a GET (never for a POST) |
| `BRIDGESTRUCT_HTTP_RETRY_DELAY_MS` | `500` | Base delay between retries |
| `BRIDGESTRUCT_ALLOWED_HOSTS` | *(empty: any public host)* | Comma-separated host allowlist |
| `BRIDGESTRUCT_ALLOW_PRIVATE_HOSTS` | `0` | Allow loopback and private addresses |
| `BRIDGESTRUCT_POLL_INTERVAL_MS` | `5000` | Global `subscribe` interval (the endpoint name wins) |
| `BRIDGESTRUCT_POLL_MAX_INTERVAL_MS` | `60000` | Global backoff ceiling (the endpoint name wins) |

The timing block is per service, so one endpoint's poll does not set another's. `<SERVICE>` is the service name upper-cased with dashes as underscores: `BRIDGESTRUCT_OPENHANDS_POLL_MS`, `BRIDGESTRUCT_KILO_CLOUD_POLL_MS`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_<SERVICE>_POLL_MS` | `5000` | Event poll interval |
| `BRIDGESTRUCT_<SERVICE>_POLL_MAX_MS` | `60000` | Backoff ceiling for a failed poll |
| `BRIDGESTRUCT_<SERVICE>_HEARTBEAT_MS` | `300000`, `0` turns it off | State probe cadence once the conversation is quiet |
| `BRIDGESTRUCT_<SERVICE>_IDLE_AFTER_MS` | `600000` | Quiet time before the first heartbeat |
| `BRIDGESTRUCT_<SERVICE>_RESUME_TIMEOUT_MS` | `180000`, `0` turns the wait off | How long `send` waits for an idle agent |
| `BRIDGESTRUCT_<SERVICE>_RESUME_POLL_MS` | `5000` | State probe cadence while waiting |

Every default is what the code did before the block existed, so an install that sets nothing behaves as it did. A value that is not a number, or is outside the range, is a config error that names the variable:

```text
BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS must be between 0 and 3600000 (got 99999999999)
```

A mutation is never retried by default: a 5xx on `send-message` may mean the message was stored, and a retry would send it twice.

## Add a service

Adding a service takes one adapter file and one registry line:

1. Create `src/adapters/<name>.ts`. Export one factory `(ctx: AdapterContext): Bridge`. It translates payloads into the normal shapes and calls a connector; it opens no socket, reads no file and owns no timer. Use `src/adapters/openhands.ts` as the example.
2. Add the import and one entry to `REGISTRY` in `src/registry.ts`.
3. Add a test file with a mocked `fetch`. Real keys are never needed.

The CLI (`bridgestruct <name> ...`), `configuredBridges()` and the router pick the new service up with no other change. If the service has its own endpoints, put them in `src/connectors/<name>.ts` so the adapter stays pure translation.

The same steps, with a skeleton and the two flags that decide behaviour, are on the docs page: [Adapters](https://docs.creadev.org/bridgestruct/adapters/).

## The site, the docs and the release lanes

coreforge owns the shell: the landing at
[bridgestruct.creadev.org](https://bridgestruct.creadev.org), the docs at
[docs.creadev.org/bridgestruct](https://docs.creadev.org/bridgestruct), and the
publish and release lanes. The identity lives once, in `site.config.js`; the
landing, the docs config, the theme projection and the webmanifest are all
derived from it.

```bash
npm run sync        # regenerate the derived surfaces (edit site.config.js, then this)
npm run sync:check  # refuse drift, as CI does
npm run build:site  # prerender the landing, then audit the shipped bytes
npm run site:check  # the tree gates
npm run doctor      # the full battery: config, surfaces, lanes, every gate
```

`docs/` is the docs source and `docs/index.md` is this project's page. The
package gate (`npm run check`) and `ci.yml` are unchanged and stay this repo's
own; the shell's `test.yml` adds the site battery beside them.

Nothing in this repo publishes or deploys on its own: `publish.yml` runs only on
`workflow_dispatch`, and the deploy lanes are gated to `main`.

## Layout

The layers follow the struct-family law, enforced by review rather than a script in this repo:

```
adapters/    translate only; no dial, no fs, no timers, no child_process
connectors/  the only layer that dials, with the transport injected
services/    the only layer that holds state across events (cursors, outbox, pollers, router)
srv/         assembles services into a process; contains no domain logic
```

`src/types.ts` is the contract, `src/gate.ts` and `src/keys.ts` are configuration, and `src/registry.ts` is the composition root for the library.

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run check` runs lint, typecheck and tests. Tests use `node:test` and a mocked `fetch`; they never need a real key and never call the real API. CI in `.github/workflows/ci.yml` runs the same checks on Node 24.

## Branch flow

`staging` is the integration branch. A change is cut from `staging`, opened as a pull request into `staging`, and merged there with a merge commit when CI is green. `main` only receives promotions from `staging`.

Two repository settings make that flow self-enforcing, and neither is on yet: require the `ci` check and a pull request before anything lands on `staging`, and block direct pushes to `main` so a promotion is the only way in.

## License

MIT
