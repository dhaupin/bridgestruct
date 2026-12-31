---

## Part II: planned extensions and decisions

Agreed on 2026-12-30 evening, after the 0.9.0 publish. Everything here sits after the
polish round in the queue; nothing here changes what exists today.

## 14. Repo scope: can vs should

Capability and permission are two separate things.

**Can (adapter declares it).** `repos: "single" | "multiple" | "any"`. OpenHands Cloud can
attach several repos to one conversation, so `any` (or `multiple`). Single-repo
agents are `single`. Unknown providers default to `single` until checked.

**Should (the caller decides, per task).** Every delegation carries a scope:
`{ allow: [repo...], expect: [repo...] }`. Default is narrow: only the repos named
in the brief. A task may be allowed more than it is expected to touch. Touching
a repo outside `allow` is a refused boundary, not a warning.

**Busy guard.** The pool knows which lanes are working in which repo. Before a
task touches a repo another lane is working in, it either waits, targets a
different repo, or is refused with the lane named. Opt out per task only when the
caller says so explicitly.

**Report back.** A result lists the repos the child actually touched. A child that
touched outside `allow` comes back flagged so the caller can refuse or revert.

So an agent that can reach 5 repos still gets a narrow brief unless the caller
asked for more, and "just because it can" never means it should.

## 15. The rest of what bridgestruct still needs before 1.0

### 1. Capability matrix (one table, every adapter fills it)

Each adapter declares, and `bridgestruct capabilities` prints:

| Capability | Values | Meaning |
| --- | --- | --- |
| inbound | poll / webhook / none | how new messages arrive |
| delivery | midstream / queued / none | whether the service accepts text while it works |
| whenBusy | inject / queue / error | the caller's choice, default queue |
| subagents | native / pool / none | who launches children |
| repos | single / multiple / any | how many repos one conversation can reach |
| idle | none / idle / paused | whether a sandbox sleeps, resumes, or dies |
| files | none / attach / read | whether files can ride a message |
| streaming | none / events | whether partial output can be watched |

Declared-but-unavailable is allowed (`native` with no reachable endpoint); `auto`
policies fall through. Nothing is claimed until a live call verified it.

### 2. Identity, orgs and roles (policy layer on top of every provider)

Borrowed from Vant's orgchart, applied to bridges: Org -> Dept -> Team -> Role ->
lane. An adapter account (OpenHands workspace, Freebuff account, GitHub org) belongs to
an actor, and that actor sits in an org, a dept and a team, with a role that carries
permissions (read, send, start, delegate, spend).

- Every call carries who is acting and on whose behalf. A bridge call with no actor is
  a read-only call.
- Permission is deny-by-default, like Vant's sandbox: a lane with no role can read its
  own conversation and nothing else. Write and start need an explicit grant.
- Roles are layered; one missing layer blocks the action, same as the Synmergia admin
  model (Admin, GM, Guide).
- IDs internally, names at the edges: org, dept and team are stored by stable id and
  accepted by name or id at the call boundary.
- Deleting an org or team blocks while children exist, unless an explicit cascade is
  asked for, and every delete writes an audit event.
- The org tree belongs to whatever store the adopter already has (Vant, appstruct, a
  file); bridgestruct defines the shape and the checks, not a database.

Mapping to other providers: the same policy object applies to every adapter. A Freebuff
actor and an OpenHands actor can sit in the same org, dept and team, and a role grants
the same permissions on both. A provider with no notion of orgs simply has the policy
enforced on the bridgestruct side.

### 3. Travellers: work that can change provider

A Traveller is one unit of delegated work that can hop between providers (for example
from Freebuff to OpenHands when a limit is hit, or from a native child to a pool child).
It is a small signed packet: task, scope, actor, parent lane, branch or commit ref,
receipts so far, and a policy profile.

- Frozen bounds per packet version, looked up not hardcoded: `maxSteps`, `maxBytes`,
  `onExpire: refuse`. An unknown version refuses, typed; it never guesses forward.
- A carried policy may only tighten the defaults, never widen them.
- A hop writes a receipt: from, to, why (limit, capability, failure), what was carried.
- One traveller, one owner. A second claim on the same traveller refuses instead of
  racing, and the owner's lease expires by profile, not by wall clock of a machine.

