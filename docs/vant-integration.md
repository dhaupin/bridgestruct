---
permalink: vant-integration/
layout: default
title: Vant integration
description: Two connectors, one door, and a pool gate - how bridgestruct sits inside Vant and how it reaches one from outside.
nav_order: 11
---

# Vant integration

**What this page describes.** The two Vant connectors (`src/connectors/vant.ts` in-process, `src/connectors/vant-http.ts` over `POST /call`), the adapter (`src/adapters/vant.ts`), the door at `src/srv/vant.ts`, and the pool gate in `src/services/vant-pool.ts`. Each one exists because Vant's own shape demanded it.

## Inside Vant: the in-process connector

When bridgestruct runs inside a Vant process, the orgchart, the lanes, the memory and the bus are already there. The connector calls them directly, and the orgchart has no HTTP door at all, so this is the only way to read the tree.

Two rules:

1. **The sandbox decides, before the call.** `lib/sandbox.js` denies by default. A withheld capability refuses with `E_SANDBOX` naming the capability and Vant's own fix (`vant org grant`, in the SAME process), and no write half-happens.
2. **Vant's own code comes back.** When Vant refuses anyway, its code survives: the message bus says `CAPABILITY_NOT_ALLOWED`, the orgchart says `E_SANDBOX` for the same class of refusal, and normalising them would hide which door refused.

The lane tree is built from Vant's parent fields as they are, and an agent with no team placement is left out rather than guessed into the org.

## Outside Vant: the HTTP connector

Vant's server exposes four things: `GET /health`, `POST /call` with `{tool, args}`, a retired `GET /tools` (410), and the `GET /mcp` / `GET /islands` status aliases. So the connector is a thin door onto `/call` and nothing else.

Its door is tiered, and that decides what a bridge can promise:

- `core` is exposed on a fresh install: `brain_read`, `brain_list`, `vant_health`, `vant_sandbox_status`.
- `extended` is opt-in per brain: `agent_list`, `msg_send`, `msg_list`, `event_tail`.
- `admin` needs an explicit enable AND grant: `agent_spawn`, `agent_kill`.

A call outside the surface answers exactly as an unknown tool, by design. The connector says it cannot tell "not exposed" from "does not exist" instead of guessing. Over HTTP, a lane is an agent: the tree comes from the in-process connector or not at all.

A non-2xx keeps its status, so a router can park and retry it; a `{error, code}` on a 2xx keeps Vant's code.

## The adapter: one lane is one conversation

`list` is the lane's agents, `status` is one agent's state, `send` is a message on its channel. The scope is `BRIDGESTRUCT_VANT_LANE`, an orgchart path of names or ids, and a bridge with no lane refuses rather than guessing the org.

Two declarations are worth reading twice:

- **`delivery: 'midstream'`, and the outcome is `delivered`.** Vant's bus has no
  turn: a send is appended to the channel and published to its subscribers at
  once. Reporting `queued` would claim a boundary that does not exist.
  `whenBusy: 'error'` is still honoured against the state Vant reports, because
  that is the caller saying "do not send if this agent is working".

  This one is an **interpretation, not a verified lookup.** Vant documents no
  delivery contract at all - there is no word for "mid-turn" in its bus - so
  `midstream` is this library reading Vant's code and choosing the word whose
  operative property holds (the agent sees the message now) while knowing the
  turn it names does not exist. The other candidates were worse, not safer:
  `queued` would assert a queue Vant does not have, and `none` would deny a
  contract that is in fact verified by reading `lib/msg.js`. A caller who needs
  a promise rather than a reading should treat `midstream` here as "delivered on
  publish" and nothing more.
- **`subagents: 'native'`, with the worktree refused by name.** Vant's `agents.spawn` takes a `parent` and mints the child's capabilities as parent ∩ request, so the attenuation is Vant's own. It has no worktree, so `isolation: 'worktree'` refuses instead of running shared - isolation is native-only and never implied.

## The door at `srv/vant/`

Six routes, each an existing bridge call:

| Route | Permission |
| --- | --- |
| `GET /capabilities` | `lane:read` |
| `GET /bridges` | `lane:list` |
| `GET /bridges/:lane` | `lane:status` |
| `GET /bridges/:lane/read` | `lane:read` |
| `POST /bridges/:lane/send` | `lane:send` |
| `POST /bridges/:lane/start` | `lane:start` |

Authentication is Vant's, in both shapes it issues: the shared `x-api-key` (every valid key is admin - Vant's own single-key semantics, not a grading this door invents), and a session bearer verified by Vant's `Auth.validateToken`. A session is then checked against the lane policy, deny by default: a token that proves who you are says nothing about what you may do.

The handler is a plain function over a request object, so it mounts on any HTTP server and is tested without one.

## The pool from inside Vant

