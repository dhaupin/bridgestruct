---
permalink: /
layout: default
title: bridgestruct docs
description: One bridge shape for coding-agent cloud services - list, read, send, start and status across adapters.
nav_order: 1
---

# bridgestruct docs

bridgestruct gives every coding-agent cloud service one shape: `list`, `read`,
`send`, `start` and `status`. One core holds the contract and the registry. Each
service adapter holds the fragile API details, so one fix helps every consumer.

The [README](https://github.com/dhaupin/bridgestruct#readme) carries install and
the quickstart. This page carries the contract, the key rules and what is not
built yet.

## Install

```bash
npm install -g bridgestruct
```

Requires Node 24 or newer. ESM only. No runtime dependencies.

## Services

| Service | Adapter | State |
| --- | --- | --- |
| `openhands` | `src/adapters/openhands.ts` | Implemented and tested |
| `freebuff` | `src/adapters/freebuff.ts` | **Not implemented yet.** Slot and config shape only. |
| `vant` | `src/adapters/vant.ts` | **Not implemented yet.** Slot and config shape only. |
| `kilo-cloud` | `src/adapters/kilo-cloud.ts` | **Not implemented yet.** Slot and config shape only. |

An empty slot declares all capabilities as `false` and throws `UnsupportedError`
on every method. It has no endpoints, because no API contract has been verified
for Freebuff, Vant or Kilo Cloud. Do not guess endpoints for them.

## CLI

```bash
bridgestruct services
bridgestruct openhands list [limit]
bridgestruct openhands last <id> [count]
bridgestruct openhands send <id> <message...>
bridgestruct openhands start <repo|-> <message...>
bridgestruct openhands status <id>
bridgestruct --version
```

`send` adds a follow-up to the same conversation. `start` creates a new one, so
it is for new work only. `start -` creates a conversation without a repository.
`last` prints the most recent messages and the final answer, then the state line.

Exit codes: `0` ok, `1` error, `2` usage error.

## The bridge contract

```typescript
import { getBridge, configuredBridges } from 'bridgestruct';

const bridge = getBridge('openhands');

await bridge.list({ limit: 20 });                 // ConversationSummary[]
await bridge.read(id, { limit: 3 });              // ConversationRead
await bridge.send(id, 'follow up');               // SendResult
await bridge.start({ repository, message });      // StartedConversation
await bridge.status(id);                          // ConversationState
```

| Type | Fields |
| --- | --- |
| `ConversationSummary` | `id`, `title?`, `status?`, `repository?`, `branch?`, `updatedAt?` |
| `BridgeMessage` | `role`, `text`, `kind` (`message`, `action` or `final`) |
| `ConversationState` | `id`, `running` (`true`, `false` or `null`), `status` (raw), `sandbox?`, `title?`, `repository?`, `branch?` |
| `ConversationRead` | `id`, `state`, `messages` (oldest first), `finalAnswer?` |
| `StartedConversation` | `id`, `state?` |
| `SendResult` | `id`, `ok` |

Every bridge exposes `name`, `implemented` and `capabilities` (`list`, `read`,
`send`, `start`, `status`). Check `capabilities` before a call.

`configuredBridges()` returns every registered service that has a key. A caller
can loop over them:

```typescript
for (const bridge of configuredBridges()) {
  if (!bridge.capabilities.list) continue;
  const runs = await bridge.list();
  console.log(bridge.name, runs.length);
}
```

## The registry

A service is selected by name with `getBridge(name)`. `listBridgeNames()` returns
all names. Adding a service is one adapter file plus one registry line:

1. Write `src/adapters/<name>.ts` with one factory `(ctx: AdapterContext): Bridge`.
2. Add its import and one entry to `REGISTRY` in `src/registry.ts`.
3. Add a test file with a mocked `fetch`.

The CLI and `configuredBridges()` pick the service up with no other change.

## Keys and config

Lookup order per service:

| Order | Source | Example |
| --- | --- | --- |
| 1 | Environment variable | `BRIDGESTRUCT_OPENHANDS_KEY` |
| 2 | Config file | `~/.config/bridgestruct/keys.json` (Linux, macOS) or `%APPDATA%\bridgestruct\keys.json` (Windows) |
| 3 | OS keychain | Not implemented yet |

The environment variable name is `BRIDGESTRUCT_` + upper-case service name with
dashes as underscores + `_KEY`. So `kilo-cloud` reads
`BRIDGESTRUCT_KILO_CLOUD_KEY`.

The config file is a flat JSON object:

```json
{
  "openhands": "...",
  "freebuff": "...",
  "vant": "...",
  "kilo-cloud": "..."
}
```

If the file is readable by group or other users, bridgestruct prints a warning
with the file mode and the fix: `chmod 600 <path>`. The key is still used.
Windows has no POSIX mode check. Malformed JSON gives an error that names the
file and does not echo its content.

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
readable.

Optional setting: `BRIDGESTRUCT_OPENHANDS_BASE` changes the OpenHands base URL
(default `https://app.all-hands.dev`).

## OpenHands Cloud adapter

Verified against `https://app.all-hands.dev/openapi.json` on 2026-12-30. Auth is
`Authorization: Bearer <key>`.

| Bridge call | Request |
| --- | --- |
| `list` | `GET /api/v1/app-conversations/search?limit=N` |
| get (used by `read` and `status`) | `GET /api/v1/app-conversations?ids=<id>` - returns an array |
| events (used by `read`) | `<conversation_url>/events/search?limit=N&sort_order=TIMESTAMP_DESC` with `X-Session-API-Key` |
| `send` | `POST /api/v1/app-conversations/{conversation_id}/send-message` with `{ content: [{ type: "text", text: "..." }] }` |
| `start` | `POST /api/v1/app-conversations` with `initial_message` and optional `selected_repository` |

Rules the adapter follows:

- The plain `/{id}` path returned HTML, so get always uses the `ids` form.
- Event reads request `limit=100`, the maximum.
- `MessageEvent` text comes from `llm_message.content`. The final answer is an
  `ObservationEvent` with `tool_name: "finish"`. `ActionEvent` entries are not
  part of the message list.
- The conversation record gives `conversation_url`, `session_api_key`,
  `execution_status`, `sandbox_status`, `title`, `selected_repository` and
  `selected_branch`. The session key is used only on the events request and is
  never returned or printed.
- `execution_status` maps to `running`: running values (`running`, `working`,
  `starting`, `pending`, `queued`, `resuming`, `waiting`, `busy`) give `true`;
  finished values (`finished`, `completed`, `done`, `stopped`, `idle`, `error`,
  `failed`, `stuck`, `cancelled`, `canceled`, `terminated`) give `false`; any
  other value gives `null` and keeps `status` raw.

## Phone-only users

bridgestruct runs on a Linux, macOS or Windows dev box and reads the key from
that machine. A phone-app-only user cannot run it yet. The fix is a hosted
bridge: a small service that holds keys and exposes the same bridge shape over
HTTPS. That would be one more adapter, not a core change. It is not in this
version.

## Not in this version

- Freebuff, Vant and Kilo Cloud adapters (slots only).
- OS keychain lookup.
- Hosted bridge for phone-only users.
- Publishing to npm or PyPI (the owner does that).

## License

MIT
