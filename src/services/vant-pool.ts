/**
 * The pool, seen from inside Vant.
 *
 * A Vant team is a real roster, and bridgestruct's pool is a set of
 * conversations that can take a task. From inside Vant those are both "who can
 * do this work", so one roster lists both, each labelled with where it came
 * from. A caller that only wants Vant lanes filters `source: 'lane'`.
 *
 * Authority is split, and neither half is negotiable:
 *
 *   - Vant's org tree and roles decide WHO and WHETHER. A lane has to exist in
 *     the tree, and the role chain has to grant the permission; a role that
 *     grants nothing grants nothing.
 *   - Our side decides WHERE and WHEN. The repository scope says what the work
 *     touches, and the busy guard says whether the agent can take it now.
 *
 * One missing layer blocks the action. That is the point of naming them: a
 * pooled start admitted with an unknown busy state, or no repository scope, is
 * a task that runs somewhere nobody chose, and a refusal that says which layer
 * was missing is the only kind a caller can fix.
 */
import { DENY_ALL, laneAllows, layeredRoles } from './vant-lane.ts';
import type { Lane, LanePath, LanePolicy, LaneTree } from './vant-lane.ts';
import { BridgeError } from '../types.ts';
import type { ConversationSummary } from '../types.ts';

/** The four layers a pooled action needs. All four, or nothing runs. */
export const POOL_LAYERS = Object.freeze(['lane', 'role', 'repo', 'busy'] as const);

export type PoolLayer = (typeof POOL_LAYERS)[number];

export interface PoolRequest {
  /** Vant's org tree decides: the lane the work belongs to. */
  readonly tree: LaneTree;
  readonly lane: LanePath;
  /** The role the caller's agent holds in that lane, when it holds one. */
  readonly roleId?: string;
  /** What the roles may do. Absent means nothing is granted. */
  readonly policy?: LanePolicy;
  readonly permission: string;
  /** Our side's scope: the repository the pooled child works in. */
  readonly repository?: string;
  /** Our side's guard: `null` means the service did not say, which blocks. */
  readonly busy?: boolean | null;
}

export interface PoolRefusal {
  readonly ok: false;
  readonly code: 'E_POOL_LAYER';
  readonly missing: readonly PoolLayer[];
  readonly reason: string;
}

export interface PoolAdmission {
  readonly ok: true;
  readonly roles: readonly string[];
  readonly lane: string;
}

export type PoolDecision = PoolAdmission | PoolRefusal;

/**
 * Admit a pooled action only when every layer is present and agreeing.
 *
 * The refusals are collected rather than thrown one at a time, because a caller
 * with two missing layers should learn both in one round trip.
 */
export function poolAdmits(request: PoolRequest): PoolDecision {
  const missing: PoolLayer[] = [];
  const reasons: string[] = [];

  if (!request.lane.org || !request.lane.team) {
    missing.push('lane');
    reasons.push('the lane needs an org and a team: a pooled child runs inside a team, not loose in an org');
  }

  const roles = request.roleId ? layeredRoles(request.tree, request.roleId) : [];
  if (roles.length === 0) {
    missing.push('role');
    reasons.push('the caller holds no role in this lane, so nothing is granted');
  } else if (!laneAllows(request.policy ?? DENY_ALL, request.permission, roles)) {
    missing.push('role');
    reasons.push(`roles (${roles.join(', ')}) do not grant ${request.permission}`);
  }

  if (!request.repository || request.repository.trim() === '' || request.repository === '-') {
    missing.push('repo');
    reasons.push('a pooled child needs a repository scope: pass owner/name, not "-"');
  }

  if (request.busy === null || request.busy === undefined) {
    missing.push('busy');
    reasons.push('the busy state is unknown, so a start could collide with a running turn');
  } else if (request.busy === true) {
    missing.push('busy');
    reasons.push('the lane is mid-turn, so a pooled child would wait behind it');
  }

  if (missing.length > 0) {
    return {
      ok: false,
      code: 'E_POOL_LAYER',
      missing,
      reason: `the pool needs all four layers (${POOL_LAYERS.join(', ')}); missing: ${missing.join(', ')} - ${reasons.join('; ')}`,
    };
  }

  return { ok: true, roles, lane: request.lane.team ?? request.lane.org };
}

/** Throw the refusal, for a caller that wants the gate rather than the verdict. */
export function requirePoolAdmission(request: PoolRequest): PoolAdmission {
  const decision = poolAdmits(request);
  if (!decision.ok) throw new BridgeError(decision.reason, decision.code);
  return decision;
}

export interface RosterEntry {
  readonly id: string;
  readonly title?: string;
  readonly status?: string;
  /** `lane` is a Vant agent in the org tree; `pool` is a bridgestruct conversation. */
  readonly source: 'lane' | 'pool';
}

/**
 * One roster: the lane's agents and the pool's conversations, each labelled.
 *
 * A duplicate id is reported once, from the lane: Vant is the authority for who
 * is in the org, and a pool entry that shares an id with a lane is the same
 * agent, not a second one.
 */
export function poolRoster(
  members: readonly Lane[],
  pool: readonly ConversationSummary[],
): readonly RosterEntry[] {
  const seen = new Set<string>();
  const out: RosterEntry[] = [];
  for (const lane of members) {
    if (lane.kind !== 'agent' || seen.has(lane.id)) continue;
    seen.add(lane.id);
    out.push({ id: lane.id, title: lane.name, status: lane.state, source: 'lane' });
  }
  for (const summary of pool) {
    if (seen.has(summary.id)) continue;
    seen.add(summary.id);
    out.push({ id: summary.id, title: summary.title, status: summary.status, source: 'pool' });
  }
  return out;
}

/** What a pooled child hands back: the result, and who asked for it. */
export interface PoolReceipt {
  readonly service: string;
  readonly conversationId: string;
  readonly state: string;
  readonly answer?: string;
  readonly lane: string;
  readonly roles: readonly string[];
  readonly repository: string;
  /** The traveller label, when the task carried one: `tr/1 team:qa@agent-7`. */
  readonly traveller?: string;
  readonly at: string;
}

export interface ReceiptInput {
  readonly service: string;
  readonly conversationId: string;
  readonly state: string;
  readonly answer?: string;
  readonly admission: PoolAdmission;
  readonly repository: string;
  readonly traveller?: string;
  /** Defaults to now, so a test can pin it. */
  readonly at?: string;
}

/**
 * A receipt, so the answer comes back with the layers that admitted it.
 *
 * A pooled result without its lane and repository is an answer from nowhere:
 * the caller cannot tell whether it was asked of the right team or produced in
 * the right tree.
 */
export function poolReceipt(input: ReceiptInput): PoolReceipt {
  const receipt: PoolReceipt = {
    service: input.service,
    conversationId: input.conversationId,
    state: input.state,
    lane: input.admission.lane,
    roles: input.admission.roles,
    repository: input.repository,
    ...(input.traveller === undefined ? {} : { traveller: input.traveller }),
    at: input.at ?? new Date().toISOString(),
  };
  return input.answer === undefined ? receipt : { ...receipt, answer: input.answer };
}
