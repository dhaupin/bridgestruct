/**
 * The bridge contract. Every adapter turns one service's API into these
 * shapes, so a consumer writes one loop and talks to every service, in either
 * direction.
 */

/**
 * The process environment a context reads. `process.env` satisfies it, and so
 * does a plain object, so a test or an embedder never needs Node's global types.
 */
export type EnvMap = Readonly<Record<string, string | undefined>>;

/** `process.platform`'s values, spelled here so the public types do not need `@types/node`. */
export type Platform =
  | 'aix'
  | 'android'
  | 'darwin'
  | 'freebsd'
  | 'haiku'
  | 'linux'
  | 'openbsd'
  | 'sunos'
  | 'win32'
  | 'cygwin'
  | 'netbsd';

export interface BridgeCapabilities {
  readonly list: boolean;
  readonly read: boolean;
  readonly send: boolean;
  readonly start: boolean;
  readonly status: boolean;
}

export type BridgeCapability = keyof BridgeCapabilities;

export const BRIDGE_CAPABILITIES: readonly BridgeCapability[] = [
  'list',
  'read',
  'send',
  'start',
  'status',
];

/**
 * How a service can deliver inbound messages. Only `poll` is implemented today
 * (OpenHands); `webhook` is a declared seam with no endpoint behind it.
 */
export type InboundMode = 'poll' | 'webhook' | 'none';

/**
 * How a service takes a message while a turn is already running.
 *
 * - `midstream`: the message lands inside the running turn and the agent sees
 *   it now (OpenHands).
 * - `queued`: the service holds the message until the turn ends (Freebuff, by
 *   its documented behaviour; no contract is verified yet, so its slot declares
 *   `none`).
 * - `none`: the service has no verified contract, so nothing is claimed.
 */
export type DeliveryMode = 'midstream' | 'queued' | 'none';

/**
 * What the caller wants done when the agent is mid-turn. The caller chooses;
 * the adapter never decides on its own.
 *
 * - `queue` (default): the message waits for the turn to end.
 * - `inject`: the message goes into the running turn. A service that cannot do
 *   that refuses, naming itself; it never queues silently.
 * - `error`: send nothing and report the refusal, so the caller can retry later.
 * - `wait`: wait for the running turn to end and the lane to become idle, then
 *   deliver and resume it.
 */
export type BusyPolicy = 'inject' | 'queue' | 'error' | 'wait';

export interface SendOptions {
  /** What to do when the agent is mid-turn. Default `queue`. */
  readonly whenBusy?: BusyPolicy;
}

/**
 * What actually happened to one send, so a caller can tell the four cases apart
 * without reading logs.
 *
 * - `delivered`: accepted, and the agent was not mid-turn.
 * - `queued`: accepted, and the service will handle it when the turn ends.
 * - `injected`: accepted into a turn that was already running.
 * - `refused`: nothing was sent, and `reason` says why.
 */
export type DeliveryOutcome = 'delivered' | 'queued' | 'injected' | 'refused';

export interface ConversationSummary {
  readonly id: string;
  readonly title?: string;
  readonly status?: string;
  readonly repository?: string;
  readonly branch?: string;
  readonly updatedAt?: string;
}

export type MessageKind = 'message' | 'action' | 'final';

/**
 * One message in the normal shape every adapter produces.
 *
 * `service` and `conversationId` are filled in by the adapter, so a router can
 * carry a message across bridges without guessing where it came from. `raw` is
 * the service's own payload, untouched, for a caller that needs a field the
 * normal shape does not carry. `timestamp` is ISO 8601, or `''` when the
 * service gave none.
 */
export interface BridgeMessage {
  readonly service: string;
  readonly conversationId: string;
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly kind: MessageKind;
  readonly timestamp: string;
  readonly raw: unknown;
}

