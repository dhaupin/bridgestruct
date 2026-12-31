/**
 * The in-process Vant connector.
 *
 * When bridgestruct runs inside Vant - a Vant agent, a Vant tool, a Vant cron
 * job - the orgchart, the lanes, the memory and the message bus are already in
 * this process. There is no reason to leave it and come back over HTTP, and a
 * few reasons not to: the orgchart has no HTTP door at all (see
 * `src/connectors/vant-http.ts`), and a loopback call would re-enter the same
 * event loop.
 *
 * Two rules govern every call:
 *
 *   1. The sandbox decides. Vant's `lib/sandbox.js` denies by default, and a
 *      capability it withholds is a refusal here too - before the call, so a
 *      write never half-happens. The refusal names the capability and Vant's
 *      own fix (`vant org grant`, in the SAME process).
 *   2. Vant's own code comes back. When a Vant call returns
 *      `{error, code}` anyway - `CAPABILITY_NOT_ALLOWED` from the message bus,
 *      `E_SANDBOX` from the orgchart - that code is what the caller sees. Two
 *      modules name the same refusal differently, and normalising them would
 *      hide which door refused.
 *
 * Nothing here loads Vant until a call needs it, so importing this module in a
 * process without Vant is harmless.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { redactString } from '../redact.ts';
import { BridgeError } from '../types.ts';
import type { Lane, LanePath, LaneTree } from '../services/vant-lane.ts';

const ENV_FILE_VAR = 'BRIDGESTRUCT_VANT_ENV_FILE';
const STORAGE_KEY_VAR = 'VANT_STORAGE_KEY';

export interface VantEnvOptions {
  /** The Vant install's `.env` file, overriding `BRIDGESTRUCT_VANT_ENV_FILE` and `.env` in the working directory. */
  readonly envFile?: string;
  /** The working directory used when no env file is configured. */
  readonly cwd?: string;
}

/** The storage key is a secret: keep it out of every error message. */
function storageKeySecrets(): string[] {
  const current = process.env[STORAGE_KEY_VAR];
  return typeof current === 'string' && current.trim() !== '' ? [current.trim()] : [];
}

export function vantEnvFilePath(options: VantEnvOptions = {}): string {
  const configured = (options.envFile ?? process.env[ENV_FILE_VAR])?.trim();
  return configured && configured !== ''
    ? path.resolve(configured)
    : path.join(options.cwd ?? process.cwd(), '.env');
}

/** One `KEY=value` from a `.env` file, with quotes, `export` and comments handled. */
function envValue(content: string, wanted: string): string | undefined {
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    if (line.slice(0, equals).trim() !== wanted) continue;
    let value = line.slice(equals + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(' #');
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    return value === '' ? undefined : value;
  }
  return undefined;
}

/**
 * Load `VANT_STORAGE_KEY` from the Vant install's `.env` when the environment
 * does not already set it. Vant's own launcher loads `.env`; bridgestruct
 * requires Vant's modules directly, so it has to read the file itself.
 */
export function applyVantEnvFile(options: VantEnvOptions = {}): void {
  const existing = process.env[STORAGE_KEY_VAR];
  if (typeof existing === 'string' && existing.trim() !== '') return;
  let content: string;
  try {
    content = readFileSync(vantEnvFilePath(options), 'utf8');
  } catch {
    return;
  }
  const key = envValue(content, STORAGE_KEY_VAR);
  if (key === undefined) return;
  process.env[STORAGE_KEY_VAR] = key;
}

export type MaybePromise<T> = T | Promise<T>;

/** The one capability check that happens before every call. */
export type VantScope = 'canRead' | 'canWrite' | 'canSpawn' | 'canNetwork' | 'canExec';

/** A Vant refusal, in Vant's own words. */
interface VantRefusal {
  readonly error: string;
  readonly code: string;
}

export interface VantOrgRecord {
  readonly id: string;
  readonly name: string;
  readonly org?: string;
  readonly dept?: string;
  readonly team?: string;
  readonly chain?: readonly string[];
  readonly permissions?: readonly string[];
}

export interface VantAgentRecord {
  readonly id: string;
  readonly name?: string;
  readonly role?: string;
  readonly state?: string;
  readonly mcp?: boolean;
}

export interface VantAssignment {
  readonly agentId: string;
  readonly org?: string | null;
  readonly dept?: string | null;
  readonly team?: string | null;
  readonly role?: string | null;
  readonly brain?: string | null;
}

export interface VantMessageRecord {
  readonly id?: string;
  readonly from?: string;
  readonly content?: string;
  readonly timestamp?: number;
  readonly channel?: string;
}

