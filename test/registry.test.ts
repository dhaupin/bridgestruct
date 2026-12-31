import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { configuredBridges, getBridge, isBridgeConfigured, listBridgeNames } from '../src/registry.ts';
import { UnsupportedError } from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-registry-'));
}

const quiet = (): void => {};

test('every service is registered by name', () => {
  assert.deepEqual(listBridgeNames(), ['openhands', 'freebuff', 'vant', 'kilo-cloud']);
});

test('openhands is implemented, declares every capability and polls for inbound', () => {
  const bridge = getBridge('openhands', { env: {}, homedir: tmpHome(), warn: quiet });
  assert.equal(bridge.name, 'openhands');
  assert.equal(bridge.implemented, true);
  assert.equal(bridge.inbound, 'poll');
  assert.deepEqual(bridge.capabilities, {
    list: true,
    read: true,
    send: true,
    start: true,
    status: true,
  });
});

test('vant is implemented, in-process, and starts a child through its own spawn', () => {
  const bridge = getBridge('vant', { env: {}, homedir: tmpHome(), warn: quiet });
  assert.equal(bridge.name, 'vant');
  assert.equal(bridge.implemented, true);
  assert.equal(bridge.inbound, 'none');
  assert.equal(bridge.delivery, 'midstream');
  assert.equal(bridge.subagents, 'native');
  assert.deepEqual(bridge.capabilities, {
    list: true,
    read: true,
    send: true,
    start: true,
    status: true,
  });
});

test('the empty slots declare no capabilities, no inbound path and throw UnsupportedError', async () => {
  for (const name of ['freebuff', 'kilo-cloud']) {
    const bridge = getBridge(name, { env: {}, homedir: tmpHome(), warn: quiet });
    assert.equal(bridge.name, name);
    assert.equal(bridge.implemented, false);
    assert.equal(bridge.inbound, 'none');
    assert.deepEqual(bridge.capabilities, {
      list: false,
      read: false,
      send: false,
      start: false,
      status: false,
    });
    await assert.rejects(() => bridge.list(), (err: unknown) => {
      assert.ok(err instanceof UnsupportedError);
      assert.match(err.message, /not implemented yet/);
      return true;
    });
    await assert.rejects(() => bridge.status('x'), UnsupportedError);
    await assert.rejects(() => bridge.subscribe('x', () => {}), UnsupportedError);
  }
});

test('unknown service names are refused with the known list', () => {
  assert.throws(
    () => getBridge('nope', { env: {}, homedir: tmpHome(), warn: quiet }),
    /unknown service "nope".*openhands, freebuff, vant, kilo-cloud/,
  );
});

test('configuredBridges lists only services with a key and a caller can loop over them', async () => {
  const { fetch } = mockFetch(() => json({ items: [] }));
  const ctx = {
    env: { BRIDGESTRUCT_OPENHANDS_KEY: 'oh-key-1234567890' },
    homedir: tmpHome(),
    warn: quiet,
    fetch,
  };

  assert.equal(isBridgeConfigured('openhands', ctx), true);
  assert.equal(isBridgeConfigured('freebuff', ctx), false);
  assert.deepEqual(
    configuredBridges(ctx).map((bridge) => bridge.name),
    ['openhands'],
  );

  let listed = 0;
  for (const bridge of configuredBridges(ctx)) {
    if (!bridge.capabilities.list) continue;
    await bridge.list();
    listed += 1;
  }
  assert.equal(listed, 1);
});

test('a key in keys.json also marks a service as configured', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-registry-keys-'));
  fs.writeFileSync(path.join(configDir, 'keys.json'), JSON.stringify({ vant: 'vant-key-1234567890' }));
  const ctx = { env: {}, configDir, homedir: tmpHome(), warn: quiet };

  assert.equal(isBridgeConfigured('vant', ctx), true);
  assert.deepEqual(
    configuredBridges(ctx).map((bridge) => bridge.name),
    ['vant'],
  );
});
