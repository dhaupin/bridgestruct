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
| Vant | `src/adapters/vant.ts` | `none` | **Not implemented yet.** Slot and config shape only. |
| Kilo Cloud | `src/adapters/kilo-cloud.ts` | `none` | **Not implemented yet.** Slot and config shape only. |

The three empty adapters declare no capabilities, so the capability gate never releases their key, and every method throws `UnsupportedError`. They contain no endpoints, because no API contract has been verified for them.

Only OpenHands receives inbound messages today, and it does that by polling. No service has a webhook receiver in this version; `src/services/inbound.ts` is the seam one would plug into.

## Requirements

- Node 24 or newer.
- ESM only.
- Four runtime dependencies, all from the struct family: `@creadev.org/api`, `@creadev.org/config`, `@creadev.org/log`, `@creadev.org/network` (plus their `@creadev.org/qos` dependency).

## Quickstart on Linux

Install the CLI from npm (after the owner publishes it):

```bash
npm install -g bridgestruct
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

With no cursor and no stored one, the first poll records the newest message as the baseline and delivers nothing, so history is not replayed. `createFileCursorStore(path)` keeps the cursor across runs; the CLI uses one under the config directory.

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

## CLI

```
bridgestruct services
bridgestruct <service> list [limit]
bridgestruct <service> last <id> [count]
bridgestruct <service> send <id> <message...>
bridgestruct <service> start <repo|-> <message...>
bridgestruct <service> status <id>
bridgestruct <service> follow <id> [--interval=ms] [--from=cursor] [--max=n]
bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms]
bridgestruct --version
```

`services` lists every adapter, its implementation state, whether a key is configured, its capabilities and its inbound path. Exit codes: `0` ok, `1` error, `2` usage error.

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

Each bridge also declares `implemented`, `capabilities` (`list`, `read`, `send`, `start`, `status`) and `inbound` (`poll`, `webhook` or `none`). Callers check them before they call a method.

## Keys, config and settings

Lookup order for every service:

1. **Environment variable.** `BRIDGESTRUCT_` + upper-case service name, dashes as underscores, + `_KEY`.
   - `openhands` -> `BRIDGESTRUCT_OPENHANDS_KEY`
   - `freebuff` -> `BRIDGESTRUCT_FREEBUFF_KEY`
   - `kilo-cloud` -> `BRIDGESTRUCT_KILO_CLOUD_KEY`
2. **Config file.** A flat JSON object that maps service name to key.
   - Linux and macOS: `~/.config/bridgestruct/keys.json`
   - Windows: `%APPDATA%\bridgestruct\keys.json`
3. **OS keychain.** Not in this version.

If the config file is readable by group or other users, bridgestruct prints a warning and keeps going. Run `chmod 600` to close it.

A key is released only for a capability the bridge declared: the capability gate (`src/gate.ts`) is the single place a key leaves the process, which is also the seam a broker like pipestruct would plug into.

Keys are never committed, never printed and never put in an error message. CLI output, HTTP errors, network errors and event text all pass through redaction: known key values, `Bearer` and `Basic` headers, `X-Session-API-Key`, token query parameters, JSON secret fields, known token prefixes, JWTs, and long mixed-case random strings. A 32-character lowercase hex conversation id is not a token and stays readable.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BRIDGESTRUCT_OPENHANDS_BASE` | `https://app.all-hands.dev` | OpenHands base URL |
| `BRIDGESTRUCT_HTTP_TIMEOUT_MS` | `30000` | Per-request timeout |
| `BRIDGESTRUCT_HTTP_RETRIES` | `0` | Retries for a GET (never for a POST) |
| `BRIDGESTRUCT_HTTP_RETRY_DELAY_MS` | `500` | Base delay between retries |
| `BRIDGESTRUCT_ALLOWED_HOSTS` | *(empty: any public host)* | Comma-separated host allowlist |
| `BRIDGESTRUCT_ALLOW_PRIVATE_HOSTS` | `0` | Allow loopback and private addresses |
| `BRIDGESTRUCT_POLL_INTERVAL_MS` | `5000` | `subscribe` interval |
| `BRIDGESTRUCT_POLL_MAX_INTERVAL_MS` | `60000` | Backoff ceiling |

A mutation is never retried by default: a 5xx on `send-message` may mean the message was stored, and a retry would send it twice.

## Add a service

Adding a service takes one adapter file and one registry line:

1. Create `src/adapters/<name>.ts`. Export one factory `(ctx: AdapterContext): Bridge`. It translates payloads into the normal shapes and calls a connector; it opens no socket, reads no file and owns no timer. Use `src/adapters/openhands.ts` as the example.
2. Add the import and one entry to `REGISTRY` in `src/registry.ts`.
3. Add a test file with a mocked `fetch`. Real keys are never needed.

The CLI (`bridgestruct <name> ...`), `configuredBridges()` and the router pick the new service up with no other change. If the service has its own endpoints, put them in `src/connectors/<name>.ts` so the adapter stays pure translation.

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
