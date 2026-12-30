/**
 * OpenHands Cloud adapter.
 *
 * Verified against https://app.all-hands.dev/openapi.json on 2026-12-30:
 * - list:    GET /api/v1/app-conversations/search?limit=N
 * - get:     GET /api/v1/app-conversations?ids=<id>   (returns an array)
 * - events:  <conversation_url>/events/search?limit=N&sort_order=TIMESTAMP_DESC
 *            with header X-Session-API-Key (limit max 100)
 * - send:    POST /api/v1/app-conversations/{id}/send-message
 * - start:   POST /api/v1/app-conversations
 *
 * The plain /api/v1/app-conversations/{id} path returned HTML, so get always
 * uses the ids form.
 */
import { configFilePath, envVarFor, lookupKey } from '../keys.ts';
import { redactString } from '../redact.ts';
import {
  BridgeError,
  MissingKeyError,
  NotFoundError,
  UsageError,
} from '../types.ts';
import type {
  AdapterContext,
  Bridge,
  BridgeMessage,
  BridgeCapabilities,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  ListOptions,
  ReadOptions,
  SendResult,
  StartInput,
  StartedConversation,
} from '../types.ts';

export const OPENHANDS_NAME = 'openhands';
const DEFAULT_BASE = 'https://app.all-hands.dev';
const MAX_EVENT_LIMIT = 100;
const REQUEST_TIMEOUT_MS = 30_000;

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

