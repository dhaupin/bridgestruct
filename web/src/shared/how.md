---
title: How to put it to work
description: Install and key it, make one call with a receipt, plan before anything that spends, add the org only when you need it, and put policy where it belongs.
---

Four steps get you from nothing to a call that leaves a receipt. Two more add the enterprise layer around the same call.

## 1. Install it and give it a key

```bash
npm install bridgestruct
export BRIDGESTRUCT_OPENHANDS_KEY=...      # or leave it out and use keys.json
npx bridgestruct services
```

The key is looked up in three places, in order: the environment (`BRIDGESTRUCT_<SERVICE>_KEY`), `~/.config/bridgestruct/keys.json`, and nothing else. A missing key is a refusal with the name of both places, not a crash. `bridgestruct services` prints the four service names, which are implemented, and what each one declares.

## 2. Make one call

```bash
npx bridgestruct openhands list 10
npx bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the failing test suite"
```

`send` adds to a conversation that exists; `start` creates one, so it is for new work only. Both print what happened and how it was delivered, and both leave a receipt in `receipts.jsonl` beside `keys.json`. Send the same words twice and the second call prints `already sent as <id>: nothing was sent again`, because one action taken twice is one commit.

`status` tells you whether the agent is idle or working, and `follow` prints messages as they arrive until you stop it.

## 3. Plan before anything that spends

Every verb takes `--dry-run`, which prints the plan as JSON and changes nothing: no request, no file, no ledger row.

```bash
npx bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the tests" --dry-run
npx bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the tests" --dry-run --budget=5 --spent=5
```

The second line is a refusal you can see before it costs anything:

```json
{ "verdict": "refuse", "refusal": { "code": "E_BUDGET", "checkpoint": "budget" } }
```

In code the same two doors are `actions.plan(action)` and `actions.run(action)`. The plan names every checkpoint it walked, the estimate it would spend, the cost against the limit, and the grant it would use - never the key. `run()` plans again from the action, so a plan made ten minutes ago cannot be replayed as permission.

A flag a verb does not take is a usage error, so a mistyped `--dryrun` cannot commit the send it was meant to hold back. That is deliberate: a safety switch that fails open is not a safety switch.

## 4. Add the enterprise layer when a call needs an org

Nothing in steps 1 to 3 needs a tree, a role or a lane. When a call does need them, the four admitting layers answer in one place:

```typescript
const decision = poolAdmits({ tree, lane, roleId, policy, permission: 'lane:send', repository, busy });
if (!decision.ok) throw new Error(decision.reason);   // decision.missing names what was absent
```

A refusal lists every layer that was missing, so the fix is the whole list rather than a loop of one-at-a-time retries. The receipt you get back names the lane, the roles and the repository, which is the difference between an answer and an answer from somewhere.

## 5. Route work between two services

```bash
npx bridgestruct route openhands 880023951d16497a9b91d1dc39643d7b vant conv_42 --once
```

`--once` runs a single pass and exits, which is what a cron job or a test wants. Without it the router keeps following. Each hop writes a receipt saying where it came from, where it went, why, and what it carried, and a traveller that has already been forwarded is not forwarded again.

## 6. Put policy where it belongs

The gate is the one place a key is handed out (`CapabilityGate.keyFor` in `src/gate.ts`). While the built-in gate is local, policy is whatever your process says. When you want refusals to survive a restart and apply to every caller, a broker-backed gate hands the decision to pipestruct and returns a key or a registered refusal, and no adapter changes.

## Before you rely on it

Run a dry run against your own service and read the plan: the checkpoints it walked, the estimate, and the refusal codes. Then commit one call and read the receipt. If either surprises you, it is cheaper to find out now than after a lane has spent a workspace.

Two limits worth knowing before you plan around them: two of the four services are slots with no adapter, and there are no webhook receivers yet, so inbound is poll. [What it is](/what/) has the full table, and [why a wire](/why/) says what the shape buys.
