---
permalink: discussions/announcing-v0.9.0/
layout: default
title: "Announcing bridgestruct v0.9.0"
description: "The first cut that goes to a registry: the two-way bridge contract, an idle agent that a send waits for, and a delivery capability that says whether a message landed, queued or was refused."
version: 0.9.0
date: 2026-12-30
---

# Announcing bridgestruct v0.9.0

0.9.0 is the first version a registry carries. 0.2.0 was staged on `main` and
never published, so this cut holds everything since 0.1.0: the two-way contract,
the idle design, and the delivery capability. Three things changed in how a
bridge answers, and each one exists because the old answer was ambiguous.

## A send says what happened

`send` used to return `ok: true` and leave the caller to guess. It now returns
`delivery`, one of four words:

| `delivery` | Meaning |
| --- | --- |
| `delivered` | Accepted, and the agent was not mid-turn |
| `queued` | Accepted, and the service will handle it when the turn ends |
| `injected` | Accepted into a turn that was already running |
| `refused` | Nothing was sent; `ok` is `false` and `reason` says why |

Services differ in whether a message can land mid-turn, so each bridge declares
`delivery`: OpenHands is `midstream`, a slot with no verified contract is
`none`. The caller picks the policy, `queue` by default, with
`send(id, text, { whenBusy })`.

`inject` on a service that cannot inject is refused before the request, and the
refusal names the service:

```text
freebuff cannot inject into a running turn: it queues mid-turn messages until
the turn ends. Use whenBusy: 'queue' (the default), which waits for the turn to
end.
```

Never a silent queue. A silent queue is indistinguishable from a delivered
message to the caller that asked for injection, and that is the failure this
release is built to prevent. The router follows the same rule by intent: a task
queues, a short amendment injects, and a long text on an amendment route is
queued because it is a new instruction wearing a correction's clothes.

## An idle agent, and a send that waits

A cloud sandbox stops an idle agent, and a resume takes one to two minutes. The
old `send` returned the moment the POST came back, so a resume window looked
like a dropped message.

`status` now reports both halves: `running` and `idle`. `idle` is `true` when
the agent is stopped and the sandbox is alive, so a send will wake it. It comes
from the service's own `execution_status` and `sandbox_status`, never from a
local quiet timer, because a quiet timer cannot tell a thinking agent from a
stopped sandbox: the first draft of the design had it that way, and the code
corrected the design rather than the other way round.

`send` reads the state first. Against an idle agent it posts, then probes every
`RESUME_POLL_MS` until the agent runs, the state goes terminal, or
`RESUME_TIMEOUT_MS` passes. A timeout is not a failure: the service accepted the
message, so the result is `ok: true, resumed: false`, and the message is in the
outbox either way.

## The timing block is per service

One poll interval does not fit every service, so the numbers moved to the
endpoint: `BRIDGESTRUCT_<SERVICE>_POLL_MS`, `_POLL_MAX_MS`, `_HEARTBEAT_MS`,
`_IDLE_AFTER_MS`, `_RESUME_TIMEOUT_MS` and `_RESUME_POLL_MS`. The process-wide
`POLL_INTERVAL_MS` and `POLL_MAX_INTERVAL_MS` still work as the fallback, and
every default is the value the code already used, so an install that sets
nothing behaves as it did.

A value that is not a number, or is out of range, is now a config error that
names the variable. Silent clamping was the alternative and it was rejected: a
typo that quietly becomes a default survives a deploy.

## The shell

coreforge owns the site and the release lanes. The landing at
bridgestruct.creadev.org and the docs at docs.creadev.org/bridgestruct derive
from one `site.config.js` through `npm run sync`, and the publish lane packs,
the release lane attaches, and `verify` judges both.

## What is verified, and what is not

Every adapter call in the tests runs against a mocked `fetch`, and every wait
runs on an injected clock. The OpenHands endpoints were read from `openapi.json`;
no test calls the live API, and no test needs a key. Freebuff, Vant and Kilo
Cloud remain slots with no endpoints: a guessed endpoint is how a library starts
lying.

## The receipt

105 tests, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`,
`npm run build:site`, `coreforge check` and `coreforge doctor` pass on the
tagged commit. The changelog entry for 0.9.0 carries the full list.
