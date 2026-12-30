import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge } from '../src/adapters/openhands.ts';
import { defaultContext } from '../src/context.ts';
import { createMemoryCursorStore } from '../src/services/cursor-store.ts';
import { startPoller } from '../src/services/subscribe.ts';
import type { AdapterContext, BridgeMessage } from '../src/types.ts';
import { json, mockFetch, sleep, waitFor } from './helpers.ts';

const KEY = 'oh-poll-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-poll-key-1a2b3c4d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function message(id: string, text: string, timestamp: string, role = 'assistant'): BridgeMessage {
  return {
    service: 'openhands',
    conversationId: CONV_ID,
    id,
    role,
    text,
    kind: 'message',
    timestamp,
    raw: {},
  };
}

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-poll-'));
}

function context(partial: Partial<AdapterContext>): AdapterContext {
  return defaultContext({
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: tmpHome(),
    platform: 'linux',
    warn: () => {},
    ...partial,
  });
}

test('the poller delivers each message once, even when pages overlap', async () => {
  const store = createMemoryCursorStore({ 'openhands:conv': 'm0' });
  const pages = [
    [message('m1', 'one', '2026-12-30T20:00:01Z'), message('m2', 'two', '2026-12-30T20:00:02Z')],
    [message('m2', 'two', '2026-12-30T20:00:02Z'), message('m3', 'three', '2026-12-30T20:00:03Z')],
    [],
  ];
  const delivered: string[] = [];
  let polls = 0;

  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store,
    intervalMs: 5,
    poll: async () => {
      const page = pages[Math.min(polls, pages.length - 1)] ?? [];
      polls += 1;
      const last = page.at(-1);
      return { messages: page, cursor: last?.id };
    },
    emit: (entry) => delivered.push(entry.id),
  });

  await waitFor(() => polls >= 3 && delivered.length >= 3, 'three deliveries');
  await subscription.close();

  assert.deepEqual(delivered, ['m1', 'm2', 'm3']);
  assert.equal(store.get('openhands:conv'), 'm3');
});

test('a failed poll backs off, reports the error and keeps polling', async () => {
  const store = createMemoryCursorStore();
  const errors: string[] = [];
  let polls = 0;

  const subscription = startPoller({
    storeKey: 'k',
    store,
    intervalMs: 10,
    maxIntervalMs: 40,
    backoffFactor: 2,
    poll: async () => {
      polls += 1;
      if (polls <= 2) throw new Error('boom');
      return { messages: [], cursor: 'done' };
    },
    emit: () => {},
    onError: (error) => errors.push(error.message),
  });

  await waitFor(() => polls >= 3, 'a successful poll after failures');
  await subscription.close();

  assert.deepEqual(errors, ['boom', 'boom']);
  assert.equal(store.get('k'), 'done');
});

test('close() stops the loop: no poll starts after it returns', async () => {
  const store = createMemoryCursorStore();
  let polls = 0;

  const subscription = startPoller({
    storeKey: 'k',
    store,
    intervalMs: 5,
    poll: async () => {
      polls += 1;
      return { messages: [] };
    },
    emit: () => {},
  });

  await waitFor(() => polls >= 2, 'two polls');
  await subscription.close();
  assert.equal(subscription.closed, true);
  const settled = polls;
  await sleep(60);
  assert.equal(polls, settled);
});

test('close() also stops a loop that is waiting on an abort signal', async () => {
  const store = createMemoryCursorStore();
  const controller = new AbortController();
  let polls = 0;

  const subscription = startPoller({
    storeKey: 'k',
    store,
    intervalMs: 10_000,
    signal: controller.signal,
    poll: async () => {
      polls += 1;
      return { messages: [] };
    },
    emit: () => {},
  });

  await waitFor(() => polls === 1, 'first poll');
  controller.abort();
  await subscription.close();
  assert.equal(subscription.closed, true);
});

test('subscribe seeds a baseline from the newest message and does not replay history', async () => {
  const history: Record<string, unknown>[] = [
    {
      id: 'm1',
      kind: 'MessageEvent',
      timestamp: '2026-12-30T20:00:01Z',
      llm_message: { role: 'assistant', content: 'old news' },
    },
  ];
  const record = {
    id: CONV_ID,
    conversation_url: 'https://app.all-hands.dev/api/v1/conversations/conv-1',
    session_api_key: SESSION_KEY,
    execution_status: 'running',
  };

  const { fetch } = mockFetch((call) => {
    if (call.url.includes('/events?')) {
      const id = new URL(call.url).searchParams.get('id');
      return json(history.filter((event) => event.id === id));
    }
    if (call.url.includes('/events/search')) {
      const url = new URL(call.url);
      if (url.searchParams.get('sort_order') === 'TIMESTAMP_DESC') {
        return json({ items: [...history].reverse(), next_page_id: null });
      }
      const since = url.searchParams.get('timestamp__gte') ?? '';
      return json({
        items: history.filter((event) => String(event.timestamp) >= since),
        next_page_id: null,
      });
    }
    return json([record]);
  });

  const ctx = context({ fetch, store: createMemoryCursorStore() });
  const bridge = createOpenHandsBridge(ctx);
  const seen: string[] = [];

  const subscription = await bridge.subscribe(CONV_ID, (entry) => seen.push(entry.text), {
    intervalMs: 10,
  });

  await sleep(40);
  assert.deepEqual(seen, [], 'history is not replayed');
  assert.equal(ctx.store?.get(`openhands:${CONV_ID}`), 'm1');

  history.push({
    id: 'm2',
    kind: 'MessageEvent',
    timestamp: '2026-12-30T20:00:02Z',
    llm_message: { role: 'assistant', content: 'new news' },
  });

  await waitFor(() => seen.length === 1, 'the new message');
  await subscription.close();

  assert.deepEqual(seen, ['new news']);
  assert.equal(ctx.store?.get(`openhands:${CONV_ID}`), 'm2');
});

test('subscribe resumes from a stored cursor without touching the newest page', async () => {
  const record = {
    id: CONV_ID,
    conversation_url: 'https://app.all-hands.dev/api/v1/conversations/conv-1',
    session_api_key: SESSION_KEY,
    execution_status: 'running',
  };
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events?')) {
      return json([
        {
          id: 'm5',
          kind: 'MessageEvent',
          timestamp: '2026-12-30T20:00:05Z',
          llm_message: { role: 'assistant', content: 'five' },
        },
      ]);
    }
    if (call.url.includes('/events/search')) {
      return json({
        items: [
          {
            id: 'm6',
            kind: 'MessageEvent',
            timestamp: '2026-12-30T20:00:06Z',
            llm_message: { role: 'assistant', content: 'six' },
          },
        ],
        next_page_id: null,
      });
    }
    return json([record]);
  });

  const store = createMemoryCursorStore({ [`openhands:${CONV_ID}`]: 'm5' });
  const bridge = createOpenHandsBridge(context({ fetch, store }));
  const seen: string[] = [];

  const subscription = await bridge.subscribe(CONV_ID, (entry) => seen.push(entry.text), {
    intervalMs: 10,
  });

  await waitFor(() => seen.length === 1, 'the resumed message');
  await subscription.close();

  assert.deepEqual(seen, ['six']);
  assert.ok(
    calls.every((call) => !call.url.includes('sort_order=TIMESTAMP_DESC')),
    'a stored cursor means no baseline read',
  );
});
