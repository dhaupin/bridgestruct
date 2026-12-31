import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createKeyGate } from '../src/gate.ts';
import { getBridge } from '../src/registry.ts';
import { CapabilityError, MissingKeyError, UnsupportedError, UsageError } from '../src/types.ts';
import type { BridgeCapabilities, CapabilityGate } from '../src/types.ts';

const KEY = 'oh-gate-key-9f8e7d6c5b4a';

const ALL: BridgeCapabilities = {
  list: true,
  read: true,
  send: true,
  start: true,
  status: true,
};

const NONE: BridgeCapabilities = {
  list: false,
  read: false,
  send: false,
  start: false,
  status: false,
};

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-gate-'));
}

test('a declared capability releases the key', () => {
  const gate = createKeyGate({
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: tmpHome(),
    platform: 'linux',
    warn: () => {},
  });

  assert.equal(gate.keyFor('openhands', 'read', ALL), KEY);
  assert.equal(gate.hasKey('openhands'), true);
});

test('an undeclared capability is refused before the key is read', () => {
  // A malformed config file would throw code 'config' if the gate read it.
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-gate-bad-'));
  fs.writeFileSync(path.join(configDir, 'keys.json'), 'not json');

  const gate = createKeyGate({
    env: {},
    homedir: tmpHome(),
    platform: 'linux',
    configDir,
    warn: () => {},
  });

  assert.throws(
    () => gate.keyFor('freebuff', 'send', NONE),
    (err: unknown) => {
      assert.ok(err instanceof CapabilityError);
      assert.match(err.message, /does not declare the "send" capability/);
      return true;
    },
  );
});

test('a missing key is reported with the env var and file, not as a capability problem', () => {
  const homedir = tmpHome();
  const gate = createKeyGate({ env: {}, homedir, platform: 'linux', warn: () => {} });

  assert.throws(
    () => gate.keyFor('openhands', 'list', ALL),
    (err: unknown) => {
      assert.ok(err instanceof MissingKeyError);
      assert.match(err.message, /BRIDGESTRUCT_OPENHANDS_KEY/);
      assert.ok(err.message.includes(path.join(homedir, '.config', 'bridgestruct', 'keys.json')));
      return true;
    },
  );
  assert.equal(gate.hasKey('openhands'), false);
});

test('an empty adapter slot never asks the gate for its key', async () => {
  let asked = 0;
  const spy: CapabilityGate = {
    keyFor() {
      asked += 1;
      return KEY;
    },
    hasKey() {
      return true;
    },
  };

  const bridge = getBridge('kilo-cloud', {
    env: { BRIDGESTRUCT_KILO_CLOUD_KEY: KEY },
    homedir: tmpHome(),
    warn: () => {},
    gate: spy,
  });

  await assert.rejects(() => bridge.send('conv', 'hello'), UnsupportedError);
  await assert.rejects(() => bridge.read('conv'), UnsupportedError);
  assert.equal(asked, 0);
});

test('in-process Vant never asks the gate for a key: its sandbox is the authority', async () => {
  let asked = 0;
  const spy: CapabilityGate = {
    keyFor() {
      asked += 1;
      return KEY;
    },
    hasKey() {
      return true;
    },
  };

  const bridge = getBridge('vant', {
    env: { BRIDGESTRUCT_VANT_KEY: KEY },
    homedir: tmpHome(),
    warn: () => {},
    gate: spy,
  });

  // No lane is configured, so the refusal is a usage error - and no key was
  // ever requested, because a call inside Vant is authorised by its sandbox.
  await assert.rejects(() => bridge.list(), UsageError);
  assert.equal(asked, 0);
});

test('the gate is the only place a key is handed out, so a broker can replace it', async () => {
  const broker: CapabilityGate = {
    keyFor(service, capability, declared) {
      assert.equal(declared[capability], true);
      return `brokered-${service}-key`;
    },
    hasKey() {
      return true;
    },
  };

  const bridge = getBridge('openhands', {
    env: {},
    homedir: tmpHome(),
    warn: () => {},
    gate: broker,
    fetch: (async () =>
      new Response(JSON.stringify([{ id: 'c1', execution_status: 'finished' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
  });

  const state = await bridge.status('c1');
  assert.equal(state.status, 'finished');
});