A Vant team is a real roster, and the pool is a set of conversations that can take work, so from inside Vant they are one list - each entry labelled `source: 'lane'` or `source: 'pool'`. Authority stays split:

- Vant's tree and roles decide **who** and **whether**;
- our repository scope and busy guard decide **where** and **when**.

`poolAdmits` needs all four layers - `lane`, `role`, `repo`, `busy` - and names every missing one in one refusal. An unknown busy state blocks: `null` is not `idle`. A pooled result comes back as a receipt carrying the lane, roles and repository that admitted it, because an answer without them is an answer from nowhere. When the task arrived in a traveller, the receipt carries its label too (`traveller: 'tr/1 team:qa@agent-7'`), so the answer names the packet it came in as well as the layers that let it through.

## The door Vant can serve

This library serves a lane door from `src/srv/vant.ts`. Vant can serve the same
door from its own server, and that change landed in
[`dhaupin/vant#881`](https://github.com/dhaupin/vant/pull/881) - **merged into
Vant's `axolotl` line on 2026-12-31, so an install tracking that line serves the
door today; a published release that carries it is still pending.** The
in-process connector keeps its authority, and the HTTP connector gains a
contract to read instead of a row to hard-code.

What the door publishes:

| Route | What it answers |
|---|---|
| `GET /bridges` | the orgchart roster, plus the shared contract |
| `GET /bridges/capabilities` | the contract alone |
| `GET /bridges/<lane>` | one lane: members, roles, live state |
| `GET /bridges/<lane>/read` | the lane's transcript |
| `POST /bridges/<lane>/send` | a message into the lane's channel |
| `POST /bridges/<lane>/start` | an agent in the lane (needs `canSpawn`) |

The contract is the part worth reading: Vant publishes `tr/1` with `av: 2` and
the frozen profile bounds (`maxSteps 512`, `maxBytes 524288`, `onExpire
refuse`) **from `lib/traveler.js`**, so a reader gets the same numbers the
envelope is verified with. Two differences from this library's door, both
deliberate and both named there:

- `GET /capabilities` is `GET /bridges/capabilities` in Vant, because Vant's
  root namespace is its own (`/health`, `/mcp`, `/islands`, `/call`) and a lane
  door does not get to add a root name. `capabilities` is therefore a reserved
  first segment.
- A lane in a URL is `/org/dept/team/role/agent`, not one segment. VAF refuses
  a literal `|` in a URL, so the value form and the path form are two encodings
  of one address, parsed by the same bounds.

A `start` is admitted in two steps, and the split is deliberate: the door asks
Vant's house capability gate (`gate.checkCapability`), and the module below it
enforces its own floor - `msg.post` its `canWrite`, `agents.spawn` its
`canSpawn`. The door does not re-run the static sandbox floor, because that
floor would refuse a stock install every module below the door serves; a
refusal still names its fix, so a `start` blocked by `canSpawn` says which
grant is missing rather than failing quietly.

The door takes **ids**, not names: it filters assignments on their raw fields
and checks no parentage. `resolveLanePath` is still the resolver - it
accepts a name or an id, refuses an ambiguous name and refuses a lane that is
not under the level named above it. A caller holding names resolves first.

## Writes over the door

When `BRIDGESTRUCT_VANT_BASE` names Vant's HTTP base URL, the adapter routes its two write calls through the door:

- `send` reads the roster from `GET /bridges`, then posts `{text, author}` to `POST /bridges/<lane>/send`.
- `start` posts `{name}` to `POST /bridges/<lane>/start`, then sends the first message to the new agent through the door.

The key comes from the capability gate (`BRIDGESTRUCT_VANT_KEY`, or `"vant"` in `keys.json`) for the `send` or `start` capability, and goes in the `x-api-key` header. Door errors keep Vant's code, including `429 ESCROW_DENIED` for a spent budget, and the key is redacted from error text.

Reads (`list`, `read`, `status`) stay in-process. With no base URL, writes stay in-process too, so a withheld `canWrite` still refuses with `E_SANDBOX`. There is no silent fallback from one path to the other. The lane scope rule still applies on both paths: a bridge with no `BRIDGESTRUCT_VANT_LANE` refuses.

## What to configure

```sh
BRIDGESTRUCT_VANT_LANE="Acme Corp/Engineering/Frontend"   # the lane scope
BRIDGESTRUCT_VANT_CHANNEL=lane                            # channel prefix, default `lane`
BRIDGESTRUCT_VANT_BASE=http://127.0.0.1:3456             # Vant HTTP base for /bridges writes
BRIDGESTRUCT_VANT_KEY=...                                 # x-api-key for the door (gate-released)
```

In-process reads need no key: the sandbox is the authority, and `getBridge('vant')` never asks the gate for a key until a write goes over the door.