export interface ConversationState {
  readonly id: string;
  /** `true` = running, `false` = finished, `null` = the service said something else. */
  readonly running: boolean | null;
  /** The raw status string from the service. */
  readonly status: string;
  readonly sandbox?: string;
  /**
   * The agent is stopped and the sandbox is still alive: a `send` resumes it.
   * `false` when the agent is running, or when the sandbox is gone and nothing
   * can be resumed.
   */
  readonly idle?: boolean;
  /** The service will accept a send now and resume the agent. */
  readonly resumable?: boolean;
  /** The service's own idea of the newest activity, ISO 8601, when it gives one. */
  readonly lastActivityAt?: string;
  readonly title?: string;
  readonly repository?: string;
  readonly branch?: string;
}

export interface ConversationRead {
  readonly id: string;
  readonly state: ConversationState;
  /** Messages in chronological order (oldest first). A final answer is `kind: 'final'`. */
  readonly messages: readonly BridgeMessage[];
  readonly finalAnswer?: string;
  /** Pass this as `ReadOptions.cursor` to read only what arrived after it. */
  readonly cursor?: string;
  /** `true` when the service has more messages beyond this page. */
  readonly hasMore?: boolean;
}

export interface ListOptions {
  /** Maximum conversations to return. */
  readonly limit?: number;
}

export interface ReadOptions {
  /** How many messages to return. Default 3 (newest page), 100 with a cursor. */
  readonly limit?: number;
  /** How many events to read from the service per page. Default and maximum 100. */
  readonly eventLimit?: number;
  /**
   * Return only messages after this cursor: a message id, or an ISO 8601
   * timestamp. A message id is exact; a timestamp is strictly-after and can
   * skip a sibling with the same timestamp.
   */
  readonly cursor?: string;
  /** Pages of events to walk when a cursor is given. Default 3. */
  readonly maxPages?: number;
}

export interface StartInput {
  /** Repository in `owner/name` form. Omit or pass `-` for a conversation without one. */
  readonly repository?: string;
  readonly message: string;
}

export interface StartedConversation {
  readonly id: string;
  readonly state?: ConversationState;
}

export interface SendResult {
  readonly id: string;
  readonly ok: boolean;
  /** What happened to this message. */
  readonly delivery: DeliveryOutcome;
  /**
   * The message as it was stored in the outbox and handed to the service. On a
   * refusal it is the message that would have been sent, and it is not in the
   * outbox, because nothing was delivered.
   */
  readonly message: BridgeMessage;
  /** Why a refusal happened, when `delivery` is `refused`. */
  readonly reason?: string;
  /**
   * The agent was idle and came back within the resume timeout. Absent when the
   * bridge did not wait (a live agent, or `RESUME_TIMEOUT_MS=0`).
   */
  readonly resumed?: boolean;
  /** How long the wait lasted, in ms. Absent when the bridge did not wait. */
  readonly waitedMs?: number;
  /**
   * A plain warning for the caller, for example that a midstream delivery may
   * be recorded without starting a turn.
   */
  readonly warning?: string;
  /**
   * `true` when the send is known to have started or continued a turn.
   * `false` when the text was accepted but no turn was seen; the caller can
   * look at the lane state and send again as a good-faith try.
   */
  readonly started?: boolean;
}

/**
 * Where a subscription keeps its cursor between polls. The default is in
 * memory; `createFileCursorStore` keeps it across runs.
 */
export interface MessageStore {
  get(key: string): string | undefined | Promise<string | undefined>;
  set(key: string, value: string): void | Promise<void>;
}

export interface SubscribeOptions {
  /** Start after this cursor. Default: the stored cursor, else the newest message. */
  readonly cursor?: string;
  /** Poll interval in ms. Default 5000. */
  readonly intervalMs?: number;
  /** Backoff ceiling in ms. Default 60000. */
  readonly maxIntervalMs?: number;
  /** Multiplier applied to the interval after a failure. Default 2. */
  readonly backoffFactor?: number;
  /** Messages to read per poll. Default 100. */
  readonly limit?: number;
  /**
   * While nothing arrives, read the conversation state on this cadence. Default
   * from `BRIDGESTRUCT_<SERVICE>_HEARTBEAT_MS`; `0` turns it off.
   */
  readonly heartbeatMs?: number;
  /**
   * How long the conversation must be quiet before the first heartbeat. Default
   * from `BRIDGESTRUCT_<SERVICE>_IDLE_AFTER_MS`; `0` probes from the start.
   */
  readonly idleAfterMs?: number;
  /** Each heartbeat's state, so a caller can see an agent stop without a message. */
  readonly onState?: (state: ConversationState) => void;
  readonly signal?: AbortSignal;
  /** A failed poll: the loop backs off and keeps going. */
  readonly onError?: (error: Error) => void;
}

