/**
 * The bridgestruct door inside Vant, at `srv/vant/`.
 *
 * Six routes, each one an existing bridge call:
 *
 *   GET  /capabilities        what this caller may do, and the traveller row
 *   GET  /bridges             the lane catalogue: services and capabilities
 *   GET  /bridges/:lane       one lane's state
 *   GET  /bridges/:lane/read  the lane's transcript, with a cursor
 *   POST /bridges/:lane/send  a message into the lane
 *   POST /bridges/:lane/start a new lane in the configured team
 *
 * Authentication is Vant's own, in both shapes it issues: the shared
 * `x-api-key` (Vant's server key, where every valid key is admin - that is
 * Vant's honest single-key semantics, not a grading this door invents), and a
 * session bearer token verified by Vant's `Auth.validateToken`. A session is
 * then checked against the lane policy, deny by default: a token that proves
 * who you are says nothing about what you may do, and a door that treated
 * "signed" as "allowed" would be the hole.
 *
 * The handler is a plain function over a request object, so it mounts on any
 * HTTP server and is tested without one.
 */
import { DENY_ALL, LANE_PERMISSIONS, laneAllows } from '../services/vant-lane.ts';
import type { LanePolicy } from '../services/vant-lane.ts';
import { TRAVELLER_PROFILES, TRAVELLER_VERSION } from '../services/traveller.ts';
import { BridgeError } from '../types.ts';
import type { Bridge } from '../types.ts';

export interface DoorRequest {
  readonly method: string;
  /** The path after the mount point, e.g. `/bridges/lane:agent_1`. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface DoorResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface SessionPayload {
  readonly agentId?: string;
  readonly roles?: readonly string[];
}

export interface DoorAuth {
  /** Vant's `VANT_AUTH_KEY`. A match is admin, as Vant's own door treats it. */
  readonly apiKey?: string;
  /** Vant's `Auth.validateToken`, injected so this module never loads Vant. */
  readonly verifyToken?: (token: string) => { valid: boolean; payload?: SessionPayload };
  /** What a session's roles may do. Absent means deny everything but the key. */
  readonly policy?: LanePolicy;
}

export interface VantDoorOptions {
  readonly bridge: Bridge;
  readonly auth: DoorAuth;
}

interface Caller {
  readonly kind: 'key' | 'session';
  readonly roles: readonly string[];
}

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

const reply = (status: number, body: unknown): DoorResponse => ({
  status,
  headers: JSON_HEADERS,
  body: JSON.stringify(body),
});

