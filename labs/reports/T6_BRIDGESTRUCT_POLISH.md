# Round 6: polish, and no publish

Date: 2026-12-30. Branch: `feat/polish-round6` -> `staging` -> `main`.
Nothing was published and nothing was tagged. `bridgestruct@0.9.0` on npm is
untouched; the version in `package.json` stays `0.9.0`.

## The headline: the installed CLI did nothing

`npm install -g bridgestruct` gave every user a command that printed nothing and
exited `0`. The entry guard compared `process.argv[1]` with `import.meta.url`;
an installed `bin` is a symlink, so the two never matched and `main()` never ran.
`npx bridgestruct --version` was silent for the same reason. This was invisible
from a source checkout, where the paths match, and invisible in the round-5
smoke test, which called `node dist/srv/cli.js` directly.

Fixed by resolving both sides with `fs.realpathSync` before comparing. A closed
stdout pipe (`bridgestruct services | head`) now exits `0` instead of throwing
`EPIPE`.

## What else changed

- **Types a caller can name.** `SendOptions`, `BusyPolicy`, `DeliveryMode`,
  `DeliveryOutcome`, `RouteIntent` and `busyPolicyFor` were part of the API and
  were not exported, so a TypeScript caller could not type the policy it passes.
  `EnvMap` and `Platform` replace `NodeJS.ProcessEnv` and `NodeJS.Platform` in
  the published declarations, which made `skipLibCheck: false` fail for a
  consumer without `@types/node`. A consumer with `types: []` now typechecks.
- **Delivery survives the process.** A refused or rate-limited delivery used to
  be marked seen and dropped, because the cursor had already moved past it. The
  router now parks it in a delivery queue: one JSON file per message, written to
  a temporary name and renamed, under the state folder. The next pass retries it
  in order. The default cursor store is a file too, and it is one instance per
  path, so two bridges cannot lose each other's write.
- **Two-process receipts.** `test/durable.test.ts` spawns real processes:
  process A parks a message while the destination is busy and exits, process B
  delivers it once and the destination holds one copy; and a poller's cursor in
  one process stops the next one re-delivering what it already saw.
- **`RateLimitError`.** A 429 is now its own class with `retryAfterMs`, so a
  caller can wait or park instead of reading a status code out of a message.
  `isRetryableDeliveryError` is the one rule for "try again later".
- **The router asks only for what a bridge declared.** An amendment route into a
  bridge whose `delivery` is not `midstream` is queued, not asked to inject and
  refused on every pass.
- **A demo that runs in 30 seconds.** `examples/two-bridges/demo.ts`: two
  bridges, one router, scripted transports, no key and no network. A task
  queues on a mid-turn bridge, a short amendment is injected, the same bridge
  delivers once the turn ends, and an empty slot refuses before any call.
  `test/examples.test.ts` holds those four outcomes.
- **Docs a stranger can follow.** Install from npm (both the CLI and the
  library), a first call that prints an answer, the `whenBusy` table, the state
  on disk, the typed failures, and `docs/adapters.md` for a service author.
- **The publish lane runs the floor it declares.** `publish.yml` ran Node 22
  while `engines.node` says `>=24`; both jobs now run 24.

## What was deliberately left alone

- **No publish, no tag.** The proof is a packed tarball installed into a clean
  directory: `npm pack`, `npm install <tarball>`, then the CLI through the
  `.bin` symlink, `npx`, every exit code, and a consumer typecheck.
- **The three empty adapters.** Freebuff, Vant and Kilo Cloud still declare
  nothing. Inventing endpoints to look complete is the failure the capability
  flag exists to prevent.
- **`send` itself does not queue.** A direct `send` still waits for a resume and
  gives up after `RESUME_TIMEOUT_MS`. Only the router parks a message, and only
  for a delivery it attempted.
- **Exactly-once has a window.** A crash between "the service accepted it" and
  "the queue entry was removed" can deliver twice, because `Bridge.send` has no
  idempotency key to hand the service. The docs say so.
- **`publish.yml` is rendered.** `coreforge publish declare` writes
  `node-version: '22'`, so the Node 24 line has to be re-applied after a
  re-declare. A comment in the file says so.

## Gates

`npm run lint`, `npm run typecheck`, `npm test` (116 tests), `npm run build`,
`npm run site:check` (41 gates) and `npm run sync:check` all pass locally; CI
runs the same set on the PR.
