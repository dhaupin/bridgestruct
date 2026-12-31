---
permalink: discussions/announcing-v1.0.0/
layout: default
title: "Announcing bridgestruct v1.0.0"
description: "The first cut whose installed CLI runs, the cut that names the family it belongs to, and the cut where a dry run and a send are the same code."
version: 1.0.0
date: 2026-12-31
---

# Announcing bridgestruct v1.0.0

1.0.0 is the first version whose installed CLI does anything. `0.9.0` shipped a
`bin` that exited `0` without a word: the entry guard compared `argv[1]` with
`import.meta.url`, and an installed `bin` is a symlink, so the comparison never
matched. That is why this is 1.0.0 and not 0.9.1 - a CLI that silently does
nothing is not a patch away from working, it is a different promise.

It is also the cut that names the family it belongs to: Vant's `tr/1` traveller,
the lane model, the door Vant serves, and the delegation seam.

## A dry run and a send are one implementation

The reason to plan a send is to know what it would do without doing it. The
reason to trust that plan is that the commit runs the same code:

```js
const { plan, run } = createActions({ bridge, gate, ledger })
const first = plan({ kind: 'send', task, text })
first.verdict        // 'allow' | a refusal with a registered code
first.checkpoints    // each gate, in the order the commit will run them
first.estimate       // steps, and the cost they imply
```

`run()` plans again and then commits. It does not accept a plan as a token, so a
plan can go stale and a commit cannot ride a stale one. The refusals are a closed
registry - `E_CAPABILITY`, `E_KEY`, `E_TRAVELLER`, `E_LEASE`, `E_LANE`,
`E_POOL`, `E_BUDGET`, and the rest - and the code of the layer below is kept in
`cause` rather than flattened into a string.

The CLI follows: `--dry-run` on every command, `--budget`/`--spent` on `send` and
`start`, and exit `3` for a refusal. A flag a command does not take is a usage
error, because a mistyped `--dryrun` used to commit the send it was meant to hold
back.

## A delegation is planned like a send

`delegate` spends something a send does not - a child conversation, its sandbox
and its budget - so it answers the same way before it spends anything:

```js
plan({ kind: 'delegate', task, title, policy })
// path: 'native' | 'pool', and whether 'auto' may fall back
// target: the child it would create, or the title it would reuse
// permission: 'lane:spawn'   budget: steps
```

The capability checkpoint follows the path the adapter declares, not the path
the caller hoped for. A service that can do neither refuses with `E_SUBAGENTS`
before a sandbox exists. The plan names the child it would make, and says
`reuse: 'unknown until the pool reads its titles'` rather than guessing, because
reuse is decided by exact title at the pool and two identical titles are
`ambiguous_title` rather than a coin flip.

A committed delegation returns the live handle and leaves a `delegated` receipt.
It is recorded but not replayed: running a task again is usually what the caller
meant, and the pool already decides by title whether a second run reuses the
child.

## What ships

- `bridgestruct <service> send|start|delegate ...`, with `--dry-run` everywhere.
- `createActions({ bridge, gate, ledger })`, `plan`, `run`, `actionKey`,
  `estimateOf`, `receiptFilePath`.
- Receipts: one JSON line per attempt in `receipts.jsonl` beside `keys.json`.
  The same action twice is one commit; a failure stays retryable.
- The published types avoid `NodeJS.*`, so a consumer without `@types/node`
  typechecks.

## What this cut is not

The PRD's own list of what a queue-runner still needs is honest about the gaps:
there is no cursor, so a runner's latency is its poll interval; a run that dies
between the commit and its receipt leaves no row, so a retry can start a second
conversation - the receipt dedupes a repeat, not a crash; and cross-repo
blockers are strings that are accepted and never walked. 1.0.0 ships the seam
and the refusals, not the engine.
