import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge } from '../src/adapters/openhands.ts';
import { defaultContext } from '../src/context.ts';
import { BridgeError, MissingKeyError, NotFoundError } from '../src/types.ts';
import type { AdapterContext } from '../src/types.ts';
import { json, mockFetch, text } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-test-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-key-1a2b3c4d5e6f';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-home-'));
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

function conversationRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CONV_ID,
    conversation_url: 'https://app.all-hands.dev/api/v1/conversations/conv-1',
    session_api_key: SESSION_KEY,
    execution_status: 'finished',
    sandbox_status: 'running',
    title: 'Synmergia Scale & Servers',
    selected_repository: 'dhaupin/synmergia',
    selected_branch: 'cairn',
    ...overrides,
  };
}

test('list calls the search endpoint and maps conversations without leaking session keys', async () => {
  const { fetch, calls } = mockFetch(() =>
    json({
      items: [
        {
          id: CONV_ID,
          execution_status: 'running',
          title: 'Scale & Servers',
          selected_repository: 'dhaupin/synmergia',
          selected_branch: 'cairn',
          updated_at: '2026-12-30T20:05:00Z',
          session_api_key: SESSION_KEY,
          conversation_url: 'https://app.all-hands.dev/api/v1/conversations/conv-1',
        },
      ],
    }),
  );
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.list({ limit: 5 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://app.all-hands.dev/api/v1/app-conversations/search?limit=5');
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(result, [
    {
      id: CONV_ID,
      status: 'running',
      title: 'Scale & Servers',
      repository: 'dhaupin/synmergia',
      branch: 'cairn',
      updatedAt: '2026-12-30T20:05:00Z',
    },
  ]);
  assert.ok(!JSON.stringify(result).includes(SESSION_KEY));
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test('read uses the ids form, then events/search with X-Session-API-Key, and maps events', async () => {
  const events = {
    items: [
      {
        kind: 'ObservationEvent',
        tool_name: 'finish',
        timestamp: '2026-12-30T20:05:04Z',
        observation: { content: [{ type: 'text', text: 'All done.' }] },
      },
      {
        kind: 'ActionEvent',
        tool_name: 'bash',
        summary: 'npm test',
        timestamp: '2026-12-30T20:05:03Z',
      },
      {
        kind: 'ObservationEvent',
        tool_name: 'bash',
        timestamp: '2026-12-30T20:05:02Z',
        observation: { content: [{ type: 'text', text: 'intermediate output' }] },
      },
      {
        kind: 'MessageEvent',
        timestamp: '2026-12-30T20:05:01Z',
        llm_message: { role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] },
      },
      {
        kind: 'MessageEvent',
        timestamp: '2026-12-30T20:05:00Z',
        llm_message: { role: 'user', content: 'Please fix the build.' },
      },
    ],
  };
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events/search')) return json(events);
    return json([conversationRecord()]);
  });
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.read(CONV_ID, { limit: 3 });

  assert.equal(calls.length, 2);
  assert.equal(
    calls[0]?.url,
    'https://app.all-hands.dev/api/v1/app-conversations?ids=880023951d16497a9b91d1dc39643d7b',
  );
  assert.equal(calls[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.equal(
    calls[1]?.url,
    'https://app.all-hands.dev/api/v1/conversations/conv-1/events/search?limit=100&sort_order=TIMESTAMP_DESC',
  );
  assert.equal(calls[1]?.headers['x-session-api-key'], SESSION_KEY);

  assert.deepEqual(result.state, {
    id: CONV_ID,
    running: false,
    status: 'finished',
    sandbox: 'running',
    title: 'Synmergia Scale & Servers',
    repository: 'dhaupin/synmergia',
    branch: 'cairn',
  });
  assert.equal(result.finalAnswer, 'All done.');
  assert.deepEqual(result.messages, [
    { role: 'user', text: 'Please fix the build.', kind: 'message' },
    { role: 'assistant', text: 'Working on it.', kind: 'message' },
    { role: 'agent', text: 'All done.', kind: 'final' },
  ]);
});

test('read encodes the id and clamps the event limit to 100', async () => {
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events/search')) return json({ items: [] });
    return json([conversationRecord()]);
  });
  const bridge = createOpenHandsBridge(context({ fetch }));

  await bridge.read('id with/slash', { eventLimit: 500, limit: 1 });

  assert.equal(calls[0]?.url, 'https://app.all-hands.dev/api/v1/app-conversations?ids=id%20with%2Fslash');
  assert.ok(calls[1]?.url.endsWith('/events/search?limit=100&sort_order=TIMESTAMP_DESC'));
});

test('read throws NotFoundError when the ids query returns an empty array', async () => {
  const { fetch } = mockFetch(() => json([]));
  const bridge = createOpenHandsBridge(context({ fetch }));

  await assert.rejects(() => bridge.read(CONV_ID), (err: unknown) => {
    assert.ok(err instanceof NotFoundError);
    return true;
  });
});

test('status maps execution_status to running, finished or unknown', async () => {
  const statuses = ['running', 'finished', 'something-new'];
  const expected = [true, false, null];
  for (let i = 0; i < statuses.length; i += 1) {
    const { fetch } = mockFetch(() =>
      json([conversationRecord({ execution_status: statuses[i], sandbox_status: 'stopped' })]),
    );
    const bridge = createOpenHandsBridge(context({ fetch }));
    const state = await bridge.status(CONV_ID);
    assert.equal(state.running, expected[i]);
    assert.equal(state.status, statuses[i]);
    assert.equal(state.sandbox, 'stopped');
  }
});

test('send posts a text content block to send-message and keeps the conversation', async () => {
  const { fetch, calls } = mockFetch(() => json({ ok: true }));
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.send('conv id/1', 'continue with the fix');

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(
    calls[0]?.url,
    'https://app.all-hands.dev/api/v1/app-conversations/conv%20id%2F1/send-message',
  );
  assert.equal(calls[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? 'null'), {
    content: [{ type: 'text', text: 'continue with the fix' }],
  });
  assert.deepEqual(result, { id: 'conv id/1', ok: true });
});

test('start posts initial_message with an optional selected_repository', async () => {
  const { fetch, calls } = mockFetch(() =>
    json({ id: 'new-conv-1', execution_status: 'running', sandbox_status: 'starting' }),
  );
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.start({ repository: 'owner/repo', message: 'do the work' });

  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, 'https://app.all-hands.dev/api/v1/app-conversations');
  assert.deepEqual(JSON.parse(calls[0]?.body ?? 'null'), {
    initial_message: { content: [{ type: 'text', text: 'do the work' }] },
    selected_repository: 'owner/repo',
  });
  assert.equal(result.id, 'new-conv-1');
  assert.equal(result.state?.running, true);
});