/** The Vant modules this connector calls, each narrowed to what it uses. */
export interface VantTeamsPort {
  listOrgs(): MaybePromise<readonly VantOrgRecord[]>;
  listDepts(org?: string): MaybePromise<readonly VantOrgRecord[]>;
  listTeams(dept?: string): MaybePromise<readonly VantOrgRecord[]>;
  listRoles?(team?: string): MaybePromise<readonly VantOrgRecord[]>;
  getTeamMembers?(teamId: string): MaybePromise<readonly VantAgentRecord[] | VantRefusal>;
  assign?(agentId: string, input: { team?: string; role?: string; org?: string }): MaybePromise<unknown>;
}

export interface VantAgentsPort {
  list(): MaybePromise<readonly VantAgentRecord[]>;
  get?(agentId: string): MaybePromise<VantAgentRecord | undefined>;
  spawn?(input: {
    name: string;
    role?: string;
    team?: string;
    roleId?: string;
    brain?: string;
    parent?: string;
  }): MaybePromise<VantAgentRecord | VantRefusal>;
  kill?(agentId: string): MaybePromise<unknown>;
  pause?(agentId: string): MaybePromise<unknown>;
  resume?(agentId: string): MaybePromise<unknown>;
}

export interface VantBrainPort {
  read(name: string, options?: { type?: string }): MaybePromise<string | null | VantRefusal>;
  listBrains?(): MaybePromise<readonly unknown[]>;
}

export interface VantMsgPort {
  send(channel: string, message: { from?: string; content: string }): MaybePromise<unknown>;
  /** Vant's bus has no read-through-list: the adapter reads its transcript elsewhere. */
  messages?(channel: string, limit?: number): MaybePromise<readonly VantMessageRecord[]>;
  subscribe?(channel: string, handler: (message: VantMessageRecord) => void): MaybePromise<unknown>;
}

export interface VantSandboxPort {
  canRead(): boolean;
  canWrite(): boolean;
  canSpawn(): boolean;
  canNetwork?(): boolean;
  canExec?(): boolean;
}

export interface VantPort {
  readonly teams: VantTeamsPort;
  readonly agents: VantAgentsPort;
  readonly brain: VantBrainPort;
  readonly msg: VantMsgPort;
  readonly sandbox: VantSandboxPort;
}

export interface VantMemoryRead {
  readonly name: string;
  readonly content: string;
}

export interface VantSpawnInput {
  readonly name: string;
  readonly team: string;
  readonly roleId?: string;
  readonly role?: string;
  readonly brain?: string;
  readonly parent?: string;
}

export interface VantInProcess {
  readonly kind: 'in-process';
  /** What Vant's sandbox grants this process. */
  can(scope: VantScope): boolean;
  laneTree(): Promise<LaneTree>;
  listLanes(path: LanePath): Promise<readonly Lane[]>;
  readMemory(name: string): Promise<VantMemoryRead>;
  listBrains(): Promise<readonly unknown[]>;
  send(channel: string, content: string, from?: string): Promise<{ channel: string; content: string }>;
  transcript(channel: string, limit?: number): Promise<readonly VantMessageRecord[]>;
  spawn(input: VantSpawnInput): Promise<{ id: string; name?: string; team?: string }>;
  status(agentId: string): Promise<VantAgentRecord>;
  kill(agentId: string): Promise<void>;
  subscribe(channel: string, handler: (message: VantMessageRecord) => void): Promise<void>;
}

export class VantSandboxError extends BridgeError {
  readonly scope: VantScope;

  constructor(scope: VantScope, reason?: string) {
    const why = reason && reason.trim() !== '' ? `: ${redactString(reason.trim(), storageKeySecrets())}` : '';
    super(
      `Vant's sandbox withholds ${scope}${why}. Configure the sandbox's capability scopes for this install, or set VANT_GATE_STRICT=0 for local use. A grant is per-process, so grant it in the SAME process as this call (lib/sandbox.js setScopes, or \`vant org grant\`)`,
      'E_SANDBOX',
    );
    this.name = 'VantSandboxError';
    this.scope = scope;
  }
}

export class VantMissingError extends BridgeError {
  constructor(detail: string) {
    const safe = redactString(detail, storageKeySecrets());
    super(
      `Vant is not loadable here: ${safe}. Load the Vant install's .env (or export VANT_STORAGE_KEY) so the install's key is in the environment; also make sure vant-os is installed alongside bridgestruct (or run bridgestruct inside the Vant process)`,
      'E_VANT_MISSING',
    );
    this.name = 'VantMissingError';
  }
}

function isRefusal(value: unknown): value is VantRefusal {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { code?: unknown }).code === 'string' &&
    typeof (value as { error?: unknown }).error === 'string'
  );
}

/** Vant said no: keep its code, so the caller can tell which door refused. */
function throwIfRefused(value: unknown): void {
  if (isRefusal(value)) throw new BridgeError(value.error, value.code);
}

