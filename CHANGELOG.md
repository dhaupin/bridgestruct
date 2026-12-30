# Changelog

All notable changes to bridgestruct.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
[SemVer](https://semver.org/).

## [Unreleased]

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
