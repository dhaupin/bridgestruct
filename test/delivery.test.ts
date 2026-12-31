import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge } from '../src/adapters/openhands.ts';
import { createUnimplementedBridge } from '../src/adapters/unimplemented.ts';
import { defaultContext } from '../src/context.ts';
import { assertInjectable, outcomeFor, refusalReason } from '../src/services/delivery.ts';
import { busyPolicyFor } from '../src/services/router.ts';
import { CapabilityError } from '../src/types.ts';
import type {
  AdapterContext,
  BridgeMessage,
  BusyPolicy,
  DeliveryMode,
  SendOptions,
  SendResult,
} from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-delivery-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-delivery-key-1a2b3c4d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-delivery-'));
}

function context(partial: Partial<AdapterContext> = {}): AdapterContext {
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
    execution_status: 'running',
    sandbox_status: 'running',
    ...overrides,
  };
}

/**
 * A service that queues mid-turn messages, built the way a real queued adapter
 * will be: it declares `queued` and calls the same shared policy helpers, so
 * these assertions cover the code path Freebuff will take.
 */
function queuedBridge(service: string, busy: boolean, delivery: DeliveryMode = 'queued') {
  const sent: string[] = [];
  const stored: BridgeMessage[] = [];
  return {
    sent,
    stored,
    async send(id: string, text: string, options?: SendOptions): Promise<SendResult> {
      const policy = options?.whenBusy ?? 'queue';
      if (policy === 'inject') assertInjectable(service, delivery);
      const message: BridgeMessage = {
        service,
        conversationId: id,
        id: `q-${sent.length + 1}`,
        role: 'user',
        text,
        kind: 'message',
        timestamp: '2026-12-30T20:00:00Z',
        raw: {},
      };
      if (busy && policy === 'error') {
        return {
          id,
          ok: false,
          delivery: 'refused',
          message,
          reason: refusalReason(service, delivery),
        };
      }
      sent.push(text);
      stored.push(message);
      return { id, ok: true, delivery: outcomeFor(policy, busy, delivery), message };
    },
  };
}

test('inject on a midstream bridge lands in the running turn', async () => {
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversationRecord()]),
  );
  const ctx = context({ fetch });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'also update the docs', { whenBusy: 'inject' });

  assert.equal(bridge.delivery, 'midstream');
  assert.equal(result.ok, true);
  assert.equal(result.delivery, 'injected');
  assert.equal(ctx.outbox?.has(result.message.id), true);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST'],
  );
  assert.deepEqual(JSON.parse(calls[1]?.body ?? 'null'), {
    content: [{ type: 'text', text: 'also update the docs' }],
  });
});

test('queue is the default, so a running agent gets the message at the end of the turn', async () => {
  const { fetch } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversationRecord()]),
  );
  const ctx = context({ fetch });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'finish the build too');

  assert.equal(result.delivery, 'queued');
  assert.equal(result.ok, true);
  assert.equal(ctx.outbox?.size, 1);
});

test('queue on a queued bridge says queued, and the message is held', async () => {
  const bridge = queuedBridge('freebuff', true);

  const result = await bridge.send('conv-9', 'one more task', { whenBusy: 'queue' });

  assert.equal(result.ok, true);
  assert.equal(result.delivery, 'queued');
  assert.deepEqual(bridge.sent, ['one more task']);
  assert.equal(bridge.stored.length, 1);
});

test('inject on a queued bridge is refused and names the service', async () => {
  const bridge = queuedBridge('freebuff', true);

  await assert.rejects(
    () => bridge.send('conv-9', 'also this', { whenBusy: 'inject' }),
    (err: unknown) => {
      assert.ok(err instanceof CapabilityError);
      assert.equal(err.code, 'capability');
      assert.match(err.message, /^freebuff cannot inject into a running turn/);
      assert.match(err.message, /queues mid-turn messages/);
      assert.match(err.message, /whenBusy: 'queue'/);
      return true;
    },
  );
  // Nothing was sent: a refusal is not a silent queue.
  assert.deepEqual(bridge.sent, []);
});

test('a slot declares no delivery behaviour, and refuses a send outright', async () => {
  const slot = createUnimplementedBridge(
    { name: 'kilo-cloud', note: 'No verified contract.' },
    context(),
  );
  assert.equal(slot.delivery, 'none');
  await assert.rejects(() => slot.send('conv', 'hello'), /not implemented yet/);
});

test('inject on a bridge with no verified contract is refused, and says so', () => {
  assert.throws(
    () => assertInjectable('vant', 'none'),
    (err: unknown) => {
      assert.ok(err instanceof CapabilityError);
      assert.match(err.message, /^vant cannot inject into a running turn/);
      assert.match(err.message, /no verified delivery contract/);
      return true;
    },
  );
  // A midstream service is allowed through, which is the whole point.
  assert.doesNotThrow(() => assertInjectable('openhands', 'midstream'));
});

test('whenBusy error sends nothing and reports the refusal', async () => {
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversationRecord()]),
  );
  const ctx = context({ fetch });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'hold this', { whenBusy: 'error' });

  assert.equal(result.ok, false);
  assert.equal(result.delivery, 'refused');
  assert.match(result.reason ?? '', /^openhands is mid-turn and whenBusy is 'error'/);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET'],
    'no POST: a refused send costs no delivery',
  );
  assert.equal(ctx.outbox?.size, 0, 'and it is not recorded as delivered');
});

test('an idle agent is delivered to, whatever the policy says', async () => {
  const { fetch } = mockFetch((call: Call) =>
    call.method === 'POST'
      ? json({ ok: true })
      : json([conversationRecord({ execution_status: 'finished', sandbox_status: 'running' })]),
  );
  const bridge = createOpenHandsBridge(
    context({
      fetch,
      env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY, BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: '0' },
    }),
  );

  for (const whenBusy of ['inject', 'queue', 'error', 'wait'] as BusyPolicy[]) {
    const result = await bridge.send(CONV_ID, `hello under ${whenBusy}`, { whenBusy });
    assert.equal(result.ok, true);
    assert.equal(result.delivery, 'delivered', `nothing to inject, refuse or wait for under ${whenBusy}`);
  }
});

test('the outcome table holds for every policy and both delivery modes', () => {
  const cases: [BusyPolicy, boolean, DeliveryMode, string][] = [
    ['queue', false, 'midstream', 'delivered'],
    ['queue', true, 'midstream', 'queued'],
    ['inject', true, 'midstream', 'injected'],
    ['inject', false, 'midstream', 'delivered'],
    ['error', true, 'midstream', 'refused'],
    ['error', false, 'midstream', 'delivered'],
    ['queue', true, 'queued', 'queued'],
    ['inject', true, 'queued', 'refused'],
  ];
  for (const [policy, busy, mode, expected] of cases) {
    assert.equal(outcomeFor(policy, busy, mode), expected, `${policy}/${busy}/${mode}`);
  }
});

test('the router queues a task and injects only a short amendment', () => {
  const short = 'use the staging branch instead';
  const long = 'rewrite the whole adapter: '.padEnd(400, 'x');

  assert.equal(busyPolicyFor('task', short), 'queue', 'a task must not land mid-turn');
  assert.equal(busyPolicyFor(undefined, short), 'queue', 'the default intent is a task');
  assert.equal(busyPolicyFor('amendment', short), 'inject', 'a small correction goes in now');
  assert.equal(
    busyPolicyFor('amendment', long),
    'queue',
    'a text too long to be an amendment is queued, not injected',
  );
  assert.equal(busyPolicyFor('amendment', short, 5), 'queue', 'the bound is configurable');
});