const SCOPES: Readonly<Record<VantScope, keyof VantSandboxPort>> = {
  canRead: 'canRead',
  canWrite: 'canWrite',
  canSpawn: 'canSpawn',
  canNetwork: 'canNetwork',
  canExec: 'canExec',
};

interface ScopeCheck {
  readonly ok: boolean;
  readonly reason?: string;
}

/** A sandbox check can answer false or throw its own default-deny refusal. */
function checkScope(sandbox: VantSandboxPort, scope: VantScope): ScopeCheck {
  const fn = sandbox[SCOPES[scope]];
  if (typeof fn !== 'function') return { ok: false };
  try {
    return { ok: fn.call(sandbox) === true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: redactString(reason, storageKeySecrets()) };
  }
}

function allows(sandbox: VantSandboxPort, scope: VantScope): boolean {
  return checkScope(sandbox, scope).ok;
}

/**
 * Load Vant's modules from this process.
 *
 * The package publishes as `vant-os`; `vant` is accepted because an install may
 * alias it. A failure names both attempts rather than the last one, because
 * "not found" and "found but broken" are different problems.
 */
export function loadVantModules(options: VantEnvOptions = {}): VantPort {
  applyVantEnvFile(options);
  const require = createRequire(import.meta.url);
  const attempts: string[] = [];
  const at = (file: string): Record<string, unknown> => {
    for (const pkg of ['vant-os', 'vant']) {
      try {
        return require(`${pkg}/lib/${file}.js`) as Record<string, unknown>;
      } catch (error) {
        const message = redactString((error as Error).message, storageKeySecrets());
        attempts.push(`${pkg}/lib/${file}.js (${message})`);
      }
    }
    throw new VantMissingError(`tried ${attempts.join('; ')}`);
  };

  const sandbox = at('sandbox');
  return {
    teams: at('teams') as unknown as VantTeamsPort,
    agents: at('agents') as unknown as VantAgentsPort,
    brain: at('brain') as unknown as VantBrainPort,
    msg: at('msg') as unknown as VantMsgPort,
    sandbox: sandbox as unknown as VantSandboxPort,
  };
}

export interface InProcessOptions extends VantEnvOptions {
  /** A port to use as-is (tests, embedding). */
  readonly port?: VantPort;
  /** A lazy loader, called once, on the first call that needs Vant. */
  readonly load?: () => VantPort;
}

