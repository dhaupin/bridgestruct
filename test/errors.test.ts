import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHttpClient } from '../src/connectors/http.ts';
import { createRouter } from '../src/services/router.ts';
import { getBridge } from '../src/registry.ts';
import {
  BridgeError,
  CapabilityError,
  MissingKeyError,
  RateLimitError,
  UnsupportedError,
} from '../src/types.ts';
import { mockFetch } from './helpers.ts';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-errors-'));
}

/** Run a call that must throw, and hand back what it threw. */
async function thrown(call: () => Promise<unknown>): Promise<BridgeError> {
  try {
    await call();
  } catch (err) {
    assert.ok(err instanceof BridgeError, `expected a BridgeError, got ${String(err)}`);
    return err;
  }
  throw new Error('the call was expected to throw and did not');
}

test('a missing key is a MissingKeyError that names the variable to set', async () => {
  const bridge = getBridge('openhands', { env: {}, homedir: tmpHome(), warn: () => {} });
  const error = await thrown(() => bridge.list());

  assert.ok(error instanceof MissingKeyError);
  assert.equal(error.code, 'missing_key');
  // The caller can act on the message without parsing anything else.
  assert.match(error.message, /BRIDGESTRUCT_OPENHANDS_KEY/);
});

test('a route to a service that declares nothing is a CapabilityError, before any call', async () => {
  const router = createRouter({
    bridges: {
      openhands: getBridge('openhands', { env: { BRIDGESTRUCT_OPENHANDS_KEY: 'k' }, homedir: tmpHome() }),
      'kilo-cloud': getBridge('kilo-cloud', { env: {}, homedir: tmpHome(), warn: () => {} }),
    },
  });
  const error = await thrown(() =>
    router.forwardOnce({
      from: { service: 'openhands', conversationId: 'a' },
      to: { service: 'kilo-cloud', conversationId: 'b' },
    }),
  );

  assert.ok(error instanceof CapabilityError);
  assert.equal(error.code, 'capability');
  assert.match(error.message, /kilo-cloud.*"send" capability/);
});

test('an adapter with no contract behind it is an UnsupportedError that names the key', async () => {
  const bridge = getBridge('freebuff', { env: {}, homedir: tmpHome(), warn: () => {} });
  assert.equal(bridge.implemented, false);
  const error = await thrown(() => bridge.send('any', 'hello'));

  assert.ok(error instanceof UnsupportedError);
  assert.equal(error.code, 'unsupported');
  assert.match(error.message, /not implemented yet/);
});

test('a 429 is a RateLimitError that carries the wait the service named', async () => {
  const { fetch } = mockFetch(
    () =>
      new Response('slow down', {
        status: 429,
        headers: { 'retry-after': '2' },
      }),
  );
  const client = createHttpClient({ fetch, retries: 0 });
  const error = await thrown(() => client.send({ method: 'GET', url: 'https://api.example.com/x' }));

  assert.ok(error instanceof RateLimitError);
  assert.equal(error.code, 'rate_limit');
  assert.equal(error.status, 429);
  assert.equal(error.retryAfterMs, 2000);
});

test('the four failures are told apart by class and by code, not by message text', async () => {
  const missing = new MissingKeyError('x');
  const capability = new CapabilityError('x');
  const unsupported = new UnsupportedError('x');
  const rate = new RateLimitError('x');

  // Same message, four outcomes: a caller switches on the class or the code.
  const codes = [missing, capability, unsupported, rate].map((error) => error.code);
  assert.deepEqual(codes, ['missing_key', 'capability', 'unsupported', 'rate_limit']);
  assert.equal(new Set(codes).size, 4);
  assert.ok(missing instanceof BridgeError && rate instanceof BridgeError);
});
