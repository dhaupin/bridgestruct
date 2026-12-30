import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { configFilePath, envVarFor, lookupKey } from '../src/keys.ts';
import { BridgeError } from '../src/types.ts';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-keys-'));
}

test('env var names follow BRIDGESTRUCT_<SERVICE>_KEY', () => {
  assert.equal(envVarFor('openhands'), 'BRIDGESTRUCT_OPENHANDS_KEY');
  assert.equal(envVarFor('kilo-cloud'), 'BRIDGESTRUCT_KILO_CLOUD_KEY');
  assert.equal(envVarFor('freebuff'), 'BRIDGESTRUCT_FREEBUFF_KEY');
});

test('config path is ~/.config/bridgestruct/keys.json on Linux and macOS', () => {
  assert.equal(
    configFilePath({ homedir: '/home/dev', platform: 'linux' }),
    path.join('/home/dev', '.config', 'bridgestruct', 'keys.json'),
  );
  assert.equal(
    configFilePath({ homedir: '/Users/dev', platform: 'darwin' }),
    path.join('/Users/dev', '.config', 'bridgestruct', 'keys.json'),
  );
});

test('config path is the AppData folder on Windows', () => {
  assert.equal(
    configFilePath({ homedir: 'C:\\Users\\dev', platform: 'win32', appData: 'C:\\Users\\dev\\AppData\\Roaming' }),
    path.join('C:\\Users\\dev\\AppData\\Roaming', 'bridgestruct', 'keys.json'),
  );
  assert.equal(
    configFilePath({ homedir: 'C:\\Users\\dev', platform: 'win32' }),
    path.join('C:\\Users\\dev', 'AppData', 'Roaming', 'bridgestruct', 'keys.json'),
  );
});

test('env var wins over the config file', () => {
  const configDir = tmpDir();
  fs.writeFileSync(path.join(configDir, 'keys.json'), JSON.stringify({ openhands: 'file-key' }));

  const fromEnv = lookupKey('openhands', { configDir, env: { BRIDGESTRUCT_OPENHANDS_KEY: ' env-key ' } });
  assert.deepEqual(fromEnv, { key: 'env-key', source: 'env' });

  const fromFile = lookupKey('openhands', { configDir, env: {} });
  assert.equal(fromFile?.key, 'file-key');
  assert.equal(fromFile?.source, 'file');
  assert.equal(fromFile?.file, path.join(configDir, 'keys.json'));
});

test('a missing env var and missing file return undefined', () => {
  const configDir = tmpDir();
  assert.equal(lookupKey('openhands', { configDir, env: {} }), undefined);
  assert.equal(lookupKey('openhands', { configDir, env: { BRIDGESTRUCT_OPENHANDS_KEY: '   ' } }), undefined);
});

test('an open config file warns and a 600 file does not', () => {
  const configDir = tmpDir();
  const file = path.join(configDir, 'keys.json');
  fs.writeFileSync(file, JSON.stringify({ openhands: 'file-key' }));

  fs.chmodSync(file, 0o644);
  const openWarnings: string[] = [];
  assert.equal(
    lookupKey('openhands', { configDir, env: {}, platform: 'linux', warn: (m) => openWarnings.push(m) })?.key,
    'file-key',
  );
  assert.equal(openWarnings.length, 1);
  assert.ok(openWarnings[0]?.includes(file));
  assert.match(openWarnings[0] ?? '', /chmod 600/);

  fs.chmodSync(file, 0o600);
  const closedWarnings: string[] = [];
  lookupKey('openhands', { configDir, env: {}, platform: 'linux', warn: (m) => closedWarnings.push(m) });
  assert.equal(closedWarnings.length, 0);
});

test('Windows does not run the POSIX permission check', () => {
  const configDir = tmpDir();
  fs.writeFileSync(path.join(configDir, 'keys.json'), JSON.stringify({ openhands: 'file-key' }));
  fs.chmodSync(path.join(configDir, 'keys.json'), 0o644);
  const warnings: string[] = [];
  lookupKey('openhands', { configDir, env: {}, platform: 'win32', warn: (m) => warnings.push(m) });
  assert.equal(warnings.length, 0);
});

test('malformed JSON throws without echoing file content', () => {
  const configDir = tmpDir();
  fs.writeFileSync(path.join(configDir, 'keys.json'), '{"openhands": "secret-in-file"');

  assert.throws(
    () => lookupKey('openhands', { configDir, env: {}, warn: () => {} }),
    (err: unknown) => {
      assert.ok(err instanceof BridgeError);
      assert.match(err.message, /not valid JSON/);
      assert.ok(!err.message.includes('secret-in-file'));
      return true;
    },
  );
});

test('non-object JSON and missing service entries are handled', () => {
  const configDir = tmpDir();
  fs.writeFileSync(path.join(configDir, 'keys.json'), '["not", "an", "object"]');
  assert.throws(() => lookupKey('openhands', { configDir, env: {}, warn: () => {} }), /JSON object/);

  fs.writeFileSync(path.join(configDir, 'keys.json'), JSON.stringify({ vant: 'v-key' }));
  assert.equal(lookupKey('openhands', { configDir, env: {}, warn: () => {} }), undefined);
  assert.equal(lookupKey('vant', { configDir, env: {}, warn: () => {} })?.key, 'v-key');
});
