# AGENTS.md

Repository memory for **bridgestruct**: one bridge shape for coding-agent cloud
services, and the router that connects two of them.

## Identity

- Name: bridgestruct
- Site: https://bridgestruct.creadev.org
- Docs: https://docs.creadev.org/bridgestruct
- Repo: https://github.com/dhaupin/bridgestruct
- License: MIT. The owner publishes; do not publish to npm.

## Branch flow

`staging` is the integration branch. Cut a feature branch from `staging`, open
the pull request into `staging`, merge there with a merge commit when CI is
green. `main` only receives promotions from `staging`. No squash, no
force-push, no history rewrite.

Branch protection is the owner's to turn on: require the `ci` check and a pull
request on `staging`, and block direct pushes to `main`.

## Commands

```bash
npm install
npm run lint        # eslint
npm run typecheck   # tsc -p tsconfig.json (src + test)
npm test            # node --test test/*.test.ts
npm run build       # tsc -p tsconfig.build.json -> dist/
npm run check       # lint + typecheck + test
```

Node 24, ESM, `erasableSyntaxOnly` and `verbatimModuleSyntax`: relative imports
carry the `.ts` extension, and types are imported with `import type`.

Tests use `node:test` with a mocked `fetch`. They never need a real key and never
call the real API. Keep it that way.

## Layout and the layer law

```
src/adapters/    translate only; no dial, no fs, no timers, no child_process
src/connectors/  the only layer that dials, with the transport injected
src/services/    the only layer that holds state across events
src/srv/         assembles services into a process; no domain logic
```

`src/types.ts` is the contract (including `CapabilityGate` and `Outbox`),
`src/gate.ts` and `src/keys.ts` are configuration, `src/registry.ts` is the
library composition root, `src/context.ts` is the default context (gate, store,
outbox). `bin` is `dist/srv/cli.js`.

Adding a service: one adapter file plus one line in `REGISTRY`
(`src/registry.ts`), and a connector if the service has endpoints.

## Invariants

- A key leaves the process in exactly one place: `CapabilityGate.keyFor`. A
  bridge only asks for a capability it declared.
- A POST is never retried. A 5xx on `send-message` may mean it was stored.
- No timer survives `Subscription.close()`.
- Redaction runs before anything is printed, and message text is redacted when it
  is mapped.
- No endpoints are invented for Freebuff, Vant or Kilo Cloud. Their slots
  declare no capabilities.
- Only OpenHands receives today, by polling. No webhook receiver exists; the
  seam is `src/services/inbound.ts`.

## Family

Runtime dependencies: `@creadev.org/api` (`parseRetryAfter`),
`@creadev.org/config` (settings), `@creadev.org/log` (redaction shape pass),
`@creadev.org/network` (host allowlist, private-address check), plus
`@creadev.org/qos` (`withRetry`).

`@creadev.org/api`'s `ApiClient` is deliberately not used: it dials through the
global `fetch` with no injection point, which would put tests on the network.

pipestruct: the seam is `CapabilityGate`; wiring it means routing every call
through `runPipe`, which is a later round.

coreforge: not wired. Next round runs `npx coreforge create .` from a `site.json`
answer file, keeps `docs/index.md` as it is, runs `npx coreforge sync` and
`npx coreforge check`, adds the shared docs-deploy lane, and keeps the package
`ci.yml` as its own gate.

## Verified vs. assumed

- OpenHands endpoints were read from `https://app.all-hands.dev/openapi.json`
  on 2026-12-30 (paths, `page_id`, `timestamp__gte`, `sort_order`, `limit`,
  `{ items, next_page_id }`, event `id` and `timestamp`). That is a spec read,
  not a live call.
- Everything else is verified against a mocked `fetch`. Do not claim a live API
  check that was not made.
