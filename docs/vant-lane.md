---
permalink: vant-lane/
layout: default
title: Vant lanes
description: A Vant lane is an orgchart node, so names resolve to ids once and a role chain decides what a call may do.
nav_order: 9
---

# Vant lanes

**What this page describes.** The lane model in `src/services/vant-lane.ts`: the five kinds, `resolveLanePath` as the one name-to-id boundary, the membership rule, the layered role chain, and the permission check that denies by default. It is the same shape Vant's own `lib/teams.js` stores, read without copying it.

## A lane is an orgchart node

Vant keeps five kinds, and each one names its parent on itself: `dept.org`, `team.dept`, `role.team`, and an agent's placement in `_assignments`.

```ts
type LaneKind = 'org' | 'dept' | 'team' | 'role' | 'agent';

interface Lane {
  kind: LaneKind;
  id: string;
  name: string;
  parent?: string;          // the node above it, by id
  chain?: readonly string[];       // roles only: the roles it builds on
  permissions?: readonly string[]; // roles only: exactly what Vant stores
  state?: string;                  // agent lanes: live state, when known
}
```

A tree is a flat list, not nested objects, because that is what Vant returns and because a cycle is then a lookup problem rather than a stack overflow. `LaneTree` carries `lanes` only.

## Names become ids once

`resolveLanePath(tree, ref)` is the sole boundary between a name and an id. Everything above it may speak names - `Acme Corp/Engineering/Frontend` - and everything below it speaks ids.

```ts
const path = resolveLanePath(tree, { org: 'Acme Corp', dept: 'Engineering', team: 'Frontend' });
// { org: 'org_1', dept: 'dept_1', team: 'team_1' }
```

Four refusals, each with its own code, because a caller fixes them differently:

- an unknown name is refused **by name** (`E_LANE_UNKNOWN`), not by a silent `undefined`;
- an ambiguous name is refused **with both ids** (`E_LANE_AMBIGUOUS`), so the caller can pick;
- a node that exists but sits under another parent is a mismatch, not a miss (`E_LANE_MISMATCH`) - the name was right and the path was wrong;
- a ref with no `org` is refused outright: a path with no root is not a path.

## Membership: the deepest named level is the scope

`laneMembers(tree, path)` lists the agents under a path. The rule that took three passes to get right: **the deepest named level is the scope, and a role is an assignment, not a container.** A path naming a team lists the team's agents; a path naming a role lists the agents holding it, not the team's.

`describeLanePath(path)` renders a path back for a message, so a refusal names the path the caller actually sent.

## Roles layer, outermost last

`layeredRoles(tree, roleId)` walks a role's `chain` and returns the roles that apply, outermost last, cycle-safe. A role that builds on another inherits its grants - which is how Vant's `chain: ['Engineer', 'Senior']` reads - and a cycle is cut rather than followed forever.

## Permissions: deny by default

Five permissions name what a call needs:

```ts
LANE_PERMISSIONS = ['lane:list', 'lane:read', 'lane:send', 'lane:start', 'lane:status']
```

`laneAllows(policy, permission, roles)` answers from a `LanePolicy` of grants and denies:

- nothing is granted unless a grant names a role the caller holds - `DENY_ALL` grants nothing;
- a deny beats a grant, always, so a policy can subtract from a chain;
- a permission nobody mentions is denied, not allowed.

`lanePolicyFrom(tree)` derives a policy from Vant's own role records: every permission a role lists becomes a grant naming that role. It derives no denies, because Vant's roles carry none and inventing a denial from absence would turn "not granted here" into "forbidden everywhere".

## What the boundary does not do

The lane model does not read Vant. It takes a tree and answers questions about it, which is why the in-process connector, the door and the pool all share one answer instead of three.