/** Constant-time compare, so a key is not guessed a character at a time. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

function header(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

export function createVantDoor(options: VantDoorOptions): {
  handle(request: DoorRequest): Promise<DoorResponse>;
} {
  const { bridge, auth } = options;
  const policy = auth.policy ?? DENY_ALL;

  function authenticate(request: DoorRequest): Caller | undefined {
    const key = header(request.headers, 'x-api-key');
    if (key && auth.apiKey && sameSecret(key, auth.apiKey)) {
      // Vant's single-key era: one shared transport key, every valid key admin.
      return { kind: 'key', roles: [] };
    }
    const authorization = header(request.headers, 'authorization');
    const token = authorization?.replace(/^Bearer\s+/i, '').trim();
    if (token && auth.verifyToken) {
      const verdict = auth.verifyToken(token);
      if (verdict.valid) {
        return { kind: 'session', roles: verdict.payload?.roles ?? [] };
      }
    }
    return undefined;
  }

  function authorise(request: DoorRequest, permission: string): DoorResponse | undefined {
    const caller = authenticate(request);
    if (!caller) {
      return reply(401, {
        error: 'this door takes Vant credentials: x-api-key (Vant’s VANT_AUTH_KEY) or Authorization: Bearer <session token>',
        code: 'E_AUTH',
      });
    }
    if (caller.kind === 'key') return undefined;
    if (!laneAllows(policy, permission, caller.roles)) {
      return reply(403, {
        error: `this session’s roles (${caller.roles.join(', ') || 'none'}) do not grant ${permission}`,
        code: 'E_LANE_POLICY',
        permission,
      });
    }
    return undefined;
  }

  async function route(request: DoorRequest): Promise<DoorResponse> {
    const method = request.method.toUpperCase();
    const queryAt = request.path.indexOf('?');
    const rawPath = queryAt >= 0 ? request.path.slice(0, queryAt) : request.path;
    const search = queryAt >= 0 ? request.path.slice(queryAt) : '';
    const path = rawPath.replace(/\/+$/, '') || '/';

    if (path === '/capabilities' && method === 'GET') {
      const denied = authorise(request, LANE_PERMISSIONS.read);
      if (denied) return denied;
      const caller = authenticate(request);
      return reply(200, {
        service: bridge.name,
        capabilities: bridge.capabilities,
        inbound: bridge.inbound,
        delivery: bridge.delivery,
        subagents: bridge.subagents,
        caller: caller?.kind ?? 'anonymous',
        roles: caller?.roles ?? [],
        policy: caller?.kind === 'key' ? 'admin' : Object.keys(policy.grants),
        traveller: { version: TRAVELLER_VERSION, profiles: TRAVELLER_PROFILES },
      });
    }

    if (path === '/bridges' && method === 'GET') {
      const denied = authorise(request, LANE_PERMISSIONS.list);
      if (denied) return denied;
      const lanes = await bridge.list();
      return reply(200, { service: bridge.name, lanes });
    }

    const readMatch = /^\/bridges\/([^/]+)\/read$/.exec(path);
    if (readMatch && method === 'GET') {
      const denied = authorise(request, LANE_PERMISSIONS.read);
      if (denied) return denied;
      const lane = decodeURIComponent(readMatch[1] ?? '');
      const url = new URL(`http://door${search}`);
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const cursor = url.searchParams.get('cursor') ?? undefined;
      const read = await bridge.read(lane, {
        limit: Number.isFinite(limit) ? limit : 50,
        cursor,
      });
      return reply(200, read);
    }

    const laneMatch = /^\/bridges\/([^/]+)$/.exec(path);
    if (laneMatch && method === 'GET') {
      const denied = authorise(request, LANE_PERMISSIONS.status);
      if (denied) return denied;
      return reply(200, await bridge.status(decodeURIComponent(laneMatch[1] ?? '')));
    }

    const sendMatch = /^\/bridges\/([^/]+)\/send$/.exec(path);
    if (sendMatch && method === 'POST') {
      const denied = authorise(request, LANE_PERMISSIONS.send);
      if (denied) return denied;
      const parsed = parseBody(request.body);
      if (typeof parsed.text !== 'string' || parsed.text.trim() === '') {
        return reply(400, { error: 'a send needs {"text": "..."}', code: 'E_USAGE' });
      }
      const lane = decodeURIComponent(sendMatch[1] ?? '');
      const whenBusy =
        parsed.whenBusy === 'inject' || parsed.whenBusy === 'queue' || parsed.whenBusy === 'error'
          ? parsed.whenBusy
          : undefined;
      const result = await bridge.send(lane, parsed.text, { whenBusy });
      return reply(result.ok ? 200 : 409, result);
    }

    const startMatch = /^\/bridges\/([^/]+)\/start$/.exec(path);
    if (startMatch && method === 'POST') {
      const denied = authorise(request, LANE_PERMISSIONS.start);
      if (denied) return denied;
      const parsed = parseBody(request.body);
      if (typeof parsed.message !== 'string' || parsed.message.trim() === '') {
        return reply(400, { error: 'a start needs {"message": "..."}', code: 'E_USAGE' });
      }
      const repository = typeof parsed.repository === 'string' ? parsed.repository : undefined;
      const started = await bridge.start({ message: parsed.message, repository });
      return reply(201, started);
    }

    return reply(404, {
      error: `no route for ${method} ${path}. Routes: GET /capabilities, GET /bridges, GET /bridges/<lane>, GET /bridges/<lane>/read, POST /bridges/<lane>/send, POST /bridges/<lane>/start`,
      code: 'E_ROUTE',
    });
  }

  return {
    async handle(request: DoorRequest): Promise<DoorResponse> {
      try {
        return await route(request);
      } catch (error) {
        if (error instanceof BridgeError) {
          return reply(statusFor(error.code), { error: error.message, code: error.code });
        }
        return reply(500, {
          error: error instanceof Error ? error.message : String(error),
          code: 'E_INTERNAL',
        });
      }
    },
  };
}

function parseBody(body: string | undefined): Record<string, unknown> {
  if (!body || body.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new BridgeError('the request body is not JSON', 'E_USAGE');
  }
}

/** The status a refusal carries, so a caller can branch without reading prose. */
function statusFor(code: string): number {
  if (code === 'E_USAGE') return 400;
  if (code === 'E_AUTH') return 401;
  if (code === 'E_LANE_POLICY') return 403;
  if (code === 'E_VANT_NOT_FOUND' || code === 'E_LANE_NOT_FOUND') return 404;
  if (code === 'E_SANDBOX' || code === 'CAPABILITY_NOT_ALLOWED') return 403;
  if (code === 'E_TRAVELER_EXPIRED' || code === 'E_TRAVELER_LEASE') return 409;
  return 502;
}
