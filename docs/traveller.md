---
permalink: traveller/
layout: default
title: Travellers
description: A traveller is Vant's tr/1 packet - a version tag, a canonical owner line, a policy that may only tighten, and one holder at a time.
nav_order: 10
---

# Travellers

**What this page describes.** `src/services/traveller.ts`: the packet, the frozen
profile table, the bounds check, the one-holder lease and the codes each refusal
uses. The traveller is Vant's object, not a bridgestruct invention, and the schema
version says so.

## The packet

A traveller is the envelope a task crosses a boundary in. This library models the
four properties that decide whether a packet may move at all:

```ts
interface TravellerPacket {
  readonly tr: string;                                  // 'tr/1'
  readonly owner: string;                               // 'team:qa', 'agent:7'
  readonly slots: Readonly<Record<string, unknown>>;    // what it carries
  readonly policy?: TravellerPolicy;                    // may only tighten
}
```

`slots` is the payload and this module does not interpret it. Everything else is
graded.

## The version picks the row

`TRAVELLER_VERSION` is `tr/1`, and `TRAVELLER_KNOWN` is `tr/1` and `tr/0`. The
bounds are a lookup, never a guess:

```ts
TRAVELLER_PROFILES = {
  'tr/1': { maxSteps: 512, maxBytes: 524_288, onExpire: 'refuse' },
  'tr/0': { maxSteps: 512, maxBytes: 524_288, onExpire: 'refuse' },
}
```

A version with no row refuses with `E_TRAVELER_PROFILE` rather than being graded
under `tr/1`'s numbers. Grading a packet under another generation's limits is an
upgrade performed as a silent renegotiation.

The numbers are copied from Vant's own `PROFILES` table and frozen here for the
same reason Vant keeps one: reading a bound should be a lookup, and a future
divergence should have one home.

## The owner is a scope line

`owner` is `org:`, `dept:`, `team:` or `agent:` followed by an id, and
`assertOwnerLine` refuses anything else with `E_TRAVELER_SHAPE`. A free-form owner
would make the scope check meaningless: the packet is scoped to one place in the
orgchart, and the lease is checked against that same line.

## A carried policy may only tighten

`travellerPolicyOf(packet, now)` answers the policy a packet actually runs under.
Each field may narrow the row and never widen it:

| Field | Rule | Refusal |
| --- | --- | --- |
| `maxSteps` | positive integer, at most the row's | `E_TRAVELER_POLICY` |
| `maxBytes` | positive integer, at most the row's | `E_TRAVELER_POLICY` |
| `deadline` | future epoch ms, or `null` for none | `E_TRAVELER_EXPIRED` when it has passed |
| `onExpire` | `refuse`, the only implemented value | `E_TRAVELER_POLICY` |

A packet with no policy answers with the row's values and `defaults: true`, so a
caller can tell "no policy was carried" from "a policy was carried and happened to
match". A deadline is an absolute stamp rather than a duration, so it survives a
restart and a re-send.

`checkTravellerBounds(packet, steps, bytes, now)` is the hop check: a hop that
would land past the step ceiling refuses with `E_TRAVELER_STEP`, one past the byte
ceiling with `E_TRAVELER_POLICY`.

## One owner, one holder

```ts
claimTraveller(current, { packet, holder, now, ttlMs });  // LEASE_TTL_MS is one hour
```

A packet has one owner for life, and at most one holder may move it at a time:

- a second holder while the first's lease is live refuses with `E_TRAVELER_LEASE`,
  naming the holder and the expiry;
- the same holder re-claiming refreshes the lease;
- a lease whose `expiresAt` has passed can be taken, because a crashed holder would
  otherwise strand the packet forever;
- a lease whose owner disagrees with the packet's owner refuses with
  `E_TRAVELER_SHAPE`: one packet, one owner.

## The label a receipt carries

`describeTraveller(packet, lease)` renders the packet for a message and for a
receipt: `tr/1 team:qa@agent-7`. `poolReceipt` takes it as `traveller`, so a pooled
answer names the packet that carried the task, the lane and roles that admitted it,
and the repository it ran in. An answer without those is an answer from nowhere.

## What this module does not model

Vant's own `lib/traveler.js` carries more than this packet does, and the gaps are
named rather than papered over:

- **The address.** Vant's traveller has a `from` and a `to` with an `av: 2` address
  generation and a folded signer set. There is no counterpart here: this library
  carries one owner line, and the pool's lane path is the nearest thing to an
  address.
- **The ledger.** Vant records each hop. This module does not, so a packet's history
  is the caller's to keep; the receipt is what survives a call.
- **`land`.** Vant has a landing step. Here a hop is `send`, and what comes back is
  the adapter's own result.

The cross-reference, including the two places Vant's resolver refuses more than this
door does, is in `labs/reports/T9_BRIDGESTRUCT_VANT_DOOR.md`. The orgchart side of a
lane is in [Vant lanes]({{ '/vant-lane/' | relative_url }}); the door and the pool
are in [Vant integration]({{ '/vant-integration/' | relative_url }}).