test('start without a repository omits selected_repository (and accepts "-")', async () => {
  const { fetch, calls } = mockFetch(() => json({ id: 'new-conv-2' }));
  const bridge = createOpenHandsBridge(context({ fetch }));

  await bridge.start({ repository: '-', message: 'just talk' });

  const body = JSON.parse(calls[0]?.body ?? 'null') as Record<string, unknown>;
  assert.equal('selected_repository' in body, false);
});

test('a missing key names the env var and file path without making a request', async () => {
  const homedir = tmpHome();
  const { fetch, calls } = mockFetch(() => json({}));
  const bridge = createOpenHandsBridge(
    context({ fetch, env: {}, homedir }),
  );

  await assert.rejects(() => bridge.list(), (err: unknown) => {
    assert.ok(err instanceof MissingKeyError);
    assert.match(err.message, /BRIDGESTRUCT_OPENHANDS_KEY/);
    assert.ok(err.message.includes(path.join(homedir, '.config', 'bridgestruct', 'keys.json')));
    return true;
  });
  assert.equal(calls.length, 0);
});

test('keys.json is used when the env var is empty, with a warning on open permissions', async () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-config-'));
  const file = path.join(configDir, 'keys.json');
  fs.writeFileSync(file, JSON.stringify({ openhands: KEY }));
  fs.chmodSync(file, 0o644);
  const warnings: string[] = [];
  const { fetch, calls } = mockFetch(() => json({ items: [] }));
  const bridge = createOpenHandsBridge(
    context({ fetch, env: {}, configDir, warn: (message) => warnings.push(message) }),
  );

  await bridge.list();

  assert.equal(calls[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /chmod 600/);
});

test('HTTP errors and network errors redact the key and the session key', async () => {
  const failing = mockFetch(() =>
    json({ detail: `bad key ${KEY} and token sk-abcdefghijklmnop` }, 401),
  );
  const bridge = createOpenHandsBridge(context({ fetch: failing.fetch }));

  await assert.rejects(() => bridge.list(), (err: unknown) => {
    assert.ok(err instanceof BridgeError);
    assert.equal(err.status, 401);
    assert.ok(!err.message.includes(KEY));
    assert.ok(!err.message.includes('sk-abcdefghijklmnop'));
    assert.match(err.message, /\[redacted\]/);
    return true;
  });

  const eventError = mockFetch((call: Call) => {
    if (call.url.includes('/events/search')) return text(`session ${SESSION_KEY} expired`, 500);
    return json([conversationRecord()]);
  });
  const eventBridge = createOpenHandsBridge(context({ fetch: eventError.fetch }));
  await assert.rejects(() => eventBridge.read(CONV_ID), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.ok(!err.message.includes(SESSION_KEY));
    assert.match(err.message, /\[redacted\]/);
    return true;
  });

  const offline = mockFetch(() => {
    throw new Error(`connect ECONNREFUSED with ${KEY}`);
  });
  const offlineBridge = createOpenHandsBridge(context({ fetch: offline.fetch }));
  await assert.rejects(() => offlineBridge.list(), (err: unknown) => {
    assert.ok(err instanceof BridgeError);
    assert.equal(err.code, 'network');
    assert.ok(!err.message.includes(KEY));
    return true;
  });
});

test('BRIDGESTRUCT_OPENHANDS_BASE overrides the base URL', async () => {
  const { fetch, calls } = mockFetch(() => json({ items: [] }));
  const bridge = createOpenHandsBridge(
    context({
      fetch,
      env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY, BRIDGESTRUCT_OPENHANDS_BASE: 'https://oh.example.test/' },
    }),
  );

  await bridge.list({ limit: 1 });

  assert.equal(calls[0]?.url, 'https://oh.example.test/api/v1/app-conversations/search?limit=1');
});

test('event text passes through redaction before it reaches the caller', async () => {
  const { fetch } = mockFetch((call) => {
    if (call.url.includes('/events/search')) {
      return json({
        items: [
          {
            kind: 'MessageEvent',
            llm_message: { role: 'assistant', content: `leaked ${KEY}` },
          },
        ],
      });
    }
    return json([conversationRecord()]);
  });
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.read(CONV_ID);

  assert.ok(!result.messages[0]?.text.includes(KEY));
  assert.match(result.messages[0]?.text ?? '', /\[redacted\]/);
});
