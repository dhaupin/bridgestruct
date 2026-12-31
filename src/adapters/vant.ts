/**
 * The Vant adapter.
 *
 * Vant is an agent OS with an orgchart, and the unit that has a name, a state,
 * an inbox and a lifecycle is an agent lane. So one lane is one conversation
 * here: `list` lists the agents under the configured lane path, `status` reads
 * one agent's state, and `send` puts a message on that agent's channel.
 *
 * The scope comes from `BRIDGESTRUCT_VANT_LANE`, written as a path of names or
 * ids - `Acme Corp/Engineering/Frontend`, or `org_1/team_1`. A lane is the
 * authority for who is in scope, so a bridge without one refuses rather than
 * guessing the whole org.
 *
 * Delivery is honest about a real difference: Vant's bus has no turn. A send is
 * appended to the agent's channel and published to its subscribers at once, so
 * the bridge reports `delivered` and never claims to have queued something
 * until a turn ends, because there is no such boundary to wait for. `whenBusy:
 * 'error'` is still honoured, because that is the caller saying "do not send if
 * this agent is working" - and a working agent is exactly what Vant's `state`
 * reports.
 *
 * `midstream` is an interpretation, not a verified lookup: Vant documents no
 * delivery contract, so the word is chosen for the property that holds
 * (delivered on publish) with the knowledge that the turn it names does not
 * exist. `queued` would assert a queue Vant lacks and `none` would deny a
 * contract that reading `lib/msg.js` does verify.
 *
 * Writes go through Vant's `/bridges` HTTP door when `BRIDGESTRUCT_VANT_BASE`
 * is set: `send` posts to `/bridges/<lane>/send` and `start` posts to
 * `/bridges/<lane>/start`, both with the Vant key from the capability gate as
 * `x-api-key`. That removes the need for an in-process sandbox write grant.
 * Reads (`list`, `read`, `status`) stay in-process. With no base URL, writes
 * keep the in-process path and its honest sandbox refusal; there is no silent
 * fallback to HTTP.
 */
import { createInProcessVant } from '../connectors/vant.ts';
import { createVantHttp } from '../connectors/vant-http.ts';
import type { VantHttp } from '../connectors/vant-http.ts';
import { redactString } from '../redact.ts';
import { outcomeFor, refusalReason } from '../services/delivery.ts';
import { describeLanePath, laneMembers, resolveLanePath } from '../services/vant-lane.ts';
import type { LanePath, LaneRef, LaneTree } from '../services/vant-lane.ts';
import { BridgeError, CapabilityError, RateLimitError, UsageError } from '../types.ts';
import type {
  AdapterContext,
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  DelegateInput,
  NativeLaunch,
  ReadOptions,
  SendOptions,
  SendResult,
  StartInput,
  StartedConversation,
  SubscribeOptions,
  Subscription,
} from '../types.ts';
import type { VantAgentRecord, VantInProcess, VantMessageRecord } from '../connectors/vant.ts';

export const VANT_NAME = 'vant';

/** A lane is a live agent, so every read and write call has a target. */
const CAPABILITIES: BridgeCapabilities = {
  list: true,
  read: true,
  send: true,
  start: true,
  status: true,
};

const RUNNING_STATES = new Set(['working', 'running', 'retrying', 'starting']);
const STOPPED_STATES = new Set(['idle', 'paused', 'expired', 'rejected', 'done', 'failed']);

export function runningFromVantState(state: string): boolean | null {
  const value = state.toLowerCase();
  if (RUNNING_STATES.has(value)) return true;
  if (STOPPED_STATES.has(value)) return false;
  return null;
}

const LANE_ENV = 'BRIDGESTRUCT_VANT_LANE';
const CHANNEL_ENV = 'BRIDGESTRUCT_VANT_CHANNEL';
const BASE_ENV = 'BRIDGESTRUCT_VANT_BASE';
const DEFAULT_CHANNEL_PREFIX = 'lane';

/**
 * `Acme Corp/Engineering/Frontend` -> `{ org, dept, team }`.
 *
 * Order is the orgchart's own: org, then dept, then team, then role, then
 * agent. A path longer than five levels is a usage error, not a guess.
 */
export function parseLaneRef(value: string): LaneRef {
  const parts = value
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new UsageError(
      `${LANE_ENV} is empty: name a lane path such as "Acme Corp/Engineering/Frontend"`,
    );
  }
  if (parts.length > 5) {
    throw new UsageError(
      `${LANE_ENV} has ${parts.length} levels; a Vant lane path is org/dept/team/role/agent at most`,
    );
  }
  const [org, dept, team, role, agent] = parts;
  return { org, dept, team, role, agent };
}

