/**
 * The Vant lane schema.
 *
 * Vant's orgchart has five levels - org, dept, team, role, agent - and
 * bridgestruct calls each one a lane. They map one to one: a lane is a
 * Vant orgchart node, not a new concept invented here.
 *
 * Two rules keep the mapping honest:
 *
 *   - IDs inside, names at the edge. `LanePath` carries ids only, so what one
 *     call resolves is what the next call sends. A caller may write a name
 *     (`LaneRef`), and `resolveLanePath` is the one place that turns it into
 *     an id - refusing an unknown name, an ambiguous one, and a node that is
 *     not where the caller said it was.
 *   - Permissions are layered and deny by default. A role grants what it
 *     grants plus what the roles it chains to grant; a deny at any layer wins;
 *     a permission no layer grants is denied.
 *
 * Vant's own `lib/teams.js` is the authority for the tree and the role chain.
 * This module is the shape bridgestruct reasons about, so a caller can be
 * refused before a call is made rather than after.
 */
import { BridgeError, UsageError } from '../types.ts';

export type LaneKind = 'org' | 'dept' | 'team' | 'role' | 'agent';

/** One Vant orgchart node, in the one shape every lane uses. */
export interface Lane {
  readonly kind: LaneKind;
  readonly id: string;
  readonly name: string;
  /** The enclosing lane's id: dept→org, team→dept, role→team, agent→team. */
  readonly parent?: string;
  /** A role's chain: the roles it builds on. Ignored for every other kind. */
  readonly chain?: readonly string[];
  /** A role's own permissions, exactly as Vant stores them. */
  readonly permissions?: readonly string[];
  /**
   * An agent lane's live state, when the connector could read it without a
   * call per lane. The orgchart does not carry it; the runtime does.
   */
  readonly state?: string;
}

export interface LaneTree {
  readonly lanes: readonly Lane[];
}

/** What a caller may write: ids, names, or a mix. Names only at this edge. */
export interface LaneRef {
  readonly org?: string;
  readonly dept?: string;
  readonly team?: string;
  readonly role?: string;
  readonly agent?: string;
}

/** What bridgestruct passes around and hands to Vant: ids only. */
export interface LanePath {
  readonly org: string;
  readonly dept?: string;
  readonly team?: string;
  readonly role?: string;
  readonly agent?: string;
}

export class LaneError extends BridgeError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = 'LaneError';
  }
}

function matches(lane: Lane, ref: string): boolean {
  return lane.id === ref || lane.name === ref;
}

function findOne(lanes: readonly Lane[], kind: LaneKind, ref: string): Lane {
  const hits = lanes.filter((lane) => lane.kind === kind && matches(lane, ref));
  if (hits.length === 0) {
    throw new LaneError(`no ${kind} named or identified by "${ref}"`, 'E_LANE_NOT_FOUND');
  }
  if (hits.length > 1) {
    const ids = hits.map((lane) => lane.id).sort().join(', ');
    throw new LaneError(
      `"${ref}" names ${hits.length} ${kind} lanes (${ids}) - pass the id, because a name is only an edge convenience`,
      'E_LANE_AMBIGUOUS',
    );
  }
  const lane = hits[0];
  if (!lane) throw new LaneError(`no ${kind} named or identified by "${ref}"`, 'E_LANE_NOT_FOUND');
  return lane;
}

/**
 * Turn a caller's reference into the ids Vant takes.
 *
 * A missing level is fine - an org with no dept named is a valid scope. A level
 * that exists but is not under the level above it is a mismatch, not a miss:
 * the caller asked for something specific and something else answered.
 */
export function resolveLanePath(tree: LaneTree, ref: LaneRef): LanePath {
  if (!ref.org) {
    throw new UsageError('a lane path needs an org (a dept, team, role or agent alone has no home)');
  }
  const lanes = tree.lanes;
  const org = findOne(lanes, 'org', ref.org);
  const path: { org: string; dept?: string; team?: string; role?: string; agent?: string } = {
    org: org.id,
  };

  // Each named level is checked against the deepest level the caller named
  // above it, and against the org always. A team under another dept of the
  // same org is a mismatch; a team under no named dept is fine.
  let deepest = org.id;
  for (const kind of ['dept', 'team', 'role', 'agent'] as const) {
    const value = ref[kind];
    if (!value) continue;
    const lane = findOne(lanes, kind, value);
    const enclosing = kind === 'role' || kind === 'agent' ? deepest : deepest;
    if (!under(tree, lane.id, org.id)) {
      throw new LaneError(
        `${kind} "${value}" is not under org "${org.name}" - a lane path is a path, not a list`,
        'E_LANE_MISMATCH',
      );
    }
    if (deepest !== org.id && !under(tree, lane.id, deepest)) {
      throw new LaneError(
        `${kind} "${value}" is not under ${describeParent(lanes, enclosing)} - a lane path is a path, not a list`,
        'E_LANE_MISMATCH',
      );
    }
    path[kind] = lane.id;
    // A role is a sibling of the team, not a container: naming one does not
    // move the scope down, so an agent may follow a role in the same team.
    if (kind !== 'role') deepest = lane.id;
  }

  return path;
}

