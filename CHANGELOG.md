# Changelog

All notable changes to bridgestruct.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
[SemVer](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-30

Two-way bridges, and the struct family underneath them.

### Added

- One normal message shape for every adapter: `service`, `conversationId`,
  `id`, `role`, `text`, `kind`, `timestamp` and `raw`. `send` returns the stored
  message.
- Cursor reads: `read(id, { cursor })` returns only what arrived after a message
  id or an ISO timestamp, plus `cursor` and `hasMore` in the result. For
  OpenHands this walks the events endpoint with `timestamp__gte` and
  `page_id=<next_page_id>` instead of always reading the newest page.
- `subscribe(id, onMessage, options)`: a poller with a cursor, an interval, a
  backoff ceiling and an injectable `MessageStore`. With no cursor it records a
  baseline instead of replaying history, and no timer survives `close()`.
- An outbox that records what `send` delivered, and a router that forwards new
  messages from one bridge to another with a three-part loop guard (roles, seen
  ids, sent text). `start` records a baseline before it forwards.
- `src/services/inbound.ts`: the webhook receiver seam, with a registry and a
  `createWebhookReceiver` that takes the caller's verifier and parser. No
  endpoint is invented, and no service has a receiver: OpenHands receives by
  polling.
- A capability gate (`src/gate.ts`): a key is released only for a capability the
  bridge declared, so an empty slot's key is never read. `CapabilityGate` is the
  seam a broker like pipestruct plugs into.
- CLI: `follow` and `route`, plus `--interval`, `--from`, `--max` and `--once`.
  `services` now reports each adapter's inbound path.
- Settings through `@creadev.org/config`: `BRIDGESTRUCT_OPENHANDS_BASE`,
  `BRIDGESTRUCT_HTTP_TIMEOUT_MS`, `BRIDGESTRUCT_HTTP_RETRIES`,
  `BRIDGESTRUCT_HTTP_RETRY_DELAY_MS`, `BRIDGESTRUCT_ALLOWED_HOSTS`,
  `BRIDGESTRUCT_ALLOW_PRIVATE_HOSTS`, `BRIDGESTRUCT_POLL_INTERVAL_MS` and
  `BRIDGESTRUCT_POLL_MAX_INTERVAL_MS`.
- Host allowlist and private-address refusal before a dial
  (`@creadev.org/network`), and `Retry-After` handling (`@creadev.org/api` with
  `@creadev.org/qos`). A POST is never retried, so a 5xx cannot send twice.

### Changed

- The repo is layered the struct way: `src/adapters/` translates only,
  `src/connectors/` is the only layer that dials, `src/services/` holds state
  across events and `src/srv/` assembles the process. The CLI moved to
  `src/srv/cli.ts`, so the `bin` path is now `dist/srv/cli.js`.
- Redaction delegates its shape pass to `@creadev.org/log` and keeps the
  agent-service shapes the component does not cover.
- The package now has four runtime dependencies, all from the struct family.

### Notes

- `@creadev.org/api`'s `ApiClient` is not used as the HTTP client: it dials
  through the global `fetch` with no injection point, and an injectable
  transport is what keeps tests off the network.
- Everything is verified against a mocked `fetch`. The OpenHands endpoints were
  re-checked against `https://app.all-hands.dev/openapi.json` on 2026-12-30, but
  no call was made with a real key.

## [0.1.0] - 2026-12-30

First working version: one core, one real adapter and three declared slots.

### Added

- The `Bridge` contract: `list`, `read`, `send`, `start` and `status`, plus
  `capabilities` and `implemented` flags so a caller knows what a service
  supports before it calls.
- A registry (`getBridge`, `listBridgeNames`, `configuredBridges`) that selects
  a service by name and lets a caller loop over every service with a key.
- The OpenHands Cloud adapter, verified against
  `https://app.all-hands.dev/openapi.json` on 2026-12-30. It lists with
  `/app-conversations/search`, gets with `/app-conversations?ids=<id>`, reads
  events from `conversation_url` with `X-Session-API-Key` and a limit of 100,
  sends follow-ups to the same conversation and starts a new conversation with
  `initial_message` and optional `selected_repository`.
- Adapter slots for Freebuff, Vant and Kilo Cloud: name, key name and config
  shape, with no invented endpoints. They throw `UnsupportedError`.
- Key lookup: `BRIDGESTRUCT_<SERVICE>_KEY` first, then
  `~/.config/bridgestruct/keys.json` (Linux, macOS) or
  `%APPDATA%\bridgestruct\keys.json` (Windows). An open file mode prints a
  warning with the `chmod 600` fix.
- Redaction of key values and token shapes in CLI output, HTTP errors, network
  errors and event text.
- The `bridgestruct` CLI: `services`, `list`, `last`, `send`, `start`, `status`
  and `--version`.
- Tests with a mocked `fetch` covering the OpenHands API shape, key lookup
  order, permission warnings, redaction, the registry and the CLI. No test needs
  a real key.
- README quickstart with Linux setup, a docs page draft for
  `docs.creadev.org/bridgestruct`, and a CI workflow that runs lint, typecheck,
  tests and build on Node 24.

### Known limits

- Freebuff, Vant and Kilo Cloud are not implemented.
- No OS keychain lookup yet.
- A phone-app-only user needs a hosted bridge later; that would be one more
  adapter.
- The package is not published yet.