### 4. Limits, cost and retry

- Per-provider rate limits are typed (`RateLimitError` with `retryAfterMs`), with one
  rule deciding retryable vs not.
- Retry is never silent: the result says a retry happened and how many.
- Budget caps per task, per lane and per org (messages, starts, tokens where the provider
  reports them). A cap that is reached refuses with a typed error.
- Idempotency: every `send` and `start` takes a key so a retry after a crash delivers once.

### 5. Audit and receipts

Append-only record of each action: actor, org, provider, conversation, action, outcome,
time. Secrets never enter it; redaction is one shared function. A result can always be
traced to the receipt that produced it.

### 6. Human in the loop

A lane that stops to ask a question is `asking`, not `finished`. Approval gates for
anything privileged (spend, publish, delete) are part of the policy object, not the
adapter. The caller sees `asking` plus the question text, and can answer or leave it.

### 7. Compatibility and versioning

Wire packets and adapters carry a version; unknown versions refuse, typed. Adapter
changes that break a declared capability bump the minor before 1.0, the major after.
0.9.0 -> 1.0.0 means: every implemented adapter passes the contract suite and the matrix
above is filled and true.

### 8. Contract suite for every adapter

One fake provider plus one shared test suite every adapter must pass: list, read, send,
start, status, subscribe, each capability, each typed error, and each refusal. An adapter
is `implemented` only when that suite is green.

## 16. Vant adapter, connector and server

Vant is a durable agent OS (orgchart, brains/memory, mesh, traveler packets, horcrux,
a server at `bin/server.js` and an API layer at `lib/api.js` for CLI, MCP and headless).
Bridgestruct treats Vant as a first-class bridge so the ecosystem can grab whichever
cloud agents it needs through one shape, and Vant can grab them too.

Three pieces, all in bridgestruct:

1. **Adapter** `src/adapters/vant.ts` replaces the empty slot. A bridge "conversation" is
   a Vant lane: an agent bound to a role in a team in a dept in an org.
   - `list` lanes in an org/dept/team, `read` a lane's memory and transcript,
     `send` into its inbox, `start` spawns a lane under a team with a role,
     `status` maps Vant state to idle/running/asking/paused/failed, `subscribe`
     follows the server's events.
   - Capabilities declared honestly once verified: inbound (server events or poll),
     delivery (agent inbox, midstream or queued as Vant supports), subagents (native
     if the agent can spawn, pool otherwise), repos (what the Vant sandbox allows),
     idle, files, streaming.
2. **Connectors** `src/connectors/vant.ts`: an in-process connector that calls
   `lib/api.js` when bridgestruct runs inside Vant, and an HTTP connector for a remote
   Vant server (`VANT_SERVER_URL` plus the existing auth). Both honour Vant's loopback
   and TLS rules and its deny-by-default sandbox scopes; a call without a granted
   scope is refused with Vant's own error code, not wrapped into a success.
3. **Server** `srv/vant/`: a small HTTP door Vant can mount so bridgestruct (or any
   other consumer) talks to a Vant install: `/bridges`, `/bridges/:lane/send`, `/read`,
   `/status`, `/start`, `/capabilities`. Auth reuses Vant's session and role checks;
   the org tree is the authority, so the same roles that rule the orgchart rule the
   bridge.

Schema alignment, no second vocabulary:

- org, dept, team, role, agent map one to one. IDs inside, names accepted at the edge.
- A policy object is the same shape on both sides; layered roles, deny by default.
- A traveller packet is Vant's: version-tagged (`tr/1`), frozen bounds looked up not
  hardcoded (512 steps, 512 KiB, expire refuses), a carried policy may only tighten,
  unknown version refuses typed. One owner lease per traveller.
- Receipts: every bridgestruct action on Vant writes the same audit event Vant would.

Granular install: one bridgestruct config can point at several Vant installs, so a
lane can have its own brain and store under `models/private/<brain>/` while the
registry still sees one pool. A lane registry maps lane name -> vant endpoint + org
path + role.

Order of work: types and schema pins, then the in-process connector with a fake Vant,
then the adapter over it, then the HTTP connector and the `srv/vant` door, then a
contract-suite run, then docs. Nothing claims a capability until a live call verified
it. Vant itself is not edited from the bridgestruct lane; anything Vant must expose is
listed as a request to its own lane.

