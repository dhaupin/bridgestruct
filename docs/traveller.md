---
permalink: traveller/
layout: default
title: Travellers
description: A traveller is Vant's own packet type - a schema-versioned envelope, a folded address, a lease, and a ledger.
nav_order: 10
---

# Travellers

**What this page describes.** The traveller model in `src/services/traveller.ts`: the `tr/1` envelope, the folded address, the lease and the ledger, and the error codes each refusal uses. It is Vant's packet, not a bridgestruct invention, and the schema version says so.

## The envelope

A traveller is a message that knows where it has been.

```ts
interface Traveller {
  readonly tr: typeof TRAVEL_VERSION;   // 'tr/1'
  readonly id: string;
  readonly from: TravellerAddress;
  readonly to: TravellerAddress;
  readonly body: string;
  readonly ledger: readonly LedgerEntry[];
  readonly lease?: Lease;
}
```

`TRAVEL_VERSION` is `tr/1`. A traveller from another schema is refused with `E_TRAVELLER_SCHEMA` rather than coerced: a packet whose fields mean something else is not a packet this code can read.

## The address folds its signers

Vant's address carries a lane path and the agents that signed for it. `ADDRESS_VERSION` is `v2`, and its one rule is that signers fold:

```ts
interface TravellerAddress {
  readonly av: typeof ADDRESS_VERSION;  // 'v2'
  readonly lane: LanePath;
  readonly signers: readonly string[];  // folded, in order, no duplicates
}
```

Two signatures from the same agent are one signature. That matters because a traveller's address is compared, not just displayed: a folded address compares equal to the same address built by another route, and an unfolded one does not.

An address that does not fold is refused with `E_TRAVELLER_ADDRESS`.

## The lease

A lease says how long the packet may sit before it is stale. `LEASE_TTL` is the window; a traveller past it is refused with `E_TRAVELLER_EXPIRED` and not silently re-leased, because an expired instruction is an instruction about a world that has moved.

## The ledger

The ledger is the packet's history: each hop records who held it, when, and what they did. It is append-only by construction - `record` returns a new traveller - and a ledger that disagrees with the envelope (an entry signed by an address the envelope does not name) is refused with `E_TRAVELLER_LEDGER`.

## Landing

`land` is where a traveller stops travelling: the packet arrives at a lane, the ledger closes, and the result is what the pool hands back. A landed traveller keeps its ledger, so the receipt can name the hops that produced the answer.

## Why this is a separate type

A traveller is not a `BridgeMessage`. A message is one turn's text; a traveller is a task that crosses services, carries its own history, and can be refused for being stale. Modelling it as a message with extra fields would have made every one of those refusals look like a delivery failure.
