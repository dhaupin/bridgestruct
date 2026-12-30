---
permalink: discussions/announcing-v0.2.0/
layout: default
title: "Announcing bridgestruct v0.2.0"
description: "Two-way bridges: one message shape, cursor reads, subscribe, an outbox, a router with a loop guard, and a capability gate that keeps an empty slot's key out of the process."
version: 0.2.0
date: 2026-12-30
---

# Announcing bridgestruct v0.2.0

0.1.0 could list, read, send and start. 0.2.0 makes the bridge two-way: reads
after a cursor, a subscription that remembers where it was, and a router that
carries a conversation from one service into another without echoing its own
words back.

## One shape

Every adapter now returns the same message: `service`, `conversationId`, `id`,
`role`, `text`, `kind`, `timestamp`, and the service's own payload under `raw`.
`kind` is `message`, `action` or `final`, so a caller can tell a tool call from
an answer without learning one service's event names.

`send` returns the message it stored. A caller no longer has to read back to
find out what its own message looked like.

## Reads after a cursor

`read(id, { cursor })` returns only what arrived after the cursor, plus `cursor`
and `hasMore`. A message id resolves to that message's timestamp and the cursor
message itself is dropped; an ISO timestamp reads strictly after.

For OpenHands that meant real paging rather than "the newest page": the events
endpoint is asked for `timestamp__gte` and walked with `page_id=<next_page_id>`
until the page budget or the message limit is reached.

## Subscribe

`subscribe(id, onMessage, options)` polls with a cursor, persists it through an
injectable `MessageStore`, backs off on failure, and clears its timer on
`close()`. With no cursor it records a baseline instead of replaying history,
which is the difference between a subscription and a flood.

## Outbox and router

`send` records what it delivered in an outbox, and `createRouter({ bridges })`
forwards new messages between any two bridges. Three things stop a loop: only
agent output is forwarded by default, a source message is forwarded once per
process, and text already delivered is not delivered again. `start` records a
baseline before it forwards anything.

## A key leaves only for a declared capability

`CapabilityGate.keyFor(service, capability)` releases a key only when the bridge
declares that capability. An adapter that declares nothing never has its key
read, which is what makes the empty slots safe: Freebuff, Vant and Kilo Cloud
are declared, report `implemented: false`, and refuse by name.

## The CLI

`follow` tails a conversation with a cursor, `route` forwards between two
services, and `route --once` forwards what is there and exits. `services` now
reports each adapter's inbound path as well as its capabilities.

## What is verified, and what is not

Every adapter call in the tests runs against a mocked `fetch`. The OpenHands
endpoints were read from `openapi.json` on 2026-12-30; no test calls the live
API, and no test needs a key.

## The receipt

76 tests, `npm run lint`, `npm run typecheck` and `npm run build` pass on the
tagged commit. The changelog entry for 0.2.0 carries the full list.