export interface Subscription {
  readonly closed: boolean;
  /** Stop the loop, clear the pending timer and wait for the last poll to finish. */
  close(): Promise<void>;
}

export interface Bridge {
  readonly name: string;
  readonly implemented: boolean;
  readonly capabilities: BridgeCapabilities;
  /** How this service can deliver inbound messages today. */
  readonly inbound: InboundMode;
  /** How this service takes a message while a turn is already running. */
  readonly delivery: DeliveryMode;
  /** How this service can run a child agent for a delegated task. */
  readonly subagents: SubagentMode;
  /**
   * The native child launch, when the service can make one with this key.
   * Present on a bridge that declares `subagents: 'native'`; it refuses with a
   * `CapabilityError` when the service offers the tool but not to this caller.
   */
  launchChild?(input: DelegateInput): Promise<NativeLaunch>;
  /**
   * Find a conversation by its exact title, for the pool's reuse rule. Absent
   * when the service cannot search by title.
   */
  findByTitle?(title: string): Promise<ConversationSummary | undefined>;
  list(options?: ListOptions): Promise<ConversationSummary[]>;
  read(id: string, options?: ReadOptions): Promise<ConversationRead>;
  send(id: string, message: string, options?: SendOptions): Promise<SendResult>;
  start(input: StartInput): Promise<StartedConversation>;
  status(id: string): Promise<ConversationState>;
  /** Poll (or later, listen) for new messages on one conversation. */
  subscribe(
    id: string,
    onMessage: (message: BridgeMessage) => void,
    options?: SubscribeOptions,
  ): Promise<Subscription>;
}

/**
 * What a gate would answer, without handing the key over. A dry run asks this
 * and never `keyFor`, so a broker-backed gate can plan a call it would refuse.
 */
export interface GateVerdict {
  readonly ok: boolean;
  readonly source?: 'env' | 'file' | 'override';
  /** The env var a caller would set, so a refusal names its fix. */
  readonly envVar?: string;
  readonly reason?: string;
}

/**
 * The one place a key is handed out. A bridge declares its capabilities, and
 * the gate releases the key only for a call it declared.
 */
export interface CapabilityGate {
  keyFor(service: string, capability: BridgeCapability, declared: BridgeCapabilities): string;
  hasKey(service: string): boolean;
  /** Optional: the verdict a plan reads. Absent means the plan can only ask `hasKey`. */
  planFor?(service: string, capability: BridgeCapability, declared: BridgeCapabilities): GateVerdict;
}

/** What this process sent, so a router can tell a new message from its own. */
export interface Outbox {
  append(message: BridgeMessage): void;
  has(messageId: string): boolean;
  hasText(service: string, text: string): boolean;
  list(service?: string): readonly BridgeMessage[];
  clear(): void;
  readonly size: number;
}

/**
 * The clock a bridge reads. Default is the global one; a test injects its own so
 * a resume wait or a poller runs without real time passing.
 */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Context every adapter receives. Tests inject a fake fetch, home and store. */
export interface AdapterContext {
  readonly env: EnvMap;
  readonly fetch: typeof fetch;
  readonly homedir: string;
  readonly platform: Platform;
  readonly appData?: string;
  readonly configDir?: string;
  readonly warn: (message: string) => void;
  /** Explicit key override for a single-service context (tests, embedding). */
  readonly key?: string;
  /** Cursor store for `subscribe`. Default: in memory. */
  readonly store?: MessageStore;
  /** Where `send` records what it sent. Default: one per context. */
  readonly outbox?: Outbox;
  /** The capability gate. Default: `createKeyGate` over this context. */
  readonly gate?: CapabilityGate;
  /** Time. Default: `Date.now` and a real timer. */
  readonly clock?: Clock;
}

export type BridgeFactory = (context: AdapterContext) => Bridge;