export interface VantBridgeOptions {
  /** A connector to use instead of loading Vant in this process (tests, embedding). */
  readonly vant?: VantInProcess;
  /** The lane path, overriding `BRIDGESTRUCT_VANT_LANE`. */
  readonly lane?: string;
  /** Channel prefix for an agent's inbox, overriding `BRIDGESTRUCT_VANT_CHANNEL`. */
  readonly channel?: string;
  /** Vant's `/bridges` door base URL, overriding `BRIDGESTRUCT_VANT_BASE`. */
  readonly baseUrl?: string;
}

export function createVantBridge(ctx: AdapterContext, options: VantBridgeOptions = {}): Bridge {
  let connector: VantInProcess | undefined = options.vant;
  const vant = (): VantInProcess => {
    if (!connector) connector = createInProcessVant();
    return connector;
  };

  let resolved: { readonly tree: LaneTree; readonly path: LanePath } | undefined;

  const baseSetting = (): string | undefined => {
    const raw = options.baseUrl ?? ctx.env[BASE_ENV];
    const trimmed = raw?.trim() ?? '';
    return trimmed === '' ? undefined : trimmed.replace(/\/+$/, '');
  };

  const keyFor = (capability: 'send' | 'start'): string => {
    if (!ctx.gate) throw new BridgeError('vant bridge has no capability gate', 'config');
    return ctx.gate.keyFor(VANT_NAME, capability, CAPABILITIES);
  };

  /** The door connector, with the key the gate released for this capability. */
  function door(capability: 'send' | 'start'): { http: VantHttp; key: string } {
    const baseUrl = baseSetting();
    if (!baseUrl) {
      throw new BridgeError(`${VANT_NAME} has no door base URL: set ${BASE_ENV}`, 'config');
    }
    const key = keyFor(capability);
    return { http: createVantHttp({ baseUrl, apiKey: key, fetch: ctx.fetch }), key };
  }

  /** Keep a door error's class, code and status, and never let its key through. */
  function redactDoorError(error: unknown, key: string): unknown {
    if (error instanceof RateLimitError) {
      return new RateLimitError(redactString(error.message, [key]), error.retryAfterMs);
    }
    if (error instanceof BridgeError) {
      return new BridgeError(redactString(error.message, [key]), error.code, error.status);
    }
    if (error instanceof Error) {
      return new BridgeError(redactString(error.message, [key]), 'network');
    }
    return error;
  }

  async function callDoor<T>(key: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw redactDoorError(error, key);
    }
  }

  /**
   * The positional id address the door parses: org, dept, team, role, agent.
   * Ancestors missing from the resolved path are filled from the tree, so a
   * lane named as org/team still carries its dept in the right slot.
   */
  function positionalLane(tree: LaneTree, path: LanePath): string[] {
    const byId = new Map(tree.lanes.map((lane) => [lane.id, lane]));
    const slots: Record<string, string | undefined> = {
      org: path.org,
      dept: path.dept,
      team: path.team,
      role: path.role,
    };
    let current = byId.get(path.role ?? path.team ?? path.dept ?? path.org);
    while (current) {
      if (!slots[current.kind]) slots[current.kind] = current.id;
      current = current.parent ? byId.get(current.parent) : undefined;
    }
    return [slots.org, slots.dept, slots.team, slots.role].filter(
      (segment): segment is string => typeof segment === 'string' && segment !== '',
    );
  }

  /** The door's roster knows the full positional address of each live agent. */
  async function doorAddressForAgent(http: VantHttp, id: string): Promise<string[]> {
    const lanes = await http.lanes();
    const found = lanes.find((lane) => lane.agent === id);
    const address = found?.address;
    if (typeof address !== 'string' || address === '') {
      throw new BridgeError(`the Vant door roster has no lane for agent ${id}`, 'E_VANT_NOT_FOUND');
    }
    const segments = address.split('|').filter((segment) => segment !== '');
    if (segments.length === 0) {
      throw new BridgeError(`the Vant door roster gave an empty lane address for agent ${id}`, 'E_VANT_SHAPE');
    }
    return segments;
  }

  const laneSetting = (): string => {
    const raw = options.lane ?? ctx.env[LANE_ENV];
    if (!raw || raw.trim() === '') {
      throw new UsageError(
        `${VANT_NAME} needs a lane: set ${LANE_ENV} to an orgchart path such as "Acme Corp/Engineering/Frontend"`,
      );
    }
    return raw;
  };

  const channelSetting = (): string => {
    const raw = options.channel ?? ctx.env[CHANNEL_ENV];
    return raw && raw.trim() !== '' ? raw.trim() : DEFAULT_CHANNEL_PREFIX;
  };

  /** The lane, resolved once per bridge: names become ids at this edge only. */
  async function lane(): Promise<{ tree: LaneTree; path: LanePath }> {
    if (!resolved) {
      // The setting is read before Vant is loaded, so a missing lane is a usage
      // error even where Vant itself is absent.
      const ref = parseLaneRef(laneSetting());
      const tree = await vant().laneTree();
      resolved = { tree, path: resolveLanePath(tree, ref) };
    }
    return resolved;
  }

  const channelFor = (id: string): string => `${channelSetting()}:${id}`;

  const iso = (stamp: number | undefined): string =>
    typeof stamp === 'number' && Number.isFinite(stamp) ? new Date(stamp).toISOString() : '';

  function toMessage(agentId: string, record: VantMessageRecord): BridgeMessage {
    return {
      service: VANT_NAME,
      conversationId: agentId,
      id: record.id ?? `${agentId}:${record.timestamp ?? 0}:${(record.content ?? '').slice(0, 24)}`,
      role: record.from ?? 'agent',
      text: record.content ?? '',
      kind: 'message',
      timestamp: iso(record.timestamp),
      raw: record,
    };
  }

  function toState(agent: VantAgentRecord, id: string): ConversationState {
    const status = agent.state ?? 'unknown';
    const running = runningFromVantState(status);
    const stopped = running === false;
    const failed = status.toLowerCase() === 'failed';
    return {
      id,
      running,
      status,
      idle: stopped && !failed,
      // Vant resumes an idle lane when its channel speaks: no sandbox to lose.
      resumable: stopped && !failed,
      title: agent.name,
    };
  }

  function toSummary(agent: VantAgentRecord): ConversationSummary {
    return { id: agent.id, title: agent.name, status: agent.state };
  }

  async function list(): Promise<ConversationSummary[]> {
    const { tree, path } = await lane();
    const agents = await vant().listLanes(path);
    const members = new Map(laneMembers(tree, path).map((member) => [member.id, member]));
    return agents
      .filter((agent) => members.has(agent.id))
      .map((agent) => toSummary({ id: agent.id, name: agent.name, state: agent.state }));
  }

  async function status(id: string): Promise<ConversationState> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    return toState(await vant().status(id), id);
  }

  async function read(id: string, readOptions?: ReadOptions): Promise<ConversationRead> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    const state = await status(id);
    const limit = Math.max(1, Math.min(readOptions?.limit ?? 50, 100));
    const records = await vant().transcript(channelFor(id), limit);
    let messages = records.map((record) => toMessage(id, record));

    const cursor = readOptions?.cursor;
    if (cursor) {
      const at = messages.findIndex((message) => message.id === cursor);
      messages = at >= 0
        ? messages.slice(at + 1)
        : messages.filter((message) => message.timestamp !== '' && message.timestamp > cursor);
    }

    return {
      id,
      state,
      messages,
      cursor: messages.at(-1)?.id,
      hasMore: records.length === limit,
    };
  }

  /**
   * Put a message on the agent's channel.
   *
   * Vant publishes to every subscriber at once and keeps the message in the
   * channel, so there is no turn to wait for: the honest outcome is
   * `delivered`. `whenBusy: 'error'` still refuses a working agent, because the
   * caller asked for exactly that and Vant reports the state to check.
   */
  async function send(id: string, message: string, sendOptions?: SendOptions): Promise<SendResult> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    if (!message || message.trim() === '') throw new UsageError('message text is required');
    const policy = sendOptions?.whenBusy ?? 'queue';
    const viaDoor = baseSetting() !== undefined;
    // A bridge without a lane refuses before any call, whichever path writes.
    if (viaDoor) await lane();

    const before = await status(id);
    const busy = before.running === true;
    const stored: BridgeMessage = {
      service: VANT_NAME,
      conversationId: id,
      id: `${VANT_NAME}:${id}:${Date.now()}`,
      role: 'user',
      text: message,
      kind: 'message',
      timestamp: new Date().toISOString(),
      raw: { channel: channelFor(id), content: message },
    };

    if (busy && policy === 'error') {
      return {
        id,
        ok: false,
        delivery: 'refused',
        message: stored,
        reason: refusalReason(VANT_NAME, 'midstream'),
      };
    }

    if (viaDoor) {
      const { http, key } = door('send');
      const result = await callDoor(key, async () => {
        const address = await doorAddressForAgent(http, id);
        return http.sendLane(address, message, { author: 'bridgestruct' });
      });
      const raw = { channel: result.channel ?? channelFor(id), content: message, door: result };
      return {
        id,
        ok: true,
        delivery: outcomeFor(policy, false, 'midstream'),
        message: { ...stored, raw },
      };
    }

    await vant().send(channelFor(id), message, 'bridgestruct');
    return { id, ok: true, delivery: outcomeFor(policy, false, 'midstream'), message: stored };
  }

  async function start(input: StartInput): Promise<StartedConversation> {
    if (!input.message || input.message.trim() === '') {
      throw new UsageError('message text is required');
    }
    const repository = input.repository?.trim();
    if (repository && repository !== '-') {
      throw new UsageError(
        `${VANT_NAME} has no repository: a Vant lane is an agent in an orgchart, not a checkout. Omit repository, or pass "-".`,
      );
    }
    const { tree, path } = await lane();
    if (!path.team) {
      throw new UsageError(
        `${VANT_NAME} starts a lane inside a team: ${LANE_ENV} must name a team (org/dept/team), got ${describeLanePath(path)}`,
      );
    }

    if (baseSetting() !== undefined) {
      const { http, key } = door('start');
      const name = `${VANT_NAME}-${Date.now().toString(36)}`;
      const started = await callDoor(key, () => http.startLane(positionalLane(tree, path), { name }));
      const agentId = started.agent?.id;
      if (typeof agentId !== 'string' || agentId === '') {
        throw new BridgeError('Vant door start returned no agent id', 'E_VANT_SHAPE');
      }
      await callDoor(key, async () => {
        const address = await doorAddressForAgent(http, agentId);
        await http.sendLane(address, input.message, { author: 'bridgestruct' });
      });
      return { id: agentId, state: await status(agentId) };
    }

    const spawned = await vant().spawn({
      name: `${VANT_NAME}-${Date.now().toString(36)}`,
      team: path.team,
      roleId: path.role,
    });
    await vant().send(channelFor(spawned.id), input.message, 'bridgestruct');
    return { id: spawned.id, state: await status(spawned.id) };
  }

  /**
   * Vant's bus pushes: a subscriber runs when the message is published. So this
   * bridge forwards as messages arrive instead of polling, and `close()` stops
   * forwarding. Vant's bus has no unsubscribe, so the handler stays registered
   * in the process - that part is Vant's, and saying otherwise would be a
   * promise this adapter cannot keep.
   */
  async function subscribe(
    id: string,
    onMessage: (message: BridgeMessage) => void,
    subscribeOptions?: SubscribeOptions,
  ): Promise<Subscription> {
    let closed = false;
    await vant().subscribe(channelFor(id), (record) => {
      if (closed || subscribeOptions?.signal?.aborted) return;
      try {
        onMessage(toMessage(id, record));
      } catch (error) {
        subscribeOptions?.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return {
      get closed() {
        return closed;
      },
      async close() {
        closed = true;
      },
    };
  }

  /** A pooled child is reused by exact title, which for Vant is the lane name. */
  async function findByTitle(title: string): Promise<ConversationSummary | undefined> {
    const wanted = title.trim();
    if (!wanted) return undefined;
    const matches = (await list()).filter((summary) => summary.title === wanted);
    if (matches.length > 1) {
      throw new BridgeError(
        `${VANT_NAME} has ${String(matches.length)} lanes named "${wanted}" (${matches
          .map((summary) => summary.id)
          .join(', ')}). A title has to name one lane: pick a more specific one.`,
        'ambiguous_title',
      );
    }
    return matches[0];
  }

  /**
   * A native child launch, in this process.
   *
   * Vant's `agents.spawn` takes a `parent`, and the child's capabilities are
   * minted as parent ∩ request (`lib/agents/core.js`), so the attenuation that
   * makes a native delegation safe is Vant's own. What Vant does not have is a
   * worktree: `isolation` is native-only, and this native launch does not offer
   * one, so asking for it refuses by name instead of running shared.
   */
  async function launchChild(input: DelegateInput): Promise<NativeLaunch> {
    if (!input.parentId) {
      throw new UsageError(
        `${VANT_NAME} spawns a child through a named parent, so the capability set can be attenuated: pass parentId`,
      );
    }
    if (input.isolation === 'worktree') {
      throw new CapabilityError(
        `${VANT_NAME} has no worktree isolation: agents.spawn takes a parent, a team and a role, not a git tree. Pass isolation: 'shared', or use the pool.`,
      );
    }
    const { path } = await lane();
    if (!path.team) {
      throw new UsageError(
        `${VANT_NAME} starts a child inside a team: ${LANE_ENV} must name a team, got ${describeLanePath(path)}`,
      );
    }
    const title = input.title?.trim();
    const spawned = await vant().spawn({
      name: title && title !== '' ? title : `${VANT_NAME}-child-${Date.now().toString(36)}`,
      team: path.team,
      roleId: path.role,
      parent: input.parentId,
    });
    await vant().send(channelFor(spawned.id), input.task, 'bridgestruct');
    return { conversationId: spawned.id, title: spawned.name };
  }

  return {
    name: VANT_NAME,
    implemented: true,
    capabilities: CAPABILITIES,
    // Vant's bus pushes in-process; there is no HTTP webhook to receive.
    inbound: 'none',
    delivery: 'midstream',
    subagents: 'native',
    launchChild,
    findByTitle,
    list,
    read,
    send,
    start,
    status,
    subscribe,
  };
}
