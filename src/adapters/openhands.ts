/**
 * OpenHands Cloud adapter: translation only.
 *
 * This file maps the service's payloads into the normal bridge shapes and
 * composes a connector for the calls. It opens no socket, reads no file and
 * owns no timer: the connector dials, the gate releases the key, and
 * `services/subscribe.ts` runs the loop.
 */
import { systemClock } from '../clock.ts';
import { createHttpClient } from '../connectors/http.ts';
import { sandboxAlive } from '../services/sandbox.ts';
import {
  assertInjectable,
  DEFAULT_BUSY_POLICY,
  MIDSTREAM_WARNING,
  outcomeFor,
  refusalReason,
} from '../services/delivery.ts';
import { createOpenHandsConnector } from '../connectors/openhands.ts';
import type { OpenHandsConnector } from '../connectors/openhands.ts';
import { asString, clampInt, contentText, isRecord } from '../json.ts';
import { redactString } from '../redact.ts';
import { createMemoryCursorStore } from '../services/cursor-store.ts';
import { waitForIdle, waitForResume } from '../services/resume.ts';
import { startPoller, timersFromClock } from '../services/subscribe.ts';
import { createSettings, endpointSettings } from '../settings.ts';
import { BridgeError, CapabilityError, NotFoundError, UsageError } from '../types.ts';
import type {
  AdapterContext,
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  DeliveryMode,
  ListOptions,
  ReadOptions,
  SendOptions,
  SendResult,
  StartInput,
  StartedConversation,
  SubscribeOptions,
  Subscription,
} from '../types.ts';

export const OPENHANDS_NAME = 'openhands';
/** OpenHands accepts a message inside a running turn. */
const DELIVERY: DeliveryMode = 'midstream';
const DEFAULT_BASE = 'https://app.all-hands.dev';
const MAX_EVENT_LIMIT = 100;
const MAX_PAGES = 20;

const CAPABILITIES: BridgeCapabilities = {
  list: true,
  read: true,
  send: true,
  start: true,
  status: true,
};

const RUNNING_STATUSES = new Set([
  'running',
  'working',
  'starting',
  'pending',
  'queued',
  'resuming',
  'waiting',
  'busy',
]);

const FINISHED_STATUSES = new Set([
  'finished',
  'completed',
  'done',
  'stopped',
  'idle',
  'error',
  'failed',
  'stuck',
  'cancelled',
  'canceled',
  'terminated',
]);

export { sandboxAlive };

const FAILED_STATUSES = new Set([
  'error',
  'failed',
  'stuck',
  'cancelled',
  'canceled',
  'terminated',
]);

/** Why a lane cannot take a send, or `undefined` when it can. */
function unusableReason(state: ConversationState): string | undefined {
  const status = state.status.toLowerCase();
  if (FAILED_STATUSES.has(status)) return `failed (status: ${state.status})`;
  if (state.sandbox !== undefined && sandboxAlive(state.sandbox) === false) {
    return `gone (sandbox: ${state.sandbox})`;
  }
  if (state.running === false && state.idle === false && state.sandbox !== undefined) {
    return `gone (sandbox: ${state.sandbox})`;
  }
  return undefined;
}

