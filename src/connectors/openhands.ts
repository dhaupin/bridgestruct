/**
 * OpenHands Cloud endpoints, as calls. This module owns URLs, headers and
 * response shapes; it maps nothing to the bridge contract (that is the
 * adapter's job) and holds no state.
 *
 * Verified against https://app.all-hands.dev/openapi.json on 2026-12-30:
 * - list:    GET /api/v1/app-conversations/search?limit=N
 * - get:     GET /api/v1/app-conversations?ids=<id>   (returns an array)
 * - events:  <conversation_url>/events/search?limit=N&sort_order=TIMESTAMP
 *            with `page_id` (the previous `next_page_id`), `timestamp__gte`
 *            and `timestamp__lt`; the page is `{ items, next_page_id }`
 * - one event: GET <conversation_url>/events?id=<event id>
 * - send:    POST /api/v1/app-conversations/{id}/send-message
 * - start:   POST /api/v1/app-conversations
 *
 * The plain /api/v1/app-conversations/{id} path returned HTML, so get always
 * uses the ids form.
 */
import { asString, extractItems, isRecord } from '../json.ts';
import { BridgeError, NotFoundError } from '../types.ts';
import type { HttpClient } from './http.ts';

export type EventSort = 'TIMESTAMP' | 'TIMESTAMP_DESC';

export interface EventQuery {
  readonly limit: number;
  readonly sort?: EventSort;
  readonly pageId?: string;
  readonly timestampGte?: string;
}

export interface EventPage {
  readonly items: readonly unknown[];
  readonly nextPageId: string | null;
}

export interface StartRequest {
  readonly repository?: string;
  readonly message: string;
}

export interface OpenHandsConnector {
  listConversations(key: string, limit: number): Promise<unknown>;
  /** Server-side title filter; the caller still matches the exact title. */
  searchByTitle(key: string, title: string, limit: number): Promise<unknown>;
  getConversation(key: string, id: string): Promise<Record<string, unknown>>;
  searchEvents(record: Record<string, unknown>, key: string, query: EventQuery): Promise<EventPage>;
  getEventsById(record: Record<string, unknown>, key: string, ids: readonly string[]): Promise<unknown[]>;
  sendMessage(key: string, id: string, text: string): Promise<void>;
  startConversation(key: string, input: StartRequest): Promise<Record<string, unknown>>;
}

export interface OpenHandsConnectorOptions {
  readonly http: HttpClient;
  readonly baseUrl: string;
}

function conversationEndpoint(record: Record<string, unknown>): { url: string; secrets: string[] } {
  const conversationUrl = asString(record.conversation_url);
  if (!conversationUrl) {
    throw new BridgeError('openhands conversation record has no conversation_url', 'shape');
  }
  const sessionKey = asString(record.session_api_key);
  return {
    url: conversationUrl.replace(/\/+$/, ''),
    secrets: sessionKey ? [sessionKey] : [],
  };
}

function eventHeaders(sessionKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (sessionKey) headers['X-Session-API-Key'] = sessionKey;
  return headers;
}

export function createOpenHandsConnector(options: OpenHandsConnectorOptions): OpenHandsConnector {
  const { http } = options;
  const base = options.baseUrl.replace(/\/+$/, '');

  return {
    async listConversations(key, limit) {
      return http.send({
        method: 'GET',
        url: `${base}/api/v1/app-conversations/search?limit=${limit}`,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        secrets: [key],
      });
    },

    async searchByTitle(key, title, limit) {
      const params = new URLSearchParams({
        title__contains: title,
        limit: String(limit),
      });
      return http.send({
        method: 'GET',
        url: `${base}/api/v1/app-conversations/search?${params.toString()}`,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        secrets: [key],
      });
    },

    async getConversation(key, id) {
      const data = await http.send({
        method: 'GET',
        url: `${base}/api/v1/app-conversations?ids=${encodeURIComponent(id)}`,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        secrets: [key],
      });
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
    },

    async searchEvents(record, key, query) {
      const { url, secrets } = conversationEndpoint(record);
      const params = new URLSearchParams({
        limit: String(query.limit),
        sort_order: query.sort ?? 'TIMESTAMP',
      });
      if (query.pageId) params.set('page_id', query.pageId);
      if (query.timestampGte) params.set('timestamp__gte', query.timestampGte);
      const data = await http.send({
        method: 'GET',
        url: `${url}/events/search?${params.toString()}`,
        headers: eventHeaders(asString(record.session_api_key)),
        secrets: [key, ...secrets],
      });
      const nextPageId = isRecord(data) ? asString(data.next_page_id) ?? null : null;
      return { items: extractItems(data), nextPageId };
    },

    async getEventsById(record, key, ids) {
      const { url, secrets } = conversationEndpoint(record);
      const params = new URLSearchParams();
      for (const id of ids) params.append('id', id);
      const data = await http.send({
        method: 'GET',
        url: `${url}/events?${params.toString()}`,
        headers: eventHeaders(asString(record.session_api_key)),
        secrets: [key, ...secrets],
      });
      return extractItems(data);
    },

    async sendMessage(key, id, text) {
      await http.send({
        method: 'POST',
        url: `${base}/api/v1/app-conversations/${encodeURIComponent(id)}/send-message`,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: { content: [{ type: 'text', text }] },
        retry: false,
        secrets: [key],
      });
    },

    async startConversation(key, input) {
      const body: Record<string, unknown> = {
        initial_message: { content: [{ type: 'text', text: input.message }] },
      };
      if (input.repository && input.repository !== '-') {
        body.selected_repository = input.repository;
      }
      const data = await http.send({
        method: 'POST',
        url: `${base}/api/v1/app-conversations`,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
        retry: false,
        secrets: [key],
      });
      const record = Array.isArray(data) ? data[0] : data;
      if (!isRecord(record)) {
        throw new BridgeError('POST app-conversations returned an unexpected shape', 'shape');
      }
      return record;
    },
  };
}
