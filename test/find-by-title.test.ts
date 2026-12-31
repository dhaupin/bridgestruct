/**
 * `findByTitle` on the OpenHands adapter, and the native refusal that makes
 * `auto` fall through to the pool.
 *
 * The search endpoint filters with `title__contains`, so the exact comparison
 * is the adapter's job: a substring match is not a title.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge } from '../src/adapters/openhands.ts';
import { defaultContext } from '../src/context.ts';
import type { AdapterContext } from '../src/types.ts';
import { BridgeError, CapabilityError, UsageError } from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';

const KEY = 'oh-test-key-9f8e7d6c5b4a';

function context(fetchImpl: typeof fetch): AdapterContext {
  return defaultContext({
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-find-')),
    platform: 'linux',
    warn: () => {},
    fetch: fetchImpl,
  });
}

function searchPage(items: unknown[]): Response {
  return json({ items, next_page_id: null });
}

test('findByTitle returns the conversation with that exact title', async () => {
  const { fetch, calls } = mockFetch(() =>
    searchPage([
      { id: 'a1', title: 'docs pass' },
      { id: 'b2', title: 'docs pass number two' },
    ]),
  );
  const bridge = createOpenHandsBridge(context(fetch));
  const found = await bridge.findByTitle?.('docs pass');

  assert.equal(found?.id, 'a1');
  assert.equal(found?.title, 'docs pass');
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.match(call.url, /app-conversations\/search\?title__contains=docs\+pass/);
  assert.match(call.url, /limit=50/);
  assert.equal(call.headers.authorization, `Bearer ${KEY}`);
});

test('findByTitle returns nothing when only a longer title matches', async () => {
  const { fetch } = mockFetch(() => searchPage([{ id: 'b2', title: 'docs pass number two' }]));
  const bridge = createOpenHandsBridge(context(fetch));
  assert.equal(await bridge.findByTitle?.('docs pass'), undefined);
});

test('findByTitle refuses to choose between two identical titles', async () => {
  const { fetch } = mockFetch(() =>
    searchPage([
      { id: 'a1', title: 'docs pass' },
      { id: 'c3', title: 'docs pass' },
    ]),
  );
  const bridge = createOpenHandsBridge(context(fetch));
  await assert.rejects(() => bridge.findByTitle?.('docs pass') ?? Promise.resolve(), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'ambiguous_title');
    assert.match(error.message, /a1, c3/);
    assert.match(error.message, /more specific/);
    return true;
  });
});

test('findByTitle refuses a blank title instead of searching for everything', async () => {
  const { fetch, calls } = mockFetch(() => searchPage([]));
  const bridge = createOpenHandsBridge(context(fetch));
  await assert.rejects(() => bridge.findByTitle?.('   ') ?? Promise.resolve(), UsageError);
  assert.equal(calls.length, 0);
});

test('the native launch refuses, and says which API it would need', async () => {
  const { fetch, calls } = mockFetch(() => json({}));
  const bridge = createOpenHandsBridge(context(fetch));

  assert.equal(bridge.subagents, 'native');
  assert.ok(bridge.launchChild);
  await assert.rejects(
    () => bridge.launchChild?.({ task: 'Goal\ndo it' }) ?? Promise.resolve(),
    (error: unknown) => {
      assert.ok(error instanceof CapabilityError);
      assert.match(error.message, /start_child_conversation/);
      assert.match(error.message, /X-Access-Token/);
      assert.match(error.message, /policy "pool" or "auto"/);
      return true;
    },
  );
  // The refusal is a fact about the API, not a request that failed: nothing was called.
  assert.equal(calls.length, 0);
});

test('the empty slots declare none, so nothing is invented for them', async () => {
  const { getBridge } = await import('../src/registry.ts');
  const { fetch } = mockFetch(() => json({}));
  for (const name of ['freebuff', 'vant', 'kilo-cloud']) {
    const bridge = getBridge(name, context(fetch));
    assert.equal(bridge.subagents, 'none', name);
    assert.equal(bridge.launchChild, undefined, name);
    assert.equal(bridge.findByTitle, undefined, name);
  }
});
