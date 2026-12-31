# Changelog

All notable changes to bridgestruct.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
[SemVer](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-31

### Changed
- **coreforge `^1.11.4`, and the lane re-rendered from it**: the publish lane now packs the tarball and runs the pack ladder against those bytes *before* `npm publish` - the forbidden suffixes, the `files` set, the identity, the consumer probes and the bin's `--version` - so the two defects `1.0.0` shipped (38 `dist/**/*.js.map` files and an `exports` map with no `require` condition) are refused before a version can become immutable. `publish.yml` was re-rendered by `coreforge publish declare`, and the lane's own `node-version: '24'` pin was re-applied in both jobs after the re-render (the tool writes `'22'`).
- The docs and the landing say what the registry serves: `1.0.1` is the build to use, with no `.map` files and a root export that answers `require`, and `1.0.0` could not be re-verified or re-cut.

### Fixed

- The published tarball carries no source maps, and `require('bridgestruct')`
  resolves. `1.0.0` shipped 38 `dist/**/*.js.map` files and an `exports` map with
  no `require` condition; the publish lane's pack ladder refuses both, and at
  `1.0.0` it read the tarball only after the version was immutable. The build no
  longer emits maps, and `exports["."]` gains a `require` condition beside
  `import`.

## [1.0.0] - 2026-12-31

The first cut whose CLI runs, and the cut that names the family it belongs to:
Vant's `tr/1` traveller, the lane model, the door Vant serves, and the
delegation seam. 0.9.0 is on npm and its CLI is a silent no-op - the entry guard
compared `argv[1]` with `import.meta.url`, and an installed `bin` is a symlink -
so this is 1.0.0 rather than 0.9.1. The tag is `v1.0.0`, and the publish lane
cuts npm from it over OIDC with provenance: no publish token exists anywhere.

### Added

- `delegate(task, { title, isolation, policy })`: run a task in a child
  conversation. It returns a handle with `status`, `result` and `cancel`, and
  every result records which path ran (`native` or `pool`).
- `subagents` on the bridge shape: `native` (the service launches the child),
  `pool` (bridgestruct runs it as an ordinary conversation) or `none`. OpenHands
  declares `native`; the three empty slots declare `none`.
- The pool delegator: reuse a conversation by exact title, refuse when the found
  sandbox is gone, start one when nothing matches, and return the child's final
  answer. `findByTitle` on the OpenHands adapter backs it.
- `buildBrief({ goal, context, constraints, paths, report })`: the self-contained
  task text a child needs, since a child has none of the caller's history.
- `createDelegator`, `delegate`, `isNativeFallback`, `sandboxGone`, and the
  delegation types (`DelegateInput`, `DelegateHandle`, `DelegateResult`,
  `SubagentMode`, `DelegatePolicy`, `DelegatePath`, `DelegateState`,
  `NativeLaunch`, `BriefFields`).
- `docs/delegate.md`: the three modes, the policy table, the brief rule and the
  reuse rules.
- A delivery queue that survives the process: a message the router could not
  deliver (a refusal, a rate limit, a dropped connection, a 5xx) is parked as
  one JSON file per message and retried in order by the next pass, in this
  process or the next one. `createFileQueue(dir)` and `createMemoryQueue()`.
- `RateLimitError` (code `rate_limit`, `retryAfterMs`) for a 429, and
  `isRetryableDeliveryError` as the one rule for "try again later".
- The default cursor store is a file (`createFileCursorStore`), one instance per
  path, so a restart resumes instead of re-delivering, and two bridges cannot
  overwrite each other's cursor.
- `examples/two-bridges/demo.ts`: two bridges, one router, no key and no network.
- `docs/adapters.md`: what ships, the two flags that decide behaviour, and the
  four steps to add a service.
- Exported `SendOptions`, `BusyPolicy`, `DeliveryMode`, `DeliveryOutcome`,
  `RouteIntent`, `busyPolicyFor`, `EnvMap`, `Platform`, `stateDir`,
  `cursorFilePath` and `queueDirPath`.

- `createActions({ bridge, gate, ledger })`: every action that changes something is
  planned first and committed second, and both paths run the same checkpoints in the
  same order from one function, so a dry run cannot drift from the real call.
  `plan(action)` returns the verdict, the checkpoints, the estimate and the cost;
  `run(action, { dryRun })` plans again and commits.
- `PLAN_REFUSALS`, the closed registry of plan refusals (`E_PLAN_INPUT`,
  `E_SERVICE_UNIMPLEMENTED`, `E_CAPABILITY`, `E_KEY`, `E_TRAVELLER`, `E_LEASE`,
  `E_LANE`, `E_POOL`, `E_BUDGET`, `E_BUDGET_INVALID`, `E_ABORTED`), with the code of
  the layer below kept in `cause`.
- `CapabilityGate.planFor` (optional): the verdict a plan reads, so a plan never asks
  for a key. `createKeyGate` implements it and names the env var a refusal needs.
- Receipts: a commit records its `outcome`, delivery, traveller, grant and result, and
  `createFileLedger` appends one JSON line per attempt to `receipts.jsonl` beside
  `keys.json`. The same action twice is one commit; a failure stays retryable.
- `--dry-run` on every CLI command, `--budget=<steps>` and `--spent=<steps>` on `send`
  and `start`, and exit code `3` for a refusal. `receiptFilePath`, `actionKey`,
  `estimateOf` and `utf8Bytes` are exported.
- A delegation is planned like a send: `{ kind: 'delegate', task, title, policy }` answers
  with the path it would take (`native` or `pool`, and whether `auto` may fall back),
  the child it would make or reuse, the `lane:spawn` permission and the budget, before
  a sandbox exists. A committed delegation leaves a `delegated` receipt with the child
  id and the path that ran, and is recorded but not replayed - the pool decides by
  title whether a second run reuses the child. `E_SUBAGENTS` joins the registry.
- `bridgestruct <service> delegate <task...>` with `--title`, `--repo`, `--isolation`,
  `--policy`, `--budget`, `--spent` and `--dry-run`.

### Fixed

- The installed CLI runs. The entry guard compared `argv[1]` with
  `import.meta.url`, and an installed `bin` is a symlink, so every installed
  invocation was a silent no-op with exit `0`. Both sides are resolved first,
  and a closed stdout pipe ends the process instead of throwing `EPIPE`.
- The publish lane runs Node 24, the floor `engines.node` declares, instead of
  22.
- A plan of a packet past its bounds no longer throws out of the planner: the
  traveller block is computed once, inside the checkpoint that grades it.

### Changed

- Vant's traveller implementation is cross-referenced against
  `src/services/traveller.ts` (`labs/reports/T9_BRIDGESTRUCT_VANT_DOOR.md`):
  `tr/1`, the known list and the profile bounds match field for field, and two
  gaps are named rather than papered over - the `av: 2` address generation with
  its sorted signer set has no counterpart here, and Vant's lane resolver
  refuses ambiguous names and broken parentage where our door takes ids.
- `docs/vant-integration.md` documents the lane door Vant serves, merged in
  `dhaupin/vant#881` on Vant's `axolotl` line, including the two deliberate
  differences from this library's door: the `/bridges/capabilities` prefix and
  the path form of a lane address.
- The published declarations no longer reference `NodeJS.ProcessEnv` or
  `NodeJS.Platform`, so a consumer without `@types/node` can typecheck.
- The router queues an amendment for a bridge that cannot inject instead of
  asking for a refusal on every pass.
- `route --once` exits `1` while a message is still waiting to be delivered.

- The CLI `send` and `start` commit through the planner, so a refusal is a plan
  verdict with a registered code rather than an exception halfway through a call.
- A flag a command does not take is a usage error: a mistyped `--dryrun` no longer
  commits the send it was meant to hold back. `--dry-run=yes` is a usage error too.

## [0.9.0] - 2026-12-30

Everything since 0.1.0, in one cut. 0.2.0 was staged on `main` but never
published, so its entries ride here rather than in a heading nobody could
install: this is the first version a registry carries.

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
- coreforge owns the shell: the landing at bridgestruct.creadev.org, the docs at
  docs.creadev.org/bridgestruct, and the publish and release lanes, with one
  identity in `site.config.js` deriving the docs config, the theme projection
  and the webmanifest through `npm run sync`.
- `labs/prd-bridgestruct.md`: the goal, the non-goals, the layer law, the
  per-endpoint poll and idle design, the delivery capability and the future wins
  with their triggers.
- `docs/discussions/announcing-v0.2.0.md`: the release post for 0.2.0, kept as
  history.
- Per-service timing block: `BRIDGESTRUCT_<SERVICE>_POLL_MS`, `_POLL_MAX_MS`,
  `_HEARTBEAT_MS`, `_IDLE_AFTER_MS`, `_RESUME_TIMEOUT_MS` (180000) and
  `_RESUME_POLL_MS`, with the shipped globals as the fallback and every default
  equal to the behaviour that came before.
- `status` reports `idle`, `resumable` and `lastActivityAt`, so a stopped agent
  with a live sandbox is visible instead of guessed at. `idle` comes from the
  service's own `execution_status` and `sandbox_status`, never from a local quiet
  timer, which cannot tell a thinking agent from a stopped one.
- `send` waits for an idle agent to resume: `resumed` and `waitedMs` on
  `SendResult`, and a timeout returns `ok: true, resumed: false` because the
  service accepted the message. A refused POST is still an error.
- `subscribe` reads the state on the heartbeat cadence once the conversation has
  been quiet for `IDLE_AFTER_MS`, and reports it through `onState`.
- `src/services/resume.ts`: the bounded resume wait, driven by an injected
  `Clock`.
- The delivery capability: `Bridge.delivery` is `midstream` (OpenHands),
  `queued` or `none` (a slot with no verified contract), and the caller chooses
  the policy with `send(id, text, { whenBusy: 'queue' | 'inject' | 'error' })`.
  `queue` is the default.
- `SendResult.delivery` says what happened (`delivered`, `queued`, `injected` or
  `refused`), so a caller can tell the four cases apart without reading logs. An
  `inject` a service cannot make is refused before the request, with a
  `CapabilityError` that names the service and the alternative; it is never a
  silent queue.
- `src/services/delivery.ts`: the busy-policy words and the refusal in one
  place, so every adapter inherits the rule instead of re-deciding it.
- The router decides by intent: `intent: 'task'` (the default) queues, and
  `intent: 'amendment'` injects while the text is at most `maxAmendmentChars`
  (280), queueing anything longer because a long text is a new instruction.

### Changed

- The repo is layered the struct way: `src/adapters/` translates only,
  `src/connectors/` is the only layer that dials, `src/services/` holds state
  across events and `src/srv/` assembles the process. The CLI moved to
  `src/srv/cli.ts`, so the `bin` path is now `dist/srv/cli.js`.
- Redaction delegates its shape pass to `@creadev.org/log` and keeps the
  agent-service shapes the component does not cover.
- The package now has four runtime dependencies, all from the struct family.
- A timing value that is not a number, or is out of range, is a config error
  that names the variable; it is no longer silently clamped or ignored.
- The CLI prints `idle: yes, resumable: yes` in the state line, reports each
  send's delivery and how long it waited, takes `--when=queue|inject|error` on
  `send` and `--intent=task|amendment` on `route`, and prints each heartbeat's
  state while `follow` runs.
- The poller takes injected `PollerTimers`, so a test proves that no timer
  survives `close()`.
- `docs/` is a Jekyll site on the shared freestruct lane: the shell's reference
  pages stay, the landing sample pages are gone, and `docs/index.md` remains
  this project's page.
- `npm test` is `node --test test/*.test.ts` (unquoted, so the shell's
  test-reach gate can follow the glob), `web/` and its lockfile are committed,
  and the npm tarball no longer carries `docs/`.

### Notes

- `@creadev.org/api`'s `ApiClient` is not used as the HTTP client: it dials
  through the global `fetch` with no injection point, and an injectable
  transport is what keeps tests off the network.
- Everything is verified against a mocked `fetch`. The OpenHands endpoints were
  re-checked against `https://app.all-hands.dev/openapi.json` on 2026-12-30, but
  no call was made with a real key.
- A send to an idle agent reads the state first, so it costs one GET before the
  POST. `BRIDGESTRUCT_<SERVICE>_RESUME_TIMEOUT_MS=0` skips the wait but keeps the
  read.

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
