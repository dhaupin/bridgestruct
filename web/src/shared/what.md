---
title: What it is
description: The parts: the bridge shape and what an adapter declares, the traveller as the one packet, the four layers that admit a call, the plan before every action, and pipestruct as the policy engine.
---

bridgestruct is a wire. One call goes out as a traveller, is admitted before it runs, and comes back with a receipt naming the lane, the roles and the repository that let it through. The same call can be run as a full enterprise, with an org, roles, teams, agents and leases in front of it, on the same API. These are the parts.

## The bridge shape

Six verbs, the same names on every service: `list`, `read`, `status`, `send`, `start` and `subscribe`, with `delegate` for children. An adapter declares what it can do, and the caller reads the declaration rather than guessing:

| Declared | Values | What it answers |
| --- | --- | --- |
| `capabilities` | `list`, `read`, `send`, `start`, `status` | which verbs this service implements |
| `inbound` | `poll`, `webhook`, `none` | how new messages arrive |
| `delivery` | `midstream`, `queued`, `none` | whether text lands inside the running turn or waits for its end |
| `subagents` | `native`, `pool`, `none` | who launches a child |
| `implemented` | `true`, `false` | whether an adapter exists or the slot only declares behaviour |

A declared-but-unavailable capability is allowed, and the refusal names it. `whenBusy` is the caller's choice per send (`queue`, `inject`, `error`, `wait`), and the default is `queue`.

## The packet is the traveller

The message is Vant's traveller, not a bridgestruct shape. It is version-tagged (`tr/1`), its bounds are frozen and looked up rather than trusted from the sender (512 steps, 524288 bytes, `refuse` on expiry), the packet has one owner for life, and a lease decides which holder may move it now. A second claimant is refused while the first lease is live; an expired lease can be taken, so a crashed holder does not strand the work.

`describeTraveller` renders the line a person reads and a log keeps: the version, the team it was sent for, the holder, the time.

## The four layers that admit a call

`poolAdmits` answers before anything is sent, and a refusal names every layer that was missing rather than the first one that failed:

```typescript
import { getBridge, lanePolicyFrom, poolAdmits, poolReceipt } from 'bridgestruct';

const lane = getBridge('vant');
const decision = poolAdmits({
  tree,                                  // Vant's orgchart, as Vant stores it
  lane: { org: 'org_1', dept: 'dept_1', team: 'team_1' },
  roleId: 'role_2',
  policy: lanePolicyFrom(tree),
  permission: 'lane:send',
  repository: 'dhaupin/bridgestruct',
  busy: false,
});
if (!decision.ok) throw new Error(decision.reason);   // decision.missing names the layers
```

## A plan before every action

Every action that changes something is planned first and committed second, and both paths walk the same checkpoints from the same function: `input`, `service`, `capability`, `grant`, `traveller`, `lease`, `lane`, `pool`, `budget`. A refusal stops the walk and names one code from the closed registry in `PLAN_REFUSALS`, keeping the layer below in `cause`.

A plan touches nothing: no request, no file, no ledger row, no lock. It asks the gate for a verdict and never for a key, so a broker-backed gate can plan a call it would refuse. `run()` plans again from the action instead of accepting a plan as an argument, so a stale plan cannot be replayed as permission after the world moved. There is no second implementation of the checkpoints, which is why a dry run cannot describe a call the commit does not make.

`send`, `start` and `delegate` all plan. `cancel` does not: there is no id to plan against until the child exists.

## The receipt and the ledger

A commit leaves a receipt: the outcome (`sent`, `started`, `delegated`, `refused`, `failed`, `cancelled`), the delivery mode, the traveller, the layers that admitted it, and never a key. `createFileLedger` appends one JSON line per attempt to `receipts.jsonl` beside `keys.json`.

The same action twice is one commit: the second call finds the completed row, sends nothing, and returns the original result. A failure is not a completed row, so a retry is allowed, and a resend after a recorded-but-unstarted text is exempt from the dedupe, rate and budget gates for up to three tries, each try recording its case.

## The policy engine is pipestruct

A write falls into four classes (`read`, `serial`, `coalescible`, `squashable`), an unrecognised write is always serial, and four levers bound it: budget, coalesce, squash, pace. Packs decide and the strictest pack wins, refusals are registered codes, tiers never widen without a grant, and the ledger survives the process that wrote it. That is pipestruct, and bridgestruct does not build a second one.

The seam is `CapabilityGate` in `src/gate.ts`: `keyFor` is the one place a key is handed out, so a broker-backed gate can hold the credential, run the policy and return a key or a refusal without an adapter changing. In 1.0.1 the gate is local; the engine is pipestruct's job and the mapping from bridge verb to write class is written down, not guessed.

## The router

`bridgestruct route <from> <from-id> <to> <to-id>` carries work between two services: a task started on one lane, followed on another. A hop writes a receipt naming where it came from, where it went, why (a limit, a capability, a failure) and what it carried. A traveller that has already been seen is not forwarded twice.

## What ships in 1.0.1

| Part | State |
| --- | --- |
| the bridge shape and the capability declaration | shipped |
| the in-process adapter, and its live calls | shipped |
| the traveller, the lease and the bounds | shipped |
| the four admitting layers and `poolReceipt` | shipped |
| the plan, the checkpoints, the ledger and dedupe | shipped |
| the router and hop receipts | shipped |
| the CLI and `--dry-run` on every verb | shipped |
| the policy seam (`CapabilityGate`) | shipped; the engine is pipestruct's, planned |
| Freebuff and Kilo Cloud adapters | slots only |
| webhook inbound | not yet; `src/services/inbound.ts` is the seam |

The full surface with example output is in [the docs](https://docs.creadev.org/bridgestruct/), and the decisions behind the planned parts are in the [PRD](https://github.com/dhaupin/bridgestruct/blob/main/labs/prd-bridgestruct-part2.md).