export function createInProcessVant(options: InProcessOptions = {}): VantInProcess {
  let cached: VantPort | undefined = options.port;
  const port = (): VantPort => {
    if (!cached) cached = (options.load ?? (() => loadVantModules(options)))();
    return cached;
  };

  const need = (scope: VantScope): VantPort => {
    const loaded = port();
    const check = checkScope(loaded.sandbox, scope);
    if (!check.ok) throw new VantSandboxError(scope, check.reason);
    return loaded;
  };

  return {
    kind: 'in-process',

    can(scope: VantScope): boolean {
      try {
        return allows(port().sandbox, scope);
      } catch {
        // Vant absent: nothing is granted, which is the same answer as denied.
        return false;
      }
    },

    async laneTree(): Promise<LaneTree> {
      const vant = need('canRead');
      return buildLaneTree(vant);
    },

    async listLanes(path: LanePath): Promise<readonly Lane[]> {
      const vant = need('canRead');
      const tree = await buildLaneTree(vant);
      const live = new Map<string, string>();
      for (const agent of await vant.agents.list()) {
        if (agent.state) live.set(agent.id, agent.state);
      }
      const scope = path.team ?? path.dept ?? path.org;
      const inScope = (id: string): boolean => {
        let current: string | undefined = id;
        while (current) {
          if (current === scope) return true;
          current = tree.lanes.find((lane) => lane.id === current)?.parent;
        }
        return false;
      };
      return tree.lanes
        .filter((lane) => lane.kind === 'agent' && inScope(lane.id))
        .map((lane) => ({ ...lane, state: live.get(lane.id) }));
    },

    async readMemory(name: string): Promise<VantMemoryRead> {
      const vant = need('canRead');
      const content = await vant.brain.read(name);
      throwIfRefused(content);
      if (typeof content !== 'string') {
        throw new BridgeError(
          `Vant has no brain note named "${name}" this caller may read`,
          'E_VANT_NOT_FOUND',
        );
      }
      return { name, content };
    },

    async listBrains(): Promise<readonly unknown[]> {
      const vant = need('canRead');
      return typeof vant.brain.listBrains === 'function' ? vant.brain.listBrains() : [];
    },

    async send(channel: string, content: string, from = 'bridgestruct'): Promise<{ channel: string; content: string }> {
      const vant = need('canWrite');
      throwIfRefused(await vant.msg.send(channel, { from, content }));
      return { channel, content };
    },

    async transcript(channel: string, limit = 50): Promise<readonly VantMessageRecord[]> {
      const vant = need('canRead');
      if (typeof vant.msg.messages !== 'function') return [];
      const messages = await vant.msg.messages(channel, limit);
      throwIfRefused(messages);
      return Array.isArray(messages) ? messages : [];
    },

    async spawn(input: VantSpawnInput): Promise<{ id: string; name?: string; team?: string }> {
      const vant = need('canWrite');
      if (!allows(vant.sandbox, 'canSpawn')) throw new VantSandboxError('canSpawn');
      if (typeof vant.agents.spawn !== 'function') {
        throw new BridgeError(
          'this Vant build has no agents.spawn: a lane cannot be started here',
          'E_VANT_UNSUPPORTED',
        );
      }
      const spawned = await vant.agents.spawn({
        name: input.name,
        team: input.team,
        roleId: input.roleId,
        role: input.role,
        brain: input.brain,
        parent: input.parent,
      });
      throwIfRefused(spawned);
      const agent = spawned as VantAgentRecord | undefined;
      if (!agent || typeof agent.id !== 'string') {
        throw new BridgeError('Vant spawned no agent (no id came back)', 'E_VANT_UNSUPPORTED');
      }
      return { id: agent.id, name: agent.name, team: input.team };
    },

    async status(agentId: string): Promise<VantAgentRecord> {
      const vant = need('canRead');
      const agent = typeof vant.agents.get === 'function' ? await vant.agents.get(agentId) : undefined;
      if (agent) return agent;
      const all = await vant.agents.list();
      const found = all.find((candidate) => candidate.id === agentId);
      if (!found) throw new BridgeError(`Vant has no agent ${agentId}`, 'E_VANT_NOT_FOUND');
      return found;
    },

    async kill(agentId: string): Promise<void> {
      const vant = need('canWrite');
      if (typeof vant.agents.kill !== 'function') {
        throw new BridgeError('this Vant build has no agents.kill', 'E_VANT_UNSUPPORTED');
      }
      throwIfRefused(await vant.agents.kill(agentId));
    },

    async subscribe(channel: string, handler: (message: VantMessageRecord) => void): Promise<void> {
      const vant = need('canRead');
      if (typeof vant.msg.subscribe !== 'function') {
        throw new BridgeError('this Vant build has no msg.subscribe', 'E_VANT_UNSUPPORTED');
      }
      throwIfRefused(await vant.msg.subscribe(channel, handler));
    },
  };
}

/**
 * The orgchart as one lane tree.
 *
 * Vant keeps the parent on the child (`dept.org`, `team.dept`, `role.team`) and
 * the placement in `_assignments`, which `agents.list` does not carry. Both are
 * read, because a lane without its team is not a lane - and an agent with no
 * assignment is left out rather than guessed into the org.
 */
async function buildLaneTree(vant: VantPort): Promise<LaneTree> {
  const lanes: Lane[] = [];
  const orgs = await vant.teams.listOrgs();
  throwIfRefused(orgs);
  for (const org of orgs) {
    lanes.push({ kind: 'org', id: org.id, name: org.name });
  }

  for (const org of orgs) {
    const depts = await vant.teams.listDepts(org.id);
    throwIfRefused(depts);
    for (const dept of depts) {
      lanes.push({ kind: 'dept', id: dept.id, name: dept.name, parent: org.id });
    }
  }

  const depts = lanes.filter((lane) => lane.kind === 'dept');
  for (const dept of depts) {
    const teams = await vant.teams.listTeams(dept.id);
    throwIfRefused(teams);
    for (const team of teams) {
      lanes.push({ kind: 'team', id: team.id, name: team.name, parent: dept.id });
    }
  }

  if (typeof vant.teams.listRoles === 'function') {
    for (const team of lanes.filter((lane) => lane.kind === 'team')) {
      const roles = await vant.teams.listRoles(team.id);
      throwIfRefused(roles);
      for (const role of roles) {
        lanes.push({
          kind: 'role',
          id: role.id,
          name: role.name,
          parent: team.id,
          chain: role.chain ?? [],
          permissions: role.permissions ?? [],
        });
      }
    }
  }

  for (const team of lanes.filter((lane) => lane.kind === 'team')) {
    if (typeof vant.teams.getTeamMembers !== 'function') break;
    const members = await vant.teams.getTeamMembers(team.id);
    throwIfRefused(members);
    for (const member of Array.isArray(members) ? members : []) {
      lanes.push({
        kind: 'agent',
        id: member.id,
        name: member.name ?? member.id,
        parent: team.id,
      });
    }
  }

  return { lanes };
}