export class BridgeError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(message: string, code: string, status?: number) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
  }
}

export class UsageError extends BridgeError {
  constructor(message: string) {
    super(message, 'usage');
    this.name = 'UsageError';
  }
}

export class MissingKeyError extends BridgeError {
  constructor(message: string) {
    super(message, 'missing_key');
    this.name = 'MissingKeyError';
  }
}

export class UnsupportedError extends BridgeError {
  constructor(message: string) {
    super(message, 'unsupported');
    this.name = 'UnsupportedError';
  }
}

export class NotFoundError extends BridgeError {
  constructor(message: string) {
    super(message, 'not_found');
    this.name = 'NotFoundError';
  }
}

/**
 * The service asked us to slow down. `retryAfterMs` is the wait it named, when
 * it named one; a caller that cannot wait should park the message rather than
 * drop it.
 */
export class RateLimitError extends BridgeError {
  readonly retryAfterMs?: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message, 'rate_limit', 429);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** The caller asked for a delivery this service cannot make, for example `inject`. */
export class CapabilityError extends BridgeError {
  constructor(message: string) {
    super(message, 'capability');
    this.name = 'CapabilityError';
  }
}

/**
 * How a service can run a child agent for a delegated task.
 *
 * `native` - the service launches the child itself (a sandbox tool, or an API
 * call that starts a linked conversation). `pool` - bridgestruct runs the child
 * as its own conversation through the ordinary bridge calls, which works on any
 * adapter that can `send` or `start`. `none` - this adapter cannot delegate.
 */
export type SubagentMode = 'native' | 'pool' | 'none';

/** What the caller wants: the service's own path, bridgestruct's, or either. */
export type DelegatePolicy = 'native' | 'pool' | 'auto';

/** Which path actually ran. A fallback reports `pool`. */
export type DelegatePath = 'native' | 'pool';

/** Where a delegated task stands. */
export type DelegateState = 'running' | 'done' | 'failed' | 'cancelled';

/** Fields a brief is built from. The child has none of the caller's history. */
export interface BriefFields {
  readonly goal: string;
  readonly context?: string;
  readonly constraints?: readonly string[];
  readonly paths?: readonly string[];
  /** How the child should report back. Defaults to a short summary. */
  readonly report?: string;
}

export interface DelegateInput {
  /** The brief. Use `buildBrief` so it is self-contained. */
  readonly task: string;
  /** A stable title. The pool reuses a conversation with this exact title. */
  readonly title?: string;
  /** Workspace isolation for a native child: a git worktree or the shared tree. */
  readonly isolation?: 'worktree' | 'shared';
  readonly policy?: DelegatePolicy;
  /** Repository for a pooled child's new conversation, when it starts one. */
  readonly repository?: string;
  /** The parent conversation, when the native path needs one. */
  readonly parentId?: string;
}

/** What a native launch returns before the child has finished. */
export interface NativeLaunch {
  readonly conversationId: string;
  readonly title?: string;
  readonly url?: string;
}

export interface DelegateResult {
  /** Which path ran. `pool` after a native refusal, with `fallbackReason` set. */
  readonly path: DelegatePath;
  readonly service: string;
  readonly conversationId: string;
  readonly state: DelegateState;
  /** The child's final answer, once it has one. */
  readonly answer?: string;
  /** Why a native attempt fell through to the pool. */
  readonly fallbackReason?: string;
  /** The pool reused a conversation with this title instead of starting one. */
  readonly reused?: boolean;
  readonly title?: string;
  readonly url?: string;
  /** Why the task failed, when it did. */
  readonly reason?: string;
}

/** The handle `delegate` returns: the child exists, so it can be asked about. */
export interface DelegateHandle {
  readonly path: DelegatePath;
  readonly service: string;
  readonly conversationId: string;
  /** One read of the child's state, without waiting. */
  status(): Promise<DelegateResult>;
  /** Wait for the final answer, up to `waitMs`. */
  result(options?: { readonly waitMs?: number }): Promise<DelegateResult>;
  /** Stop the child, when the service can. Throws `UnsupportedError` when not. */
  cancel(): Promise<void>;
}
