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
npm run check       # lint + typecheck + test (the package gate; ci.yml runs it)

npm run sync        # coreforge: regenerate the derived site surfaces
npm run sync:check  # the drift check CI runs
npm run build:site  # coreforge build: web prerender + head/shipped audits
npm run site:check  # coreforge check: the tree gates
npm run doctor      # coreforge doctor: the full battery, before any push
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

Vant is the worked example of a service that is not a REST API: the adapter
(`src/adapters/vant.ts`) is shared by two connectors (in-process and over
`POST /call`), the door at `src/srv/vant.ts` exposes it, and the lane model
(`src/services/vant-lane.ts`), the traveller packet
(`src/services/traveller.ts`) and the pool gate (`src/services/vant-pool.ts`)
carry the domain. `src/srv/` still holds no domain logic: the door is routing,
auth and status codes only.

## Invariants

- A key leaves the process in exactly one place: `CapabilityGate.keyFor`. A
  bridge only asks for a capability it declared.
- `idle` comes from the service's own state (`execution_status` plus
  `sandbox_status`), never from a local quiet timer. A running agent that thinks
  for ten minutes is not idle, and only the service can tell the difference.
- **Look at the lane state before you act on it.** `send` reads the lane state first: idle delivers and resumes, running warns plainly that midstream delivery may be recorded without starting a turn (or waits for idle under `whenBusy: 'wait'`), and gone or failed refuses and names it. A recorded send with no turn is not counted as done: a good-faith resend is exempt from the dedupe, rate and budget gates, up to 3 tries in total. Transport or server faults ride QoS (`retry-after` first, then backoff, one try at a time) and each try records its case; a typed refusal is not retried. After 3 misses the report names the lane state.
- A send to an idle agent waits for the resume; a timeout is `ok: true,
  resumed: false`, because the service accepted the message. Only the POST can
  fail.
- `Bridge.delivery` is the service's claim (`midstream`, `queued`, `none`) and
  `whenBusy` is the caller's choice. A service that cannot inject refuses with a
  `CapabilityError` naming itself; it never queues an `inject` silently. The
  shared words live in `src/services/delivery.ts`, so an adapter does not
  re-decide them.
- Every wait reads an injected `Clock` (`ctx.clock`), and the poller reads
  injected `PollerTimers`. No test may depend on real time passing.
- `Bridge.subagents` says who launches a child (`native`, `pool`, `none`), and
  a capability declared is not a capability available: OpenHands declares
  `native` and `launchChild` refuses with the verified reason, because the
  child-launch endpoint wants the sandbox `X-Access-Token`. A native path that
  cannot be reached says so; it is never faked.
- A delegated task is a `buildBrief` text, and the pool sends the same text a
  native launch would have. `auto` falls back on a refusal, a plan limit or a
  rate limit, never on a `401`.
- A POST is never retried. A 5xx on `send-message` may mean it was stored.
- No timer survives `Subscription.close()`.
- Redaction runs before anything is printed, and message text is redacted when it
  is mapped.
- No endpoints are invented for Freebuff or Kilo Cloud. Their slots declare no
  capabilities.
- **Vant is authorised by its sandbox, not a key.** `createInProcessVant` checks
  `canRead`/`canWrite`/`canSpawn` *before* the call, so a withheld capability
  refuses with `E_SANDBOX` naming the fix and no write half-happens; when Vant
  refuses anyway its own code survives (`CAPABILITY_NOT_ALLOWED` from the bus,
  `E_SANDBOX` from the orgchart - two modules, two words, both true). In-process
  Vant never asks the gate for a key, and `getBridge('vant')` must stay lazy:
  `listBridgeNames()` constructs every bridge.
- **The lane tree is Vant's parent fields, read as they are.** `dept.org`,
  `team.dept`, `role.team`, and the agent's placement in `_assignments`; an
  agent with no team is left out rather than guessed into the org. Names become
  ids exactly once, in `resolveLanePath`; everything below it speaks ids.
- **Vant's bus has no turn, so the adapter says `delivered`.** A send is
  appended to the channel and published at once; reporting `queued` would claim
  a boundary that does not exist. `whenBusy: 'error'` is still honoured against
  the state Vant reports.
- **Vant's `native` delegation is real, and its worktree refusal is too.**
  `agents.spawn` takes a `parent` and mints parent ∩ request, so the attenuation
  is Vant's own; it has no worktree, so `isolation: 'worktree'` refuses by name
  instead of running shared. Do not turn that refusal into a fallback.
- **The orgchart has no HTTP tool.** Vant's server is `GET /health` and
  `POST /call` only, and `/call` is tiered (core/extended/admin). An unexposed
  tool answers exactly as an unknown one, so the connector says it cannot tell
  them apart. Over HTTP a lane is an agent; the tree comes from the in-process
  connector or not at all.
- **A pooled action needs all four layers.** `poolAdmits` requires `lane`,
  `role`, `repo` and `busy`, and names every missing one in a single refusal. An
  unknown busy state blocks: `null` is not `idle`. A pooled result carries a
  receipt naming the lane, roles and repository that admitted it.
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