export function runningFromStatus(status: string): boolean | null {
  const value = status.toLowerCase();
  if (RUNNING_STATUSES.has(value)) return true;
  if (FINISHED_STATUSES.has(value)) return false;
  return null;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function isTimestampCursor(value: string): boolean {
  return ISO_TIMESTAMP.test(value);
}

/** A stable id for an event the service did not give one. */
function fallbackId(parts: readonly string[]): string {
  let hash = 5381;
  const joined = parts.join('\u0000');
  for (let index = 0; index < joined.length; index += 1) {
    hash = ((hash << 5) + hash + joined.charCodeAt(index)) >>> 0;
  }
  return `local-${hash.toString(16)}`;
}

function toSummary(item: unknown): ConversationSummary | undefined {
  if (!isRecord(item)) return undefined;
  const id = asString(item.id);
  if (!id) return undefined;
  const summary: {
    id: string;
    title?: string;
    status?: string;
    repository?: string;
    branch?: string;
    updatedAt?: string;
  } = { id };
  const title = asString(item.title);
  if (title) summary.title = title;
  const status = asString(item.execution_status) ?? asString(item.status);
  if (status) summary.status = status;
  const repository = asString(item.selected_repository) ?? asString(item.repository);
  if (repository) summary.repository = repository;
  const branch = asString(item.selected_branch);
  if (branch) summary.branch = branch;
  const updatedAt = asString(item.updated_at) ?? asString(item.created_at);
  if (updatedAt) summary.updatedAt = updatedAt;
  return summary;
}

export function toState(record: Record<string, unknown>, fallback: string): ConversationState {
  const status = asString(record.execution_status) ?? asString(record.status) ?? 'unknown';
  const running = runningFromStatus(status);
  const sandbox = asString(record.sandbox_status);
  const alive = sandboxAlive(sandbox);
  const state: {
    id: string;
    running: boolean | null;
    status: string;
    sandbox?: string;
    idle?: boolean;
    resumable?: boolean;
    lastActivityAt?: string;
    title?: string;
    repository?: string;
    branch?: string;
  } = {
    id: asString(record.id) ?? fallback,
    running,
    status,
  };
  if (sandbox) state.sandbox = sandbox;
  // "Stopped, but the box is alive" is the state a caller otherwise has to
  // guess at: the agent is not running and a send will wake it.
  if (running === false && alive === true) {
    state.idle = true;
    state.resumable = true;
  } else if (running === true || alive === false) {
    state.idle = false;
    state.resumable = false;
  }
  const updatedAt = asString(record.updated_at);
  if (updatedAt) state.lastActivityAt = updatedAt;
  const title = asString(record.title);
  if (title) state.title = title;
  const repository = asString(record.selected_repository) ?? asString(record.repository);
  if (repository) state.repository = repository;
  const branch = asString(record.selected_branch);
  if (branch) state.branch = branch;
  return state;
}

/**
 * One event in the normal shape. `MessageEvent` is a message, a `finish`
 * observation is the final answer, and `ActionEvent` is an action.
 */
export function mapEvent(
  event: unknown,
  service: string,
  conversationId: string,
  secrets: readonly string[] = [],
): BridgeMessage | undefined {
  if (!isRecord(event)) return undefined;
  const kind = asString(event.kind);
  const timestamp = asString(event.timestamp) ?? '';
  const id = asString(event.id);

  const build = (role: string, text: string, messageKind: BridgeMessage['kind']): BridgeMessage => ({
    service,
    conversationId,
    id: id ?? fallbackId([service, conversationId, kind ?? '', timestamp, role, text]),
    role,
    text: redactString(text, secrets),
    kind: messageKind,
    timestamp,
    raw: event,
  });

  if (kind === 'MessageEvent') {
    const llm = isRecord(event.llm_message)
      ? event.llm_message
      : isRecord(event.message)
        ? event.message
        : {};
    const text = contentText(llm.content);
    if (text.trim() === '') return undefined;
    return build(asString(llm.role) ?? asString(event.source) ?? 'user', text, 'message');
  }

  if (kind === 'ObservationEvent' && event.tool_name === 'finish') {
    const observation = isRecord(event.observation) ? event.observation : {};
    const text = contentText(observation.content);
    if (text.trim() === '') return undefined;
    return build('agent', text, 'final');
  }

  if (kind === 'ActionEvent') {
    const summary = asString(event.summary);
    if (!summary) return undefined;
    const tool = asString(event.tool_name) ?? 'action';
    return build('agent', `[${tool}] ${summary}`, 'action');
  }

  return undefined;
}

function byTimestamp(a: BridgeMessage, b: BridgeMessage): number {
  if (a.timestamp === b.timestamp) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return a.timestamp < b.timestamp ? -1 : 1;
}

function dedupe(messages: readonly BridgeMessage[]): BridgeMessage[] {
  const seen = new Set<string>();
  const kept: BridgeMessage[] = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    kept.push(message);
  }
  return kept;
}

