# T9 — Bridgestruct, round 9: the cross-reference, and the door Vant can now serve

Date: 2026-12-30. Branch `feat/vant-door-round9` → `staging` → `main`.
Version stays `0.9.0`. No publish, no tag.

## What was asked

Round 9, item 2: cross-reference Vant's actual traveller implementation against
bridgestruct's model. Item 1 (undraft PR #20, merge to `staging`, promote
`staging` → `main` with merge commits, CI green) landed before this work:
`ee5ef8a` on `staging`, `eb5c428` on `main`.

The cross-reference was done by reading Vant's code, not its docs: `lib/traveler.js`,
`lib/api.js`, `lib/server.js`, `lib/teams.js`, `lib/msg.js`, `lib/agents/core.js`,
`lib/gate.js`, `lib/error.js` at `feat/bridges-door` (commit `080d089`, since
rebased onto `axolotl` `1ba6aeb`).

## The cross-reference, field by field

| Field | Vant (`lib/traveler.js`) | bridgestruct (`src/services/traveller.ts`) | Verdict |
|---|---|---|---|
| Schema generation | `TRAVEL_VERSION = 'tr/1'` | `TRAVELLER_VERSION = 'tr/1'` | match |
| Known generations | `TRAVEL_KNOWN = ['tr/1', 'tr/0']` | `TRAVELLER_KNOWN = ['tr/1', 'tr/0']` | match |
| Profile bounds | `maxSteps 512`, `maxBytes 524288`, `onExpire 'refuse'`, per version | same, per version, `Object.freeze`d | match |
| Address generation | `ADDRESS_VERSION = 2`, printed as `av: 2` | **no such field** | gap |
| Signer set | `signers`, sorted, folded into the address | **no such field** | gap |
| Lane address | ids or names per level, parentage enforced, ambiguity refused | door takes ids positionally | narrower |
| Delivery | the bus has no turn | `midstream`, labelled an interpretation | stands |

### What the two gaps cost

**1. `av` and the signer set.** Vant's address is
`sha256(canonical({ av, tr, slots, steps, policy?, signers? }))` over the
canonical encoder, with `signers` sorted so a re-encode cannot re-address a
packet. bridgestruct carries `tr`, slots and steps, and stops there. So:

- a Vant packet that arrives through bridgestruct can be carried, but its
  address cannot be re-derived, so it cannot be checked;
- a bridgestruct-minted packet is not addressable by Vant at all.

The door publishes `av` in its contract for exactly this reason: the value is
read from the module that owns it, never guessed by a second implementation.

**2. Name resolution and parentage.** `resolveLanePath` accepts a name or an id
per level, refuses a name that matches two lanes (`E_LANE_AMBIGUOUS`), and
refuses a lane that is not under the level named above it (`E_LANE_MISMATCH`):
a lane path is a path, not a list. The door filters assignments on their raw
fields, so it takes ids and checks no parentage. A caller holding names resolves
them with `resolveLanePath` first — which is what the adapter already does.

## What shipped on the Vant side

PR `dhaupin/vant#881`, branch `feat/bridges-door-axolotl`, base **`axolotl`**.
Vant's cadence gate takes work PRs into `axolotl` and `main` takes a promotion
only, so the branch is cut from `axolotl` rather than from `main`.

`lib/bridges.js` serves the same door this library serves from `src/srv/vant.ts`:

| Route | Permission | Backed by |
|---|---|---|
| `GET /bridges` | `lane:list` | `teams.listAssignments` + the contract |
| `GET /bridges/capabilities` | `lane:read` | the contract alone |
| `GET /bridges/<lane>` | `lane:status` | assignments under the address |
| `GET /bridges/<lane>/read` | `lane:read` | `msg.messages` |
| `POST /bridges/<lane>/send` | `lane:send` | `msg.create` + `msg.post` |
| `POST /bridges/<lane>/start` | `lane:start` | `agents.spawn` + `teams.assign` |

Four decisions worth keeping:

- **It is a branch in the chain, not a `Server.Router` route.** The router
  branch runs before `/brain`, `/mcp` and `/islands`; registering one route
  would shadow those answers. The door is consulted by name, so it also
  inherits VAF, QoS, `x-api-key` and escrow instead of re-deriving them.
- **The contract is read, never restated.** `tr/1`, `av: 2` and the profile
  bounds come from `lib/traveler.js`; the door adds only the lane shape.
- **The address has two encodings, one parser.** The value form is
  `org|dept|team|role|agent`; VAF refuses a literal `|` in a URL (and decodes
  `%7C` back before it looks), so a path carries the same segments separated by
  `/`, parsed by the same bounds.
- **The capability verdict is the house gate** (`gate.checkCapability`), not
  `sandbox.can`: the static floor would refuse a stock install that every
  module below the door serves. The door asks only where the module below does
  not — `msg.post` gates its own `canWrite`, `agents.spawn` its own `canSpawn`.

## What this round does not claim

- The Vant PR is **unmerged**. Nothing in this library depends on it yet, and
  the docs say so.
- The door takes **ids**, not names (gap 2 above).
- `midstream` is unchanged: still an interpretation, still labelled.
- Vant has **no role-permission vocabulary** for `lane:*`. The door publishes
  the five names in its contract; enforcement is Vant's sandbox and the chain.
  A role-level gate is round 10 work on Vant's side, not something a door can
  invent on the reading side.

## Verification

On `origin/axolotl` with the branch applied:

- `node tests/bridges-door.test.js` — 18/18: address bounds (an empty segment
  named by index and kind, a sixth segment refused, round-trip), the contract
  matching `lib/traveler.js` field for field, the roster, a send that creates
  its channel once and lands in the transcript, a `start` refused by `canSpawn`
  naming its fix, escrow charging writes and not reads, `/mcp` and `/islands`
  unshadowed, a registered router route still answering.
- `tests/server.test.js` 16/16; `tests/audit-lib-net.test.js` 38/38;
  `node scripts/check-changelog-parity.js` PASS.
- `audit-dev` is red on the PR for a dev-toolchain advisory. The branch changes
  no dependency file (`git diff --stat origin/axolotl...HEAD -- package*.json
  bun.lock` is empty), so it cannot be this diff's.

## Next

1. Merge vant#881 once its sweep is green, then read `/bridges/capabilities`
   from the HTTP connector instead of hard-coding the traveller row.
2. Model the address in this library: `{ av, tr, digest }` with `signers` as
   content, so a Vant packet can be verified rather than only carried.
3. Decide whether the door should resolve names (port `findOne`/`under`) or
   keep taking ids and leave resolution to `resolveLanePath`.