coreforge: wired. It owns the shell, the site at `bridgestruct.creadev.org`, the
docs at `docs.creadev.org/bridgestruct`, and the publish and release lanes.

- The identity lives once, in `site.config.js`. `npm run sync` derives
  `docs/_config.yml`, `docs/freestruct.config.yml`, `web/src/site.config.js`,
  `web/src/themes/active.css`, the theme boot and the webmanifest. Never hand
  edit a generated surface; edit the config and re-sync, or `sync:check` fails.
- `docs/` is the docs source (Jekyll, deployed by the shared freestruct lane).
  The shell's own reference pages stay; the landing sample pages were removed
  when this site was written.
- `web/` is the landing shell (prestruct prerender). Site-owned seams:
  `web/src/pages/{Home,Terms,Privacy}.jsx`, `pages/routes.jsx`, `pages/nav.js`,
  `pages/seo.js`, `pages.css`. `coreforge update` never overwrites them.
- `.github/workflows/ci.yml` is the package gate (lint, typecheck, test, build)
  and stays ours. `test.yml`, `docs-deploy.yml`, `staging-ff-sync.yml` and
  `publish.yml` are the shell's lanes. `publish.yml` is rendered by
  `coreforge publish declare`: a hand edit there is lost on the next declare.
- Nothing is deployed or published by an agent. `publish.yml` runs on
  `workflow_dispatch` only; the tag trigger is a later, deliberate arming.

## The site

`docs/index.md` is the docs source and is site-owned: `coreforge create` never
clobbers it. The voice gates refuse em dashes (hyphen-only) and a fence without a
language tag, and the brand census refuses an identity literal outside
`site.config.js` - so a nav group title says "Start", not the site's name.

## Verified vs. assumed

- OpenHands endpoints were read from `https://app.all-hands.dev/openapi.json`
  on 2026-12-30 (paths, `page_id`, `timestamp__gte`, `sort_order`, `limit`,
  `{ items, next_page_id }`, event `id` and `timestamp`). That is a spec read,
  not a live call.
- Everything else is verified against a mocked `fetch`. Do not claim a live API
  check that was not made.

## Invariants that a change must not break

- **The CLI runs from an installed `bin`.** `bin` is a symlink, so the entry
  guard resolves both `argv[1]` and `import.meta.url` with `fs.realpathSync`
  before comparing them. A direct comparison makes every installed invocation a
  silent no-op, and a source checkout will not show it. Verify with `npm pack`,
  install the tarball in a temp dir, and run `node_modules/.bin/bridgestruct`.
- **State lives on disk.** `~/.config/bridgestruct/` holds `keys.json`,
  `cursors.json` and `queue/`. The cursor store is one instance per path and
  re-reads before it writes; a queue entry is one file, written to a temporary
  name and renamed. `test/durable.test.ts` proves both across real processes.
- **A message that cannot be delivered is parked, not dropped.** The router
  parks a refusal or a retryable failure (`isRetryableDeliveryError`) and
  retries it first on the next pass. Do not advance a cursor past a message
  without keeping it somewhere.
- **A bridge is asked only for what it declared.** `busyPolicyFor` returns
  `queue` unless the destination is `midstream`, and `assertInjectable` throws
  before a request.
- **The published types do not use `NodeJS.*`.** Use `EnvMap` and `Platform`
  from `src/types.ts`; a consumer with `types: []` and `skipLibCheck: false`
  must typecheck.
- **`publish.yml` is rendered by `coreforge publish declare`, which writes
  `node-version: '22'`.** The lane is pinned to 24 (the declared floor); re-apply
  that line after a re-declare.
- **A plan changes nothing and is not a token.** `createActions().plan()` may not
  send, write a file, append a ledger row or take a lock, and `run()` re-plans
  from the action instead of accepting a plan. A new action kind joins the same
  walk: an `actionKey` that names it, an estimate, a lane permission, a code from
  `PLAN_REFUSALS`, and the CLI's closed flag set (`assertFlags`), so a mistyped
  flag is a usage error rather than a silent commit.
- **A receipt is replayed only when replaying is what the caller meant.** `send`
  and `start` return a completed row instead of acting again; `delegate` records
  `replayable: false`, because the pool decides by title whether a second run
  reuses the child or starts one. A failed row is never a completed one.
- **The pack ladder is read before the tag, not after it.** `npm pack`, then
  `coreforge verify-release --pack <tgz> --allow auto`, judges the tarball the
  lane's verify leg will judge. The lane reads it only once the version is
  published and cannot be republished, so a `.map` file (a forbidden suffix) or
  an `exports` map without a `require` condition is found too late. `1.0.0` was
  cut with both and its verify leg is red for good.
- **Docs links are root-absolute.** `[Delegating work](/bridgestruct/delegate/)`,
  never `delegate.md`: the DOCS LINKS gate in `npm run site:check` fails a
  relative page link, and only CI and `site:check` see it.
- **The pool never sends a brief into an archived sandbox, and never picks
  between two identical titles.** A found conversation with a dead sandbox is a
  `sandbox_gone` refusal; two exact title matches are `ambiguous_title`. Both
  look like success if they are guessed at. Reuse is by exact title only: the
  service's own filter is a substring match.
