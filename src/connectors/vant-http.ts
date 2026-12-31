/**
 * The Vant HTTP connector.
 *
 * Vant's server exposes exactly four things (read from `bin/server.js` and
 * `lib/server.js` on 2026-12-30): `GET /health`, `POST /call` with `{tool,
 * args}`, a retired `GET /tools` (410), and `GET /mcp` / `GET /islands` status
 * aliases. So this connector is a thin door onto `/call` and nothing else.
 *
 * Two facts decide what it can offer, and both are Vant's:
 *
 *   1. The door is tiered. `core` is exposed on a fresh install (`brain_read`,
 *      `brain_list`, `vant_health`, `vant_sandbox_status`, ...), `extended` is
 *      opt-in per brain (`agent_list`, `msg_send`, `msg_list`, `event_tail`),
 *      and `admin` needs an explicit enable AND grant (`agent_spawn`,
 *      `agent_kill`). A call outside the surface answers exactly as an unknown
 *      tool, by design, so this connector cannot tell "not exposed" from "does
 *      not exist" - and does not pretend to.
 *   2. The orgchart has no HTTP door at all: there is no `org_*`, `dept_*`,
 *      `team_*` or `role_*` tool in the registry (`teams_assign` is the only
 *      team tool, and it is a write). Over HTTP, lanes are agents, and the tree
 *      comes from the in-process connector or not at all.
 *
 * Vant's `/bridges` lane door is also here, because it is the same origin and
 * the same key: `GET /bridges` reads the roster, `POST /bridges/<lane>/send`
 * and `POST /bridges/<lane>/start` are the two writes. A lane address in a URL
 * is `/`-separated ids (`org/dept/team/role/agent`), so a caller passes the
 * segments and this module encodes each one.
 *
 * Auth is Vant's: `x-api-key` with `VANT_AUTH_KEY` (or the lane door's key).
 * Errors keep Vant's code and redact the key.
 */
import { redactString } from '../redact.ts';
import { BridgeError, RateLimitError } from '../types.ts';

export interface VantHttpOptions {
  /** Base URL, e.g. `http://127.0.0.1:3456`. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  /** Per-call timeout in ms. Default 30s. */
  readonly timeoutMs?: number;
}

export interface VantToolCall {
  readonly tool: string;
  readonly args?: Readonly<Record<string, unknown>>;
}

export interface VantDoorLane {
  readonly address?: string;
  readonly agent?: string;
  readonly roles?: readonly string[];
  readonly brain?: string | null;
  readonly source?: string;
}

export interface VantDoorSendResult {
  readonly face?: string;
  readonly lane?: string;
  readonly channel?: string;
  readonly created?: boolean;
  readonly delivered?: boolean;
  readonly message?: { readonly id?: string; readonly timestamp?: number | null } | null;
}

export interface VantDoorStartResult {
  readonly face?: string;
  readonly lane?: string;
  readonly agent?: {
    readonly id?: string;
    readonly name?: string;
    readonly role?: string;
    readonly capabilities?: unknown;
  };
}

export interface VantDoorSendOptions {
  readonly author?: string;
}

export interface VantDoorStartOptions {
  readonly name?: string;
  readonly parent?: string;
  readonly capabilities?: unknown;
}