### Vant inside, bridgestruct out (the other direction)

The bridge goes both ways. One Vant install (one brain, one org tree) can treat a
bridgestruct pool as its own set of agents:

- A Vant role or team may include pool agents as members. To Vant they are lanes:
  `list` shows them, `send` reaches them through the chosen provider, `status`
  reflects the provider's state, and a traveller can hop into and out of them.
- `delegate(..., { policy: "pool" })` from inside Vant uses the pool: reuse a lane by
  title, start one on a provider with the right capability, hand the brief over, bring
  the result back into the brain and the org tree as a receipt.
- The org tree and role rules stay Vant's authority. A pool lane cannot be given more
  than its role allows, and the repo scope and busy guard still apply on the
  bridgestruct side. Both layers must agree; one missing layer blocks the action.

So either shape works: many Vant installs behind one bridgestruct config, or one Vant
install in front of many bridgestruct pools. Same adapter, same schema, same receipts.

## 17. A colony, not a unicorn

No participant is the only orchestrator. Buffy is a peer in the pool, not a privileged
layer: a normal Freebuff session or lane sits beside OpenHands, Vant, Kilo and any
other adapter and can hold the same role, call `delegate`, own a traveller and merge
its own work.

- Every bridge carries the same pool surface. Whether a node can delegate depends on
  its role and capability, not on which product it is. A Freebuff lane, an OpenHands
  child, a Vant agent and a Kilo run are all delegators and all delegable.
- Whoever holds the work is the owner, held by a lease on the traveller. A second node
  claiming the same traveller is refused, not raced.
- When a node dies (lost workspace, expired sandbox, a crashed session) its lease
  expires and the traveller can be claimed by any peer that matches the role. The
  new owner reads the receipts and carries on; nothing restarts from zero and nothing
  depends on one process staying alive.
- Handoff is the same packet in both directions: a normal Freebuff session can take
  over a traveller from Buffy the same way Buffy hands one to an OpenHands lane.
- The registry lists live peers, their roles, their free capacity and what they are
  holding, so any peer can see who can take a task before it asks.

So the pool is a colony: many peers, shared org and role policy, leases instead of a
boss. Losing any one node costs time, never the work.

Refinement: any integration can orchestrate, from a full session down to a limited
chat like this one, as long as the role policy approved it and the caller asked for
it. Taking over a dead node's traveller needs an approved role; it is never implicit.
That is the failover: the bones are the lease, the receipts and the role, and the
claim rule is what gets built and tested first.

### Air-gapped hops (experimental, later)

A traveller is already small and signed: 512 steps, 512 KiB, expire refuses. That fits
in a picture. With Vant's stego/one-time-link pieces, a hop can cross an air gap with
no network between the two sides: the leader generates an image carrying the packet,
the air-gapped side decodes it, does the work and generates a reply image. Same
packet, same bounds, same signature check; the transport is only another way to carry
it. The air-gapped side still verifies the signature and the policy before it acts,
and the hop writes its receipt on whichever side can write one.

## 18. Game consumers: Synmergia and Gamestruct

Synmergia is a team game: parties, companions and faction allies already act on a
shared world. It is also a natural bridgestruct consumer and provider.

