import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryCursorStore } from '../src/services/cursor-store.ts';
import { createOutbox } from '../src/services/outbox.ts';
import { createRouter, routeKey } from '../src/services/router.ts';
import type { Route } from '../src/services/router.ts';
import { CapabilityError } from '../src/types.ts';
import type {
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  BusyPolicy,
  ConversationRead,
  DeliveryMode,
  ReadOptions,
  SendOptions,
  SendResult,
  Subscription,
} from '../src/types.ts';
import { waitFor } from './helpers.ts';

interface MemoryBridge extends Bridge {
  readonly messages: BridgeMessage[];
  readonly sent: { conversationId: string; text: string; whenBusy?: BusyPolicy }[];
  add(message: BridgeMessage): void;
}

function memoryBridge(
  name: string,
  capabilities: Partial<BridgeCapabilities> = {},
  conversationId = 'conv',
  delivery: DeliveryMode = 'midstream',
): MemoryBridge {
  const caps: BridgeCapabilities = {
    list: true,
    read: true,
    send: true,
    start: true,
    status: true,
    ...capabilities,
  };
  const messages: BridgeMessage[] = [];
  const sent: { conversationId: string; text: string; whenBusy?: BusyPolicy }[] = [];
  const outbox = createOutbox();

  const bridge: MemoryBridge = {
    name,
    implemented: true,
    capabilities: caps,
    inbound: 'none',
    delivery,
    subagents: 'none',
    messages,
    sent,
    add(message) {
      messages.push(message);
    },
    async list() {
      return [];
    },
    async read(id: string, options?: ReadOptions): Promise<ConversationRead> {
      if (!caps.read) throw new CapabilityError(`${name} cannot read`);
      const start = options?.cursor
        ? messages.findIndex((message) => message.id === options.cursor) + 1
        : 0;
      const slice = messages.slice(start);
      const last = slice.at(-1);
      return {
        id,
        state: { id, running: false, status: 'finished' },
        messages: slice,
        ...(last ? { cursor: last.id } : {}),
      };
    },
    async send(id: string, text: string, options?: SendOptions): Promise<SendResult> {
      if (!caps.send) throw new CapabilityError(`${name} cannot send`);
      sent.push({
        conversationId: id,
        text,
        ...(options?.whenBusy ? { whenBusy: options.whenBusy } : {}),
      });
      const stored: BridgeMessage = {
        service: name,
        conversationId: id,
        id: `out-${sent.length}`,
        role: 'user',
        text,
        kind: 'message',
        timestamp: new Date().toISOString(),
        raw: {},
      };
      outbox.append(stored);
      return { id, ok: true, delivery: 'delivered', message: stored };
    },
    async start() {
      return { id: conversationId };
    },
    async status(id: string) {
      return { id, running: false, status: 'finished' };
    },
    async subscribe(): Promise<Subscription> {
      return { closed: true, close: async () => {} };
    },
  };
  return bridge;
}

function message(
  service: string,
  id: string,
  text: string,
  role = 'assistant',
  kind: BridgeMessage['kind'] = 'message',
): BridgeMessage {
  return {
    service,
    conversationId: `${service}-conv`,
    id,
    role,
    text,
    kind,
    timestamp: `2026-12-30T20:00:0${id.slice(-1)}Z`,
    raw: {},
  };
}

const route: Route = {
  from: { service: 'alpha', conversationId: 'a1' },
  to: { service: 'beta', conversationId: 'b1' },
};

test('a route forwards new agent messages and records the cursor', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta');
  alpha.add(message('alpha', 'm1', 'first'));
  alpha.add(message('alpha', 'm2', 'second', 'user'));

  const store = createMemoryCursorStore();
  const router = createRouter({ bridges: { alpha, beta }, store });

  const sent = await router.forwardOnce(route);

  assert.deepEqual(
    sent.map((entry) => entry.text),
    ['first'],
  );
  // A task route queues, so a message never lands mid-turn.
  assert.deepEqual(beta.sent, [{ conversationId: 'b1', text: 'first', whenBusy: 'queue' }]);
  assert.equal(store.get(routeKey(route)), 'm2');
});

test('a second pass forwards nothing already seen and nothing old', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta');
  alpha.add(message('alpha', 'm1', 'first'));
  const router = createRouter({ bridges: { alpha, beta } });

  await router.forwardOnce(route);
  const again = await router.forwardOnce(route);
  assert.deepEqual(again, []);

  alpha.add(message('alpha', 'm2', 'second'));
  const fresh = await router.forwardOnce(route);
  assert.deepEqual(
    fresh.map((entry) => entry.text),
    ['second'],
  );
  assert.equal(beta.sent.length, 2);
});

test('user messages are not forwarded by default, which stops an immediate bounce', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta');
  alpha.add(message('alpha', 'm1', 'from the user', 'user'));

  const router = createRouter({ bridges: { alpha, beta } });
  const sent = await router.forwardOnce(route);

  assert.deepEqual(sent, []);
  assert.deepEqual(beta.sent, []);
});

test('text already delivered to the destination is not delivered again, even for user roles', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta');
  const outbox = createOutbox();
  const router = createRouter({ bridges: { alpha, beta }, outbox });

  alpha.add(message('alpha', 'm1', 'echo me'));
  await router.forwardOnce({ ...route, roles: ['assistant', 'agent', 'user'] });
  assert.equal(beta.sent.length, 1);

  // The destination now shows the same text; a route back must not repeat it.
  beta.add(message('beta', 'b1', 'echo me', 'user'));
  const back = await router.forwardOnce({
    from: { service: 'beta', conversationId: 'b1' },
    to: { service: 'alpha', conversationId: 'a1' },
    roles: ['assistant', 'agent', 'user'],
  });

  assert.deepEqual(back, []);
  assert.equal(alpha.sent.length, 0);
});

test('a route to a bridge without the send capability is refused', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta', { send: false });
  alpha.add(message('alpha', 'm1', 'hello'));

  const router = createRouter({ bridges: { alpha, beta } });

  await assert.rejects(() => router.forwardOnce(route), (err: unknown) => {
    assert.ok(err instanceof CapabilityError);
    assert.match(err.message, /send/);
    return true;
  });
});

test('start records a baseline first, so history is not replayed into the destination', async () => {
  const alpha = memoryBridge('alpha');
  const beta = memoryBridge('beta');
  alpha.add(message('alpha', 'm1', 'old'));

  const router = createRouter({ bridges: { alpha, beta }, intervalMs: 10 });
  const subscription = await router.start(route);

  assert.equal(beta.sent.length, 0, 'the baseline pass sends nothing');

  alpha.add(message('alpha', 'm2', 'new'));
  await waitFor(() => beta.sent.length === 1, 'the forwarded message');
  await router.close();
  assert.equal(subscription.closed, true);

  assert.deepEqual(
    beta.sent.map((entry) => entry.text),
    ['new'],
  );
});