export function runningFromStatus(status: string): boolean | null {
  const value = status.toLowerCase();
  if (RUNNING_STATUSES.has(value)) return true;
  if (FINISHED_STATUSES.has(value)) return false;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function extractItems(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (isRecord(data)) {
    if (Array.isArray(data.items)) return data.items;
    if (Array.isArray(data.results)) return data.results;
  }
  return [];
}

/** Text of an OpenHands content block: a string, or an array of `{ text }`. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .filter((text) => text !== '')
    .join('\n');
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

function toState(record: Record<string, unknown>, fallbackId: string): ConversationState {
  const status = asString(record.execution_status) ?? asString(record.status) ?? 'unknown';
  const state: {
    id: string;
    running: boolean | null;
    status: string;
    sandbox?: string;
    title?: string;
    repository?: string;
    branch?: string;
  } = {
    id: asString(record.id) ?? fallbackId,
    running: runningFromStatus(status),
    status,
  };
  const sandbox = asString(record.sandbox_status);
  if (sandbox) state.sandbox = sandbox;
  const title = asString(record.title);
  if (title) state.title = title;
  const repository = asString(record.selected_repository) ?? asString(record.repository);
  if (repository) state.repository = repository;
  const branch = asString(record.selected_branch);
  if (branch) state.branch = branch;
  return state;
}

interface MappedEvent {
  readonly message: BridgeMessage;
  readonly sortKey: string | undefined;
}

function mapEvent(event: unknown, secrets: readonly string[]): MappedEvent | undefined {
  if (!isRecord(event)) return undefined;
  const kind = asString(event.kind);
  const timestamp = asString(event.timestamp);

  if (kind === 'MessageEvent') {
    const llm = isRecord(event.llm_message) ? event.llm_message : isRecord(event.message) ? event.message : {};
    const text = contentText(llm.content);
    if (text.trim() === '') return undefined;
    const role = asString(llm.role) ?? asString(event.source) ?? 'user';
    return {
      message: { role, text: redactString(text, secrets), kind: 'message' },
      sortKey: timestamp,
    };
  }

  if (kind === 'ObservationEvent' && event.tool_name === 'finish') {
    const observation = isRecord(event.observation) ? event.observation : {};
    const text = contentText(observation.content);
    if (text.trim() === '') return undefined;
    return {
      message: { role: 'agent', text: redactString(text, secrets), kind: 'final' },
      sortKey: timestamp,
    };
  }

  if (kind === 'ActionEvent') {
    const summary = asString(event.summary);
    if (!summary) return undefined;
    const tool = asString(event.tool_name) ?? 'action';
    return {
      message: {
        role: 'agent',
        text: redactString(`[${tool}] ${summary}`, secrets),
        kind: 'action',
      },
      sortKey: timestamp,
    };
  }

  return undefined;
}

export function createOpenHandsBridge(ctx: AdapterContext): Bridge {
  function baseUrl(): string {
    const configured = asString(ctx.env.BRIDGESTRUCT_OPENHANDS_BASE) ?? DEFAULT_BASE;
    return configured.replace(/\/+$/, '');
  }

  function requireKey(): string {
    if (typeof ctx.key === 'string' && ctx.key.trim() !== '') return ctx.key.trim();
    const found = lookupKey(OPENHANDS_NAME, {
      env: ctx.env,
      homedir: ctx.homedir,
      platform: ctx.platform,
      appData: ctx.appData,
      configDir: ctx.configDir,
      warn: ctx.warn,
    });
    if (!found) {
      throw new MissingKeyError(
        `no key for openhands: set ${envVarFor(OPENHANDS_NAME)} or add "openhands" to ${configFilePath({
          homedir: ctx.homedir,
          platform: ctx.platform,
          appData: ctx.appData,
          configDir: ctx.configDir,
          env: ctx.env,
        })}`,
      );
    }
    return found.key;
  }

  async function request(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: unknown,
    secrets: readonly string[],
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new BridgeError(
        redactString(`openhands request failed: ${method} ${url} (${reason})`, secrets),
        'network',
      );
    }

    const text = await response.text();
    let data: unknown = text;
    if (text.trim() !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    } else {
      data = null;
    }

    if (!response.ok) {
      const raw = typeof data === 'string' ? data : JSON.stringify(data ?? '');
      const snippet = redactString(raw.slice(0, 300), secrets);
      throw new BridgeError(
        `${method} ${redactString(url, secrets)} returned ${response.status}${snippet ? `: ${snippet}` : ''}`,
        'http',
        response.status,
      );
    }
    return data;
  }

  function authHeaders(key: string): Record<string, string> {
    return {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  async function getConversation(id: string, key: string): Promise<Record<string, unknown>> {
    const data = await request(
      'GET',
      `${baseUrl()}/api/v1/app-conversations?ids=${encodeURIComponent(id)}`,
      { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      undefined,
      [key],
    );
    const record = Array.isArray(data) ? data[0] : data;
    if (record === undefined || record === null) {
      throw new NotFoundError(`openhands conversation not found: ${id}`);
    }
    if (!isRecord(record)) {
      throw new BridgeError(
        `GET app-conversations?ids=${id} returned an unexpected shape (expected an array with the conversation)`,
        'shape',
      );
    }
    return record;
  }

  async function fetchEvents(
    record: Record<string, unknown>,
    limit: number,
    key: string,
  ): Promise<unknown[]> {
    const conversationUrl = asString(record.conversation_url);
    if (!conversationUrl) {
      throw new BridgeError('openhands conversation record has no conversation_url', 'shape');
    }
    const sessionKey = asString(record.session_api_key);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (sessionKey) headers['X-Session-API-Key'] = sessionKey;
    const secrets = sessionKey ? [key, sessionKey] : [key];
    const url = `${conversationUrl.replace(/\/+$/, '')}/events/search?limit=${limit}&sort_order=TIMESTAMP_DESC`;
    const data = await request('GET', url, headers, undefined, secrets);
    return extractItems(data);
  }

  async function list(options?: ListOptions): Promise<ConversationSummary[]> {
    const key = requireKey();
    const limit = clampInt(options?.limit, 20, 1, 100);
    const data = await request(
      'GET',
      `${baseUrl()}/api/v1/app-conversations/search?limit=${limit}`,
      { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      undefined,
      [key],
    );
    const summaries: ConversationSummary[] = [];
    for (const item of extractItems(data)) {
      const summary = toSummary(item);
      if (summary) summaries.push(summary);
    }
    return summaries;
  }

  async function read(id: string, options?: ReadOptions): Promise<ConversationRead> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    const key = requireKey();
    const record = await getConversation(id, key);
    const state = toState(record, id);
    const messageLimit = clampInt(options?.limit, 3, 1, 100);
    const eventLimit = clampInt(options?.eventLimit, MAX_EVENT_LIMIT, 1, MAX_EVENT_LIMIT);
    const rawEvents = await fetchEvents(record, eventLimit, key);
    const sessionKey = asString(record.session_api_key);
    const secrets = sessionKey ? [key, sessionKey] : [key];

    // Events arrive newest first (sort_order=TIMESTAMP_DESC).
    const mapped: MappedEvent[] = [];
    for (const raw of rawEvents) {
      const event = mapEvent(raw, secrets);
      if (event) mapped.push(event);
    }

    const finalAnswer = mapped.find((event) => event.message.kind === 'final')?.message.text;
    const messages = mapped
      .filter((event) => event.message.kind !== 'action')
      .map((event) => event.message)
      .reverse()
      .slice(-messageLimit);

    const result: {
      id: string;
      state: ConversationState;
      messages: BridgeMessage[];
      finalAnswer?: string;
    } = { id: state.id, state, messages };
    if (finalAnswer !== undefined) result.finalAnswer = finalAnswer;
    return result;
  }

  async function send(id: string, message: string): Promise<SendResult> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    if (!message || message.trim() === '') throw new UsageError('message text is required');
    const key = requireKey();
    await request(
      'POST',
      `${baseUrl()}/api/v1/app-conversations/${encodeURIComponent(id)}/send-message`,
      authHeaders(key),
      { content: [{ type: 'text', text: message }] },
      [key],
    );
    return { id, ok: true };
  }

  async function start(input: StartInput): Promise<StartedConversation> {
    if (!input.message || input.message.trim() === '') throw new UsageError('message text is required');
    const key = requireKey();
    const body: Record<string, unknown> = {
      initial_message: { content: [{ type: 'text', text: input.message }] },
    };
    if (input.repository && input.repository !== '-') {
      body.selected_repository = input.repository;
    }
    const data = await request(
      'POST',
      `${baseUrl()}/api/v1/app-conversations`,
      authHeaders(key),
      body,
      [key],
    );
    const record = Array.isArray(data) ? data[0] : data;
    if (!isRecord(record)) {
      throw new BridgeError('POST app-conversations returned an unexpected shape', 'shape');
    }
    const id = asString(record.id) ?? asString(record.conversation_id);
    if (!id) {
      throw new BridgeError('POST app-conversations response did not include an id', 'shape');
    }
    return { id, state: toState(record, id) };
  }

  async function status(id: string): Promise<ConversationState> {
    if (!id || id.trim() === '') throw new UsageError('conversation id is required');
    const key = requireKey();
    const record = await getConversation(id, key);
    return toState(record, id);
  }

  return {
    name: OPENHANDS_NAME,
    implemented: true,
    capabilities: CAPABILITIES,
    list,
    read,
    send,
    start,
    status,
  };
}
