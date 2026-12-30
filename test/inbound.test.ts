import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createInboundRegistry,
  createWebhookReceiver,
} from '../src/services/inbound.ts';
import { UnsupportedError } from '../src/types.ts';
import type { InboundRequest } from '../src/services/inbound.ts';

const request: InboundRequest = {
  headers: { 'x-signature': 'abc' },
  body: JSON.stringify({ conversation_id: 'c1', text: 'hi' }),
};

test('no service has a receiver until one is registered', () => {
  const registry = createInboundRegistry();

  assert.deepEqual(registry.describe(), []);
  assert.equal(registry.get('openhands'), undefined);
});

test('a delivery for a service with no receiver names the polling path instead', () => {
  const registry = createInboundRegistry();

  assert.throws(
    () => registry.handle('openhands', request),
    (err: unknown) => {
      assert.ok(err instanceof UnsupportedError);
      assert.match(err.message, /only OpenHands receives today, by polling/i);
      return true;
    },
  );
});

test('a registered webhook receiver verifies, parses and reports its transport', () => {
  const registry = createInboundRegistry();
  registry.register(
    createWebhookReceiver({
      service: 'freebuff',
      verify: (incoming) => incoming.headers['x-signature'] === 'abc',
      parse: (incoming) => {
        const body = JSON.parse(incoming.body) as { conversation_id: string; text: string };
        return [
          {
            service: 'freebuff',
            conversationId: body.conversation_id,
            deliveryId: incoming.headers['x-signature'],
            payload: body,
          },
        ];
      },
    }),
  );

  assert.deepEqual(registry.describe(), [{ service: 'freebuff', transport: 'webhook' }]);

  const deliveries = registry.handle('freebuff', request);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]?.conversationId, 'c1');
  assert.equal(deliveries[0]?.deliveryId, 'abc');
});

test('a receiver that cannot verify the request refuses it', () => {
  const registry = createInboundRegistry();
  registry.register(
    createWebhookReceiver({
      service: 'kilo-cloud',
      verify: () => false,
      parse: () => [],
    }),
  );

  assert.throws(() => registry.handle('kilo-cloud', request), UnsupportedError);
});