export interface OpenHandsBridgeOptions {
  /** The connector to use. Default: one over the injected transport. */
  readonly connector?: OpenHandsConnector;
}

interface Loaded {
  readonly record: Record<string, unknown>;
  readonly state: ConversationState;
  readonly secrets: readonly string[];
  readonly key: string;
}

export function createOpenHandsBridge(
  ctx: AdapterContext,
  options: OpenHandsBridgeOptions = {},
): Bridge {
  const settings = createSettings(ctx);
  const baseUrl = settings.text('OPENHANDS_BASE', DEFAULT_BASE).replace(/\/+$/, '');
  const connector =
    options.connector ??
    createOpenHandsConnector({
      baseUrl,
      http: createHttpClient({
        fetch: ctx.fetch,
        timeoutMs: settings.int('HTTP_TIMEOUT_MS', 30_000, 1_000, 300_000),
        retries: settings.int('HTTP_RETRIES', 0, 0, 5),
        retryDelayMs: settings.int('HTTP_RETRY_DELAY_MS', 500, 0, 60_000),
        allowedHosts: settings.list('ALLOWED_HOSTS'),
        allowPrivateHosts: settings.bool('ALLOW_PRIVATE_HOSTS', false),
      }),
    });
  const store = ctx.store ?? createMemoryCursorStore();
  const { gate, outbox } = ctx;
  const clock = ctx.clock ?? systemClock;
  const timers = timersFromClock(clock);
  const endpoint = endpointSettings(settings, OPENHANDS_NAME);

  function keyFor(capability: keyof BridgeCapabilities): string {
    if (!gate) throw new BridgeError('openhands bridge has no capability gate', 'config');
    return gate.keyFor(OPENHANDS_NAME, capability, CAPABILITIES);
  }

  async function load(id: string): Promise<Loaded> {
    const key = keyFor('read');
    const record = await connector.getConversation(key, id);
    const state = toState(record, id);
    const sessionKey = asString(record.session_api_key);
    return { record, state, secrets: sessionKey ? [key, sessionKey] : [key], key };
  }

  async function readNewest(loaded: Loaded, eventLimit: number, limit: number): Promise<ConversationRead> {
    const page = await connector.searchEvents(loaded.record, loaded.key, {
      limit: eventLimit,
      sort: 'TIMESTAMP_DESC',
    });
    const mapped = page.items
      .map((raw) => mapEvent(raw, OPENHANDS_NAME, loaded.state.id, loaded.secrets))
      .filter((message): message is BridgeMessage => message !== undefined);

    const finalAnswer = mapped.find((message) => message.kind === 'final')?.text;
    const messages = dedupe(mapped)
      .filter((message) => message.kind !== 'action')
      .sort(byTimestamp)
      .slice(-limit);

    const result: {
      id: string;
      state: ConversationState;
      messages: BridgeMessage[];
      finalAnswer?: string;
      cursor?: string;
      hasMore?: boolean;
    } = { id: loaded.state.id, state: loaded.state, messages, hasMore: page.nextPageId !== null };
    if (finalAnswer !== undefined) result.finalAnswer = finalAnswer;
    const last = messages.at(-1);
    if (last) result.cursor = last.id;
    return result;
  }

  /** Turn a cursor into a timestamp to filter from, and the id to skip. */
  async function resolveCursor(
    loaded: Loaded,
    cursor: string,
  ): Promise<{ after?: string; excludeId?: string; inclusive: boolean }> {
    if (isTimestampCursor(cursor)) return { after: cursor, inclusive: false };
    const events = await connector.getEventsById(loaded.record, loaded.key, [cursor]);
    const first = events[0];
    const timestamp = isRecord(first) ? asString(first.timestamp) : undefined;
    if (!timestamp) {
      throw new BridgeError(
        `cursor ${cursor} is neither a known message id nor an ISO timestamp`,
        'bad_cursor',
      );
    }
    return { after: timestamp, excludeId: cursor, inclusive: true };
  }

  async function readAfter(loaded: Loaded, readOptions: ReadOptions, eventLimit: number): Promise<ConversationRead> {
    const cursor = readOptions.cursor as string;
    const limit = clampInt(readOptions.limit, 100, 1, 500);
    const maxPages = clampInt(readOptions.maxPages, 3, 1, MAX_PAGES);
    const boundary = await resolveCursor(loaded, cursor);

    const collected: BridgeMessage[] = [];
    let pageId: string | undefined;
    let hasMore = false;

    for (let page = 0; page < maxPages; page += 1) {
      const result = await connector.searchEvents(loaded.record, loaded.key, {
        limit: eventLimit,
        sort: 'TIMESTAMP',
        ...(pageId ? { pageId } : {}),
        ...(boundary.after ? { timestampGte: boundary.after } : {}),
      });
      for (const raw of result.items) {
        const message = mapEvent(raw, OPENHANDS_NAME, loaded.state.id, loaded.secrets);
        if (message) collected.push(message);
      }
      pageId = result.nextPageId ?? undefined;
      hasMore = Boolean(pageId);
      if (!pageId || collected.length >= limit) break;
    }

    const messages = dedupe(collected)
      .filter((message) => message.kind !== 'action')
      .filter((message) => message.id !== boundary.excludeId)
      .filter((message) => {
        if (boundary.after === undefined) return true;
        return boundary.inclusive
          ? message.timestamp >= boundary.after
          : message.timestamp > boundary.after;
      })
      .sort(byTimestamp)
      .slice(0, limit);

    const out: {
      id: string;
      state: ConversationState;
      messages: BridgeMessage[];
      cursor?: string;
      hasMore?: boolean;
    } = { id: loaded.state.id, state: loaded.state, messages, hasMore };
    const last = messages.at(-1);
    if (last) out.cursor = last.id;
    return out;
  }

  async function list(listOptions?: ListOptions): Promise<ConversationSummary[]> {
    const key = keyFor('list');
    const limit = clampInt(listOptions?.limit, 20, 1, 100);
    const data = await connector.listConversations(key, limit);
    const items = Array.isArray(data)
      ? data
      : isRecord(data) && Array.isArray(data.items)
        ? data.items
        : [];
    const summaries: ConversationSummary[] = [];
    for (const item of items) {
      const summary = toSummary(item);
      if (summary) summaries.push(summary);
    }
    return summaries;
  }

  /**
   * Find a conversation by its exact title, for the pool's reuse rule.
   *
   * The service filters with `title__contains`, which is a substring match, so
   * the exact comparison happens here. Several exact matches are an error
   * rather than a guess: sending a brief to the wrong child looks like success.
   */
  async function findByTitle(title: string): Promise<ConversationSummary | undefined> {
    const wanted = title.trim();
    if (!wanted) throw new UsageError('findByTitle needs a title');
    const key = keyFor('list');
    const data = await connector.searchByTitle(key, wanted, 50);
    const items = Array.isArray(data)
      ? data
      : isRecord(data) && Array.isArray(data.items)
        ? data.items
        : [];
    const exact: ConversationSummary[] = [];
    for (const item of items) {
      const summary = toSummary(item);
      if (summary && summary.title === wanted) exact.push(summary);
    }
    if (exact.length > 1) {
      throw new BridgeError(
        `openhands has ${String(exact.length)} conversations titled "${wanted}" (${exact
          .map((summary) => summary.id)
          .join(', ')}). A title has to name one conversation: pick a more specific one.`,
        'ambiguous_title',
      );
    }
    return exact[0];
  }

  /**
   * The native child launch is declared but not available over this API.
   *
   * Verified against https://app.all-hands.dev/openapi.json on 2026-12-30: the
   * only child-launch operation is
   * `POST /api/v1/webhooks/conversations/{conversation_id}/children`, and it
   * authenticates with the `X-Access-Token` header of the sandbox that calls,
   * not the account API key. Its own description says it is "sent by the
   * start_child_conversation tool", and the child shares the parent's sandbox.
   * So the service can launch a child, and this key cannot: `auto` falls
   * through to the pool, which runs the child as its own conversation.
   */
  async function launchChild(): Promise<never> {
    throw new CapabilityError(
      'openhands launches a child from inside a running sandbox (the start_child_conversation tool, or POST /api/v1/webhooks/conversations/<id>/children with the sandbox X-Access-Token), which an account API key cannot call. Use policy "pool" or "auto": the child runs as its own conversation.',
    );
  }

  async function read(id: string, readOptions?: ReadOptions): Promise<ConversationRead> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    const loaded = await load(id);
    const eventLimit = clampInt(readOptions?.eventLimit, MAX_EVENT_LIMIT, 1, MAX_EVENT_LIMIT);
    if (readOptions?.cursor) return readAfter(loaded, readOptions, eventLimit);
    const limit = clampInt(readOptions?.limit, 3, 1, 100);
    return readNewest(loaded, eventLimit, limit);
  }

  /**
   * OpenHands takes a message mid-turn, so `whenBusy: 'inject'` is honoured
   * rather than refused, and `queue` (the default) still means "wait for the
   * turn", because that is what the caller asked for.
   *
   * A stopped agent with a live sandbox comes back when it gets a message, so
   * the send succeeds and then waits: `resumed` says whether it came back
   * inside the timeout. A timeout is not a failure, because the service
   * accepted the message; only the POST can fail.
   */
  async function send(id: string, message: string, options?: SendOptions): Promise<SendResult> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    if (!message || message.trim() === '') throw new UsageError('message text is required');
    const policy = options?.whenBusy ?? DEFAULT_BUSY_POLICY;
    // Refuse before the network call, so an `inject` this service cannot make
    // never costs a request and never looks like a queued message.
    if (policy === 'inject') assertInjectable(OPENHANDS_NAME, DELIVERY);

    const key = keyFor('send');
    let before = toState(await connector.getConversation(key, id), id);
    let busy = before.running === true;
    const now = clock.now();
    const stored: BridgeMessage = {
      service: OPENHANDS_NAME,
      conversationId: id,
      id: fallbackId([OPENHANDS_NAME, id, String(now), message]),
      role: 'user',
      text: redactString(message, [key]),
      kind: 'message',
      timestamp: new Date(now).toISOString(),
      raw: { content: [{ type: 'text', text: message }] },
    };

    if (busy && policy === 'error') {
      return {
        id,
        ok: false,
        delivery: 'refused',
        message: stored,
        reason: refusalReason(OPENHANDS_NAME, DELIVERY),
      };
    }

    // Look before act: a gone or failed lane cannot run a message, so say so
    // instead of recording text nobody will act on.
    const unusable = busy ? undefined : unusableReason(before);
    if (unusable) {
      return {
        id,
        ok: false,
        delivery: 'refused',
        message: stored,
        reason: `${OPENHANDS_NAME} lane ${id} is ${unusable}, so nothing was sent`,
      };
    }

    let waitedForIdle = false;
    if (busy && policy === 'wait') {
      const idle = await waitForIdle({
        probe: async () => toState(await connector.getConversation(key, id), id),
        timeoutMs: endpoint.resumeTimeoutMs,
        pollMs: endpoint.resumePollMs,
        clock,
      });
      if (!idle.idle) {
        const why = idle.state ? unusableReason(idle.state) : undefined;
        return {
          id,
          ok: false,
          delivery: 'refused',
          message: stored,
          reason: why
            ? `${OPENHANDS_NAME} lane ${id} is ${why}, so nothing was sent`
            : `${OPENHANDS_NAME} lane ${id} did not become idle within ${String(idle.waitedMs)}ms, so nothing was sent`,
        };
      }
      if (idle.state) before = idle.state;
      busy = false;
      waitedForIdle = true;
    }

    await connector.sendMessage(key, id, message);
    outbox?.append(stored);
    const delivery = outcomeFor(policy, busy, DELIVERY);

    if (busy) {
      return {
        id,
        ok: true,
        delivery,
        message: stored,
        warning: MIDSTREAM_WARNING,
        started: false,
      };
    }
    if (waitedForIdle || before.idle === true) {
      const outcome = await waitForResume({
        probe: async () => toState(await connector.getConversation(key, id), id),
        timeoutMs: endpoint.resumeTimeoutMs,
        pollMs: endpoint.resumePollMs,
        clock,
      });
      if (!outcome.waited) {
        return { id, ok: true, delivery, message: stored, started: outcome.resumed };
      }
      return {
        id,
        ok: true,
        delivery,
        message: stored,
        resumed: outcome.resumed,
        waitedMs: outcome.waitedMs,
        started: outcome.resumed,
      };
    }
    return { id, ok: true, delivery, message: stored };
  }

  async function start(input: StartInput): Promise<StartedConversation> {
    if (!input.message || input.message.trim() === '') {
      throw new UsageError('message text is required');
    }
    const key = keyFor('start');
    const record = await connector.startConversation(key, input);
    const id = asString(record.id) ?? asString(record.conversation_id);
    if (!id) throw new BridgeError('POST app-conversations response did not include an id', 'shape');
    return { id, state: toState(record, id) };
  }

  async function status(id: string): Promise<ConversationState> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    const key = keyFor('status');
    const record = await connector.getConversation(key, id);
    if (!isRecord(record)) throw new NotFoundError(`openhands conversation not found: ${id}`);
    return toState(record, id);
  }

  async function subscribe(
    id: string,
    onMessage: (message: BridgeMessage) => void,
    subscribeOptions?: SubscribeOptions,
  ): Promise<Subscription> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    keyFor('read');
    const storeKey = `${OPENHANDS_NAME}:${id}`;
    // With no cursor anywhere, the first poll would replay the conversation.
    // Record the newest message as the baseline instead.
    if (subscribeOptions?.cursor === undefined && (await store.get(storeKey)) === undefined) {
      const head = await read(id, { limit: 1 });
      if (head.cursor) await store.set(storeKey, head.cursor);
    }

    const heartbeatMs = subscribeOptions?.heartbeatMs ?? endpoint.heartbeatMs;
    return startPoller({
      storeKey,
      store,
      cursor: subscribeOptions?.cursor,
      intervalMs: subscribeOptions?.intervalMs ?? endpoint.pollMs,
      maxIntervalMs: subscribeOptions?.maxIntervalMs ?? endpoint.pollMaxMs,
      backoffFactor: subscribeOptions?.backoffFactor,
      heartbeatMs,
      idleAfterMs: endpoint.idleAfterMs,
      signal: subscribeOptions?.signal,
      onError: subscribeOptions?.onError,
      emit: onMessage,
      timers,
      ...(heartbeatMs > 0 && subscribeOptions?.onState
        ? {
            heartbeat: async () => {
              const state = await status(id);
              subscribeOptions.onState?.(state);
            },
          }
        : {}),
      poll: async (cursor) => {
        const result = await read(id, {
          cursor,
          limit: subscribeOptions?.limit ?? 100,
          maxPages: 1,
        });
        return { messages: result.messages, cursor: result.cursor };
      },
    });
  }

  return {
    name: OPENHANDS_NAME,
    implemented: true,
    capabilities: CAPABILITIES,
    inbound: 'poll',
    delivery: DELIVERY,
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