export interface VantHttp {
  readonly kind: 'http';
  readonly baseUrl: string;
  health(deep?: boolean): Promise<unknown>;
  call(call: VantToolCall): Promise<unknown>;
  agents(): Promise<readonly Record<string, unknown>[]>;
  messages(channel: string, limit?: number): Promise<readonly Record<string, unknown>[]>;
  send(channel: string, content: string, from?: string): Promise<unknown>;
  memory(name: string): Promise<string>;
  spawn(input: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** `GET /bridges`: the lane roster, including each lane's pipe-separated address. */
  lanes(): Promise<readonly VantDoorLane[]>;
  /** `POST /bridges/<lane>/send`: a message into the lane's channel. */
  sendLane(
    address: readonly string[],
    text: string,
    options?: VantDoorSendOptions,
  ): Promise<VantDoorSendResult>;
  /** `POST /bridges/<lane>/start`: spawn an agent in the lane. */
  startLane(
    address: readonly string[],
    options?: VantDoorStartOptions,
  ): Promise<VantDoorStartResult>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** A Vant refusal: the tool answered `{error, code}` with HTTP 200. */
function throwIfRefused(payload: unknown): void {
  if (typeof payload !== 'object' || payload === null) return;
  const record = payload as { error?: unknown; code?: unknown };
  if (typeof record.error === 'string') {
    const code = typeof record.code === 'string' ? record.code : 'E_VANT_TOOL';
    throw new BridgeError(record.error, code);
  }
}

export function createVantHttp(options: VantHttpOptions): VantHttp {
  const base = options.baseUrl.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await options.fetch(`${base}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': options.apiKey,
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch (error) {
      throw new BridgeError(
        `Vant at ${base} did not answer: ${error instanceof Error ? error.message : String(error)}`,
        'network',
      );
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      throw new RateLimitError(
        `Vant rate-limited this call`,
        Number.isFinite(retryAfter) ? retryAfter * 1000 : undefined,
      );
    }
    const text = await response.text();
    let payload: unknown;
    try {
      payload = text === '' ? {} : JSON.parse(text);
    } catch {
      throw new BridgeError(
        `Vant answered ${String(response.status)} with something that is not JSON: ${text.slice(0, 120)}`,
        'shape',
        response.status,
      );
    }
    if (!response.ok) {
      // A non-2xx is the server failing, not a tool refusing: keep the status so
      // a router can park and retry it, and quote what Vant said.
      const record = payload as { error?: unknown; message?: unknown };
      const detail =
        typeof record.error === 'string'
          ? record.error
          : typeof record.message === 'string'
            ? record.message
            : JSON.stringify(payload).slice(0, 200);
      throw new BridgeError(`Vant answered ${String(response.status)}: ${detail}`, 'http', response.status);
    }
    return payload;
  }

  async function call(call: VantToolCall): Promise<unknown> {
    const payload = await request('/call', {
      method: 'POST',
      body: JSON.stringify({ tool: call.tool, args: call.args ?? {} }),
    });
    throwIfRefused(payload);
    return payload;
  }

  /**
   * The `/bridges` door. A refusal raised by Vant keeps both its code and its
   * status; `429 ESCROW_DENIED` is a budget refusal rather than a rate limit,
   * so a caller sees the code instead of waiting for a retry that cannot pay.
   */
  async function doorRequest(path: string, init: RequestInit = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await options.fetch(`${base}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': options.apiKey,
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch (error) {
      const detail = redactString(error instanceof Error ? error.message : String(error), [options.apiKey]);
      throw new BridgeError(`Vant at ${base} did not answer: ${detail}`, 'network');
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    let payload: unknown;
    try {
      payload = text === '' ? {} : JSON.parse(text);
    } catch {
      const snippet = redactString(text.slice(0, 120), [options.apiKey]);
      throw new BridgeError(
        `Vant answered ${String(response.status)} with something that is not JSON: ${snippet}`,
        'shape',
        response.status,
      );
    }
    const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
    const code = typeof record.code === 'string' ? record.code : undefined;
    const detail =
      typeof record.error === 'string'
        ? record.error
        : typeof record.message === 'string'
          ? record.message
          : JSON.stringify(payload).slice(0, 200);
    const clean = redactString(detail, [options.apiKey]);

    if (!response.ok) {
      if (response.status === 429) {
        if (code === 'ESCROW_DENIED') {
          throw new BridgeError(`Vant refused the write (ESCROW_DENIED): ${clean}`, code, 429);
        }
        const retryAfter = Number(response.headers.get('retry-after'));
        throw new RateLimitError(
          `Vant rate-limited this call: ${clean}`,
          Number.isFinite(retryAfter) ? retryAfter * 1000 : undefined,
        );
      }
      throw new BridgeError(
        `Vant answered ${String(response.status)}${code ? ` (${code})` : ''}: ${clean}`,
        code ?? 'http',
        response.status,
      );
    }
    if (typeof record.error === 'string') {
      throw new BridgeError(clean, code ?? 'E_VANT_TOOL');
    }
    return payload;
  }

  const laneUrl = (address: readonly string[], action?: 'read' | 'send' | 'start'): string => {
    const segments = address.filter((segment) => segment !== '').map(encodeURIComponent);
    if (segments.length === 0) throw new BridgeError('a Vant lane address needs at least one segment', 'usage');
    return `/bridges/${segments.join('/')}${action ? `/${action}` : ''}`;
  };

  return {
    kind: 'http',
    baseUrl: base,

    async health(deep = false): Promise<unknown> {
      return request(`/health${deep ? '?deep=1' : ''}`, { method: 'GET' });
    },

    call,

    async agents(): Promise<readonly Record<string, unknown>[]> {
      const payload = await call({ tool: 'agent_list' });
      const list = (payload as { agents?: unknown }).agents;
      return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
    },

    async messages(channel: string, limit = 50): Promise<readonly Record<string, unknown>[]> {
      const payload = await call({ tool: 'msg_list', args: { channel, limit } });
      const list = (payload as { messages?: unknown }).messages;
      return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
    },

    async send(channel: string, content: string, from = 'bridgestruct'): Promise<unknown> {
      return call({ tool: 'msg_send', args: { channel, content, from } });
    },

    async memory(name: string): Promise<string> {
      const payload = await call({ tool: 'brain_read', args: { name } });
      const content = (payload as { content?: unknown }).content;
      if (typeof content !== 'string') {
        throw new BridgeError(
          `Vant's brain_read returned no content for "${name}" (is the tool in the exposed tier?)`,
          'E_VANT_SHAPE',
        );
      }
      return content;
    },

    async spawn(input: Readonly<Record<string, unknown>>): Promise<unknown> {
      // `agent_spawn` is admin tier: this refuses unless the operator enabled
      // and granted it, and the refusal is Vant's own.
      return call({ tool: 'agent_spawn', args: input });
    },

    async lanes(): Promise<readonly VantDoorLane[]> {
      const payload = await doorRequest('/bridges', { method: 'GET' });
      const list = typeof payload === 'object' && payload !== null ? (payload as { lanes?: unknown }).lanes : undefined;
      return Array.isArray(list) ? (list as VantDoorLane[]) : [];
    },

    async sendLane(
      address: readonly string[],
      text: string,
      sendOptions: VantDoorSendOptions = {},
    ): Promise<VantDoorSendResult> {
      const body: Record<string, unknown> = { text };
      if (sendOptions.author !== undefined) body.author = sendOptions.author;
      const payload = await doorRequest(laneUrl(address, 'send'), {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return payload as VantDoorSendResult;
    },

    async startLane(
      address: readonly string[],
      startOptions: VantDoorStartOptions = {},
    ): Promise<VantDoorStartResult> {
      const body: Record<string, unknown> = {};
      if (startOptions.name !== undefined) body.name = startOptions.name;
      if (startOptions.parent !== undefined) body.parent = startOptions.parent;
      if (startOptions.capabilities !== undefined) body.capabilities = startOptions.capabilities;
      const payload = await doorRequest(laneUrl(address, 'start'), {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return payload as VantDoorStartResult;
    },
  };
}
