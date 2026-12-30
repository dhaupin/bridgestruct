# bridgestruct

> One bridge shape for coding-agent cloud services: list, read, message and start runs, without a new script for each service.

[Creadev](https://creadev.org) · [site](https://bridgestruct.creadev.org) · [docs](https://docs.creadev.org/bridgestruct) · [npm](https://www.npmjs.com/package/bridgestruct) · [source](https://github.com/dhaupin/bridgestruct)

[![npm](https://img.shields.io/npm/v/bridgestruct)](https://www.npmjs.com/package/bridgestruct)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

bridgestruct is a small TypeScript library and CLI. Each adapter turns one cloud coding-agent API into the same bridge shape: `list`, `read`, `send`, `start` and `status`. Fragile per-service API details live in one adapter file, so one fix helps every consumer.

## Status

| Service | Adapter file | Status |
| --- | --- | --- |
| OpenHands Cloud | `src/adapters/openhands.ts` | Implemented and tested |
| Freebuff | `src/adapters/freebuff.ts` | **Not implemented yet.** Adapter slot and config shape only. |
| Vant | `src/adapters/vant.ts` | **Not implemented yet.** Adapter slot and config shape only. |
| Kilo Cloud | `src/adapters/kilo-cloud.ts` | **Not implemented yet.** Adapter slot and config shape only. |

The three empty adapters declare no capabilities and throw `UnsupportedError`. They contain no endpoints, because no API contract has been verified for them.

## Requirements

- Node 24 or newer.
- ESM only.
- No runtime dependencies.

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
bridgestruct openhands start - "answer a question without a repository"
bridgestruct openhands status <conversation-id>
```

`send` reuses the same conversation. `start` creates a new one, so use it only when you want new work.

For a key that survives a new shell, use the config file instead of the environment variable:

```bash
mkdir -p ~/.config/bridgestruct
cat > ~/.config/bridgestruct/keys.json <<'EOF'
{
  "openhands": "your key here"
}
EOF
chmod 600 ~/.config/bridgestruct/keys.json
```

The same steps work on macOS (`~/.config/bridgestruct/keys.json`) and Windows (`%APPDATA%\bridgestruct\keys.json`). On Windows, use `setx BRIDGESTRUCT_OPENHANDS_KEY "..."` for the environment variable.

## Keys and config

Lookup order for every service:

1. **Environment variable.** The service name in upper case, prefixed with `BRIDGESTRUCT_` and suffixed with `_KEY`. Dashes become underscores.
   - `openhands` -> `BRIDGESTRUCT_OPENHANDS_KEY`
   - `freebuff` -> `BRIDGESTRUCT_FREEBUFF_KEY`
   - `vant` -> `BRIDGESTRUCT_VANT_KEY`
   - `kilo-cloud` -> `BRIDGESTRUCT_KILO_CLOUD_KEY`
2. **Config file.** A flat JSON object that maps service name to key.
   - Linux and macOS: `~/.config/bridgestruct/keys.json`
   - Windows: `%APPDATA%\bridgestruct\keys.json`
3. **OS keychain.** Not in this version. It comes later.

If the config file is readable by group or other users, bridgestruct prints a warning and keeps going. Run `chmod 600` to close it. Windows has no POSIX mode check.

Keys are never committed, never printed and never put in an error message:

- `.gitignore` ignores `keys.json` and `.env`.
- CLI output, HTTP errors, network errors and event text pass through redaction.
- Redaction removes known key values, `Bearer` and `Basic` headers, `X-Session-API-Key`, token query parameters, JSON secret fields, known token prefixes (`sk-`, `ghp_`, `github_pat_`, `xoxb-`, `AKIA`, `AIza`, `glpat-`, `npm_`), JWTs, and long mixed-case random strings.
- A 32-character lowercase hex conversation id is not a token and stays readable.

Optional settings:

- `BRIDGESTRUCT_OPENHANDS_BASE` overrides the OpenHands base URL. The default is `https://app.all-hands.dev`.

## CLI

```
bridgestruct services
bridgestruct <service> list [limit]
bridgestruct <service> last <id> [count]
bridgestruct <service> send <id> <message...>
bridgestruct <service> start <repo|-> <message...>
bridgestruct <service> status <id>
bridgestruct --version
```

`services` lists every adapter, its implementation state and whether a key is configured. Exit codes: `0` ok, `1` error, `2` usage error.

## Library

```typescript
import { configuredBridges, getBridge } from 'bridgestruct';

// One service by name.
const openhands = getBridge('openhands');
const runs = await openhands.list({ limit: 10 });
const latest = await openhands.read(runs[0].id, { limit: 5 });
console.log(latest.finalAnswer);

// Loop over every service that has a key.
for (const bridge of configuredBridges()) {
  if (!bridge.capabilities.list) continue; // not implemented yet
  for (const run of await bridge.list()) {
    console.log(bridge.name, run.id, run.status);
  }
}
```

Every adapter implements the same `Bridge` interface:

| Method | Returns | Notes |
| --- | --- | --- |
| `list({ limit? })` | `ConversationSummary[]` | `id`, `title`, `status`, `repository`, `branch`, `updatedAt` |
| `read(id, { limit?, eventLimit? })` | `ConversationRead` | Last messages in time order, plus `finalAnswer` and `state` |
| `send(id, message)` | `SendResult` | Sends a follow-up to the same conversation |
| `start({ repository?, message })` | `StartedConversation` | Starts a new conversation. Omit `repository` or pass `-` for none. |
| `status(id)` | `ConversationState` | `running` is `true`, `false`, or `null` when the raw status is not known |

Each bridge also declares `implemented` and `capabilities` (`list`, `read`, `send`, `start`, `status`). Callers can check them before they call a method.

### OpenHands Cloud notes

The adapter was verified against `https://app.all-hands.dev/openapi.json` on 2026-12-30:

| Action | Request |
| --- | --- |
| List | `GET /api/v1/app-conversations/search?limit=N` |
| Get one | `GET /api/v1/app-conversations?ids=<id>` (returns an array) |
| Events | `<conversation_url>/events/search?limit=N&sort_order=TIMESTAMP_DESC` with `X-Session-API-Key` |
| Send | `POST /api/v1/app-conversations/{conversation_id}/send-message` with `{ content: [{ type: "text", text: "..." }] }` |
| Start | `POST /api/v1/app-conversations` with `initial_message` and optional `selected_repository` |

The plain `/{id}` path returned HTML, so the adapter always uses the `ids` form. Event reads use `limit=100` (the maximum) and read `MessageEvent` text from `llm_message.content`. The final answer is an `ObservationEvent` with `tool_name: "finish"`. The conversation record gives `conversation_url`, `session_api_key`, `execution_status`, `sandbox_status`, `title`, `selected_repository` and `selected_branch`.

## Add a service

Adding a service takes one adapter file and one registry line:

1. Create `src/adapters/<name>.ts`. Export one factory `(ctx: AdapterContext): Bridge`. Use `src/adapters/openhands.ts` as the example. Call `lookupKey('<name>', ...)` for the key; it gets `BRIDGESTRUCT_<NAME>_KEY` and the `keys.json` entry for free.
2. Add two lines to `src/registry.ts`: the import and one entry in `REGISTRY`.
3. Add a test file with a mocked `fetch`. Real keys are never needed.

The CLI (`bridgestruct <name> ...`) and `configuredBridges()` pick up the new service with no other change.

The slots for `freebuff`, `vant` and `kilo-cloud` show the config shape. Each is one file under `src/adapters/` with its name, key name and a `not implemented yet` note. Replace the stub body when its API contract is verified.

## Phone-only users

bridgestruct runs on Linux, macOS and Windows dev boxes and reads your key from that machine. If you only use a phone app and have no dev box or terminal, you cannot run it yet. A hosted bridge would fix that: a small service that holds the keys and serves the same bridge shape over HTTPS. That would be one more adapter in this repo, not a change to the core. It is not part of this version.

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run check` runs lint, typecheck and tests. Tests use `node:test` and a mocked `fetch`; they never need a real key. CI in `.github/workflows/ci.yml` runs the same checks on Node 24.

## License

MIT