/** Is `id` at or below `ancestor` in the tree? */
function under(tree: LaneTree, id: string, ancestor: string): boolean {
  let current: string | undefined = id;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    current = tree.lanes.find((lane) => lane.id === current)?.parent;
  }
  return false;
}

function describeParent(lanes: readonly Lane[], id: string): string {
  const lane = lanes.find((candidate) => candidate.id === id);
  return lane ? `${lane.kind} "${lane.name}"` : `lane ${id}`;
}

/** `org:acme/team:frontend` - the one label a refusal or a receipt carries. */
export function describeLanePath(path: LanePath): string {
  const parts = [path.org, path.dept, path.team, path.role, path.agent].filter(
    (id): id is string => typeof id === 'string',
  );
  return parts.map((id) => `lane:${id}`).join('/');
}

/**
 * Every agent lane under a path.
 *
 * The deepest named level is the scope: naming a team lists that team's agents,
 * not the whole org's. A role is an assignment, not a container, so naming one
 * does not narrow the list - it says which role the caller cares about, and
 * `resolveLanePath` has already checked it lives in the team.
 */
export function laneMembers(tree: LaneTree, path: LanePath): readonly Lane[] {
  const scope =
    path.team ?? path.dept ?? path.org;
  return tree.lanes.filter((lane) => lane.kind === 'agent' && under(tree, lane.id, scope));
}

/**
 * The role names an agent answers to, outermost last: the role itself, then
 * each role its chain names, then those roles' chains. A cycle stops rather
 * than spinning, because a chain that loops is a broken tree, not a deep one.
 */
export function layeredRoles(tree: LaneTree, roleId: string): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const role = tree.lanes.find((lane) => lane.id === id && lane.kind === 'role');
    if (!role) return;
    out.push(role.name);
    for (const chained of role.chain ?? []) {
      const next = tree.lanes.find(
        (lane) => lane.kind === 'role' && lane.parent === role.parent && lane.name === chained,
      );
      if (next) walk(next.id);
    }
  };
  walk(roleId);
  return out;
}

/**
 * The policy shape: plain data, like every other policy in this library.
 *
 * `grants` maps a permission to the roles that may exercise it; `denies` maps
 * one to the roles that may not, at any layer. Nothing else is consulted, so a
 * permission nobody granted is denied - the default is the absence of a grant,
 * not the presence of a rule.
 */
export interface LanePolicy {
  readonly grants: Readonly<Record<string, readonly string[]>>;
  readonly denies?: Readonly<Record<string, readonly string[]>>;
}

export const DENY_ALL: LanePolicy = Object.freeze({ grants: Object.freeze({}) });

/**
 * Does this layered role set exercise this permission?
 *
 * A deny wins over any grant at any layer: a policy that says "engineers may
 * send, contractors may not" must not let a contractor in because some other
 * role in the chain also grants it.
 */
export function laneAllows(
  policy: LanePolicy,
  permission: string,
  roles: readonly string[],
): boolean {
  const denied = policy.denies?.[permission] ?? [];
  if (roles.some((role) => denied.includes(role))) return false;
  const granted = policy.grants[permission] ?? [];
  return roles.some((role) => granted.includes(role));
}

/**
 * The policy Vant's own roles describe.
 *
 * Every permission a role lists becomes a grant naming that role, so the same
 * `laneAllows` answers a Vant permission (`canWrite`) and a bridge permission
 * (`lane:send`) with one rule. A deny is not derived: Vant's roles do not carry
 * one, and inventing denials from absence would turn "not granted here" into
 * "forbidden everywhere".
 */
export function lanePolicyFrom(tree: LaneTree): LanePolicy {
  const grants: Record<string, string[]> = {};
  for (const lane of tree.lanes) {
    if (lane.kind !== 'role') continue;
    for (const permission of lane.permissions ?? []) {
      const names = grants[permission] ?? (grants[permission] = []);
      if (!names.includes(lane.name)) names.push(lane.name);
    }
  }
  return { grants };
}

/** The permission a bridge call needs, so one vocabulary serves every lane call. */
export const LANE_PERMISSIONS = Object.freeze({
  list: 'lane:list',
  read: 'lane:read',
  send: 'lane:send',
  start: 'lane:start',
  status: 'lane:status',
} as const);

export type LanePermission = (typeof LANE_PERMISSIONS)[keyof typeof LANE_PERMISSIONS];