- **Party as a pool.** A player's party is a small colony of lanes: companions, quest
  agents and hired helpers. Each is a bridge lane with a role (healer, scout, porter),
  a scope (the party's goal and place) and a lease while it holds the job. The same
  delegate, traveller and receipt rules apply: send a brief, get a result back.
- **Coding agents as party members.** A cloud agent lane (OpenHands, Vant, Kilo) can be
  attached to a party as a specialist (a quartermaster clerk, a lore keeper, a
  builder). It reaches the game through the game's own tools, never by holding game
  secrets in the prompt.
- **The game as a provider.** A Synmergia world exposes its own lane shape: a party
  member, a faction quartermaster or a notice board can be listed, read and sent to
  through an adapter, so a Vant team or a Freebuff session can delegate an in-world
  errand to the party that will actually run it.
- **Gamestruct** (dual-layer agent and a11y compatibility surface, with control
  interfaces and see abilities) is the natural connector: control interface = send and
  start; see abilities = read and status; a11y surface = the same lane for a human who
  needs the screen read or driven. A bridgestruct gamestruct connector gives a coding
  agent hands and eyes inside the running game through the same shape it uses for any
  other service.
- Safety: the game side keeps its layered gates (Admin, GM, Guide; all privileged
  actions need a GM-class character). A bridge call arrives as that character, never
  above its role, and a missing layer blocks it. No client secret rides in a brief.

Order: Vant first, then the gamestruct connector (control + see), then the Synmergia
party adapter. Nothing claims a capability until a live call verifies it.

Note on Synmergia: it already has agent lanes built in, at least in part. The adapter
builds on what the game has (its lane records, roles, leases, whatever shape they are
today) instead of adding a second parallel system. First step when that lane opens is
an inventory of the existing agent-lane code and a mapping onto the bridge shape, then
a gap list. New OpenHands lane for this later, once the task system switch is done.

## 19. Models, profiles and thinking levels

A bridge `start` is where a run's brain gets chosen. The library carries a small,
provider-agnostic settings object:

- **Model pool(s)**: an ordered list of acceptable models per role (cheap for triage,
  strong for review), each a provider plus model id. A pool is tried in order; a
  provider that refuses or hits a limit falls through to the next, with the choice
  recorded in the receipt.
- **Default model**: what a start uses when the caller names none.
- **Thinking level**: none, low, medium, high, xhigh where the provider has it
  (OpenHands: `reasoning_effort`, or a profile that carries it; Freebuff: effort), and
  what happens when a provider lacks it (ignore, never silently upgrade).
- **Budget**: `max_budget_per_run` where the provider offers it, and the org budget
  cap as the ceiling.

Adapters expose which of these they can set; the rest are profile references.
Until the gate exists, `start` stays a dry run: it validates, prices and reports what
it would create, and creates nothing.

## 20. Dry run everywhere, built in, not optional

Every action that changes something (send, start, delegate, cancel, any privileged
call through pipestruct) takes `dryRun: true` and answers with the full plan and no
side effect: which provider, lane or new conversation, the exact brief and options,
the gates it would pass or fail, the quota or budget it would spend, and what a real
call would return. The CLI gets the same as `--dry-run`.

A dry run is the safe default for anything that spends, creates or crosses a boundary:
a caller has to pass `commit` (or `confirm`) to actually do it, and the dry-run result
says so in one line. Policy can require a dry run first for chosen actions, the way
publish lanes already do a dry run before a cut. One shared implementation: the
planner computes the plan, the executor runs the same plan, so a dry run cannot lie
about what the real call does.

## 21. Pipestruct is the policy engine for the bridge

Pipestruct already has the classifier and gate shape we were about to write: a write
falls into four classes (read, serial, coalescible, squashable), a provider is a file
not a branch, an unrecognised write is always serial, four levers (budget, coalesce,
squash, pace), a closed refusal registry, tiers that never widen without a grant,
packs mashed with the strictest decision winning, and a durable ledger. Bridgestruct
should not build a second one; it should send bridge calls through it as events.

- **Classify the bridge call.** `list`, `read`, `status`, `subscribe` = read. `send`
  = serial by default, coalescible when the lane accepts midstream and amendments
  supersede each other. `start` = always serial, never coalesced, because it spends a
  workspace. `cancel` = squashable against a queued start. An action that cannot be
  classified is serial.
- **Packs are the policy.** A bridgestruct policy pack (package or function pack)
  answers with a verdict, a lever and a reason through the same `contract`: pace per
  provider, budget per org or lane, coalesce a burst of amendments into one message,
  refuse a secret before it reaches a brief. Mashing means adding a pack can only
  tighten, never relax.
- **Refusals are the registry.** A policy denial is a registered code, never a free
  string, and an unregistered code is itself a refusal.
- **One trace, one receipt.** The bridge action carries the pipestruct receipt: class,
  verdict, lever, reason, outcome. A fan-out (one delegate over many sends) is one
  named action over many attempts, the most severe outcome winning.
- **Tiers and grants.** local, private, staging, public; a tier never widens without
  a grant. A pool at `staging` publishes receipts and cannot dial.
- **Overlap to settle, not duplicate.** Pipestruct already has a registry of objects,
  groups, permissions and travellers (a permission and an object held together), and
  a durable ledger. Bridgestruct's org/role policy, traveller leases and budgets map
  onto those names where they fit; where they cannot, we write the mapping table in
  the report instead of keeping two vocabularies.

Decision (dhaupin, 20:46): pipestruct's registry, permission model and travellers,
together with vant's `tr/1` traveller envelopes, are the canonical model. The intent
is one vocabulary across the three: pipestruct holds the permission and the object a
traveller carries, vant's `tr/1` is the envelope it travels in, and bridgestruct uses
those names for org/role policy, leases and budgets instead of inventing its own.

## 22. A fourth piece: the assistant frame (OSS, dogfood)

bridgestruct is the wire, pipestruct is the gate, vant is the org. None of them says
what an assistant *is*: a role with a guide (persona, standing rules, memory,
scratchpad), a set of tools (bridges and their dry-run rules), a place in the org
(who it may speak for), and a loop that wakes on events and acts. Today Buffy runs
that layer by hand.

The proposal: an open-source assistant frame that is compatible with the other three,
and whose first user is Buffy. The frame holds a guide per assistant (plain files: who
it is, what it may touch, how it talks), its inbox (app events, chat finishes,
schedules), its toolbelt (bridges plus policy packs), and its memory. Providers,
gates and orgs come from the trio; the frame adds the missing "guide" so the empty
framing actually runs something.

Recursive on purpose: the assistant that runs the lanes is built from the same pieces
as the lanes, so dogfooding is the test. The personal OpenHands lane (multi-repo odd
jobs) is the first helper the frame manages, alongside the bridgestruct docs round.

Placement (dhaupin, 20:59): the assistant frame lives in appstruct as a library, not a
new project. `@creadev.org/assistant` (lib/assistant), docs under
docs.creadev.org/appstruct/assistant, with bridgestruct, pipestruct and vant as
optional peers. It is a library with a small runner, no service, no new repo.

## 23. Caps and continuation (iterations, turns, recursion)

Every provider caps a run somewhere: OpenHands stops at 500 iterations and then needs
a "continue" to resume the same conversation; Freebuff caps effort or hours; a budget
cap stops money. The bridge treats this as a first-class state, not an error:

- `status` reports turns/iterations used against the cap, the cap itself where the
  provider exposes it, and whether the run stopped because it hit it (`capped`).
- A `continue` action resumes a capped run: same lane, next turn, with a note of what
  it was doing. It is a send with a continuation flag, so policy and dry run apply.
- Auto-continue is opt-in per lane and bounded: `maxContinues` (and a total budget).
  Each continuation is a receipt (`continue n of m`), the cap counts per delegation,
  not per wake-up. Hitting `maxContinues` stops and asks a person.
- Delegation depth is bounded too: a lane may start or delegate to a lane with
  `maxDepth` and only if its own grant allows it. A lane cannot continue itself into
  infinite recursion.
- Dry run on a continue shows how many turns are left, what it costs, and whether the
  continuation budget is already spent.

## 24. Loop breakers (stuck-agent guard)

Some models loop: DeepSeek especially can fall into "let me speak" / "OK, go" style
pings where it talks to itself without doing work. The bridge should notice and stop
it, not wait for the cap.

- The bridge reads the lane's recent turns as a stream (it already has `read`). It
  keeps a short rolling window per lane: normalized text (case, whitespace, emoji
  stripped), a hash of each message, and whether the turn did anything (files changed,
  commands run, PR touched).
- A breaker fires when the window shows repetition: the same text 3 times, the same
  short phrase alternating over 4+ turns (the "let me speak"/"OK, go" pattern), or two
  or more turns in a row near-identical with no work done. Long, useful, or
  work-bearing turns never count.
- On a trip the breaker stops the lane (cancel where the provider allows), marks it
  `looping` in status with the matched pattern, writes a receipt naming the turn
  range and reason, and refuses `continue` until a person clears it or a new brief is
  sent. It never silently continues a looping lane.
- It is a pipestruct policy pack over the same event stream, so thresholds are policy
  and mashing can only tighten. Auto-continue checks the breaker before spending a
  continuation.
- Optional: warn-only mode first turns, to measure false positives before enforcing.
