---
title: Why a wire
description: Three services can run the same task in the same repository and none of them says what happened the same way. What that costs, and why one packet with adapters behind it is the answer.
---

Ask three coding-agent services to run the same task in the same repository. Each one accepts it, and each one answers in a shape only it speaks: a conversation id here, a run id there, a status word that means something slightly different in all three. Nothing that mattered to you changed between them. The brief was the same, the repository was the same, the policy it runs under was the same, and the receipt a person needs afterwards was the same.

So there are two ways to hold that. One private dialect per service, kept in step with every provider's changes forever. Or one packet, with the adapters behind it. bridgestruct is the second, and this page says what that buys and what it costs.

## What a dialect per service costs

**Policy lands in N places.** Which service may be called, by whom, with what budget, and when a lane is allowed to open a workspace are the questions an org asks about every call. Written once per adapter, they are four slightly different answers that nobody can compare.

**Receipts stop comparing.** One service returns "finished", another "completed", a third a bare result with no state at all. A month later, "how many tasks finished on time" is not one query, it is three, and the numbers disagree on the edges.

**Drift arrives with every provider release.** A field is renamed, a delivery mode changes, a capability that was native becomes a pool child. With N dialects that is N migrations, each discovered in production.

**An agent invents the mapping again.** Asked to send a task to a service it last used three weeks ago, an agent writes a plausible client from memory. It is close to right, which is worse than wrong: it runs, it costs money, and it disagrees with the sibling integration on the details that matter.

## One shape, adapters underneath

The bridge shape is the same set of verbs for every service: `list`, `read`, `status`, `send`, `start` and `follow`, with `delegate` for children. An adapter declares its reach - which verbs it implements, how messages arrive (`inbound`), whether it takes text while a turn is running (`delivery`), whether it can run a child natively (`subagents`) - and the caller reads that declaration instead of guessing. A declared-but-unavailable capability is allowed and refusals name it. Nothing is claimed that a live call has not verified.

The CLI is that shape with a service name in front of it, so the same six verbs are a script a person can run:

```bash
bridgestruct services
bridgestruct openhands list 10
bridgestruct openhands send 880023951d16497a9b91d1dc39643d7b "run the failing test suite"
```

## Why the vocabulary is borrowed

The packet is Vant's traveller: version-tagged `tr/1`, bounded at 512 steps and 524288 bytes, frozen bounds looked up rather than trusted from the sender, one owner for the packet's life and a lease deciding who may move it now, an unknown version refused with a code instead of guessed at. The policy words are pipestruct's: a write falls into four classes, four levers bound it, the strictest pack wins, a refusal is a registered code, and the ledger is durable.

A private dialect would have to re-earn all of that. So bridgestruct speaks those words instead of inventing siblings: `org`, `role`, `team` and `agent` are Vant's fields, the traveller is the message, and the policy engine is pipestruct's.

## Why one call and an enterprise are one system

The same call has to be legible two ways: to one developer sending one message, and to an org that needs to know which role sent it, which team it ran for and which tree it touched. Written as two products, the small one grows into the big one by accident and the big one can never be tested by the small one. Here they are the same four layers, and a caller who only ever makes one call never meets the rest: `getBridge('openhands')` and `send` work with no tree, no policy and no lane.

## What it refuses to do

- **It does not claim a capability a live call has not verified.** Two of the four services are slots with declared behaviour and no adapter behind them, and they say so.
- **It does not build a second policy engine.** The seam ships and pipestruct is the engine; routing every bridge call through its pipe model is a design step, not a drop-in.
- **It does not hide the crash window.** A process that dies between the provider call and the ledger append can send twice, and the ledger records it rather than pretending the window does not exist.
- **It has no webhook receivers yet.** Inbound is poll, and `src/services/inbound.ts` is the seam where a webhook lands.

## Where to read next

[What it is](/what/) names the parts and what ships. [How to put it to work](/how/) is the shortest path from install to a receipt you can trust.
