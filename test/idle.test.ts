import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge, sandboxAlive, toState } from '../src/adapters/openhands.ts';
import { defaultContext } from '../src/context.ts';
import { waitForResume } from '../src/services/resume.ts';
import { startPoller } from '../src/services/subscribe.ts';
import type { PollerTimers } from '../src/services/subscribe.ts';
import { endpointSettings, createSettings } from '../src/settings.ts';
import { BridgeError } from '../src/types.ts';
import type { AdapterContext, Clock, ConversationState } from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-test-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-key-1a2b3c4d5e6f';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-idle-'));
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
    execution_status: 'finished',
    sandbox_status: 'running',
    ...overrides,
  };
}

/** A clock whose sleeps cost nothing: they only move the hands. */
function fakeClock(start = 1_700_000_000_000): Clock & { advance(ms: number): void; time(): number } {
  let now = start;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
    time: () => now,
  };
}

interface FakeTimers extends PollerTimers {
  readonly pending: number;
  /** Fire the earliest pending timer, then let the loop's microtasks settle. */
  tick(): Promise<boolean>;
  nowMs(): number;
}

function fakeTimers(): FakeTimers {
  let now = 0;
  let sequence = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    nowMs: () => now,
    setTimeout: (run, ms) => {
      sequence += 1;
      timers.set(sequence, { at: now + ms, run });
      return sequence;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
    get pending() {
      return timers.size;
    },
    async tick() {
      // The loop's first poll is a microtask, so give it a turn before looking
      // for the sleep it schedules.
      await new Promise<void>((resolve) => setImmediate(resolve));
      let earliest: [number, { at: number; run: () => void }] | undefined;
      for (const entry of timers) {
        if (!earliest || entry[1].at < earliest[1].at) earliest = entry;
      }
      if (!earliest) return false;
      timers.delete(earliest[0]);
      now = earliest[1].at;
      earliest[1].run();
      // Let the poller's awaits resolve before the next timer fires.
      await new Promise<void>((resolve) => setImmediate(resolve));
      return true;
    },
  };
}

test('status reports idle and resumable when the agent stopped and the sandbox is alive', () => {
  const idle = toState(conversationRecord(), CONV_ID);
  assert.equal(idle.running, false);
  assert.equal(idle.idle, true);
  assert.equal(idle.resumable, true);

  const running = toState(conversationRecord({ execution_status: 'running' }), CONV_ID);
  assert.equal(running.idle, false);
  assert.equal(running.resumable, false);

  const gone = toState(conversationRecord({ sandbox_status: 'stopped' }), CONV_ID);
  assert.equal(gone.running, false);
  assert.equal(gone.idle, false);
  assert.equal(gone.resumable, false);

  const unknown = toState({ id: CONV_ID, execution_status: 'finished' }, CONV_ID);
  assert.equal(unknown.running, false);
  assert.equal(unknown.idle, undefined);
  assert.equal(unknown.resumable, undefined);

  assert.equal(sandboxAlive('RUNNING'), true);
  assert.equal(sandboxAlive('paused'), true);
  assert.equal(sandboxAlive('terminated'), false);
  assert.equal(sandboxAlive(undefined), undefined);
});

test('a send to an idle agent resumes inside the timeout and reports how long it waited', async () => {
  const clock = fakeClock();
  let probes = 0;
  const { fetch, calls } = mockFetch((call: Call) => {
    if (call.method === 'POST') return json({ ok: true });
    probes += 1;
    // The pre-read sees an idle agent; the third probe sees it running again.
    if (probes <= 3) return json([conversationRecord()]);
    return json([conversationRecord({ execution_status: 'running' })]);
  });
  const ctx = context({
    fetch,
    clock,
    env: {
      BRIDGESTRUCT_OPENHANDS_KEY: KEY,
      BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: '180000',
      BRIDGESTRUCT_OPENHANDS_RESUME_POLL_MS: '5000',
    },
  });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'carry on');

  assert.equal(result.ok, true);
  assert.equal(result.resumed, true);
  assert.equal(result.waitedMs, 15_000);
  assert.equal(ctx.outbox?.has(result.message.id), true);
  // Two probes read idle, the third read running: the message went first.
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
  assert.ok(calls[0]?.method === 'GET');
});

test('a send to an idle agent that never comes back returns ok with resumed false, and the message is recorded', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversationRecord()]),
  );
  const ctx = context({
    fetch,
    clock,
    env: {
      BRIDGESTRUCT_OPENHANDS_KEY: KEY,
      BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: '60000',
      BRIDGESTRUCT_OPENHANDS_RESUME_POLL_MS: '5000',
    },
  });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'are you there');

  assert.equal(result.ok, true, 'a timeout is not a failure: the service accepted the message');
  assert.equal(result.resumed, false);
  assert.equal(result.waitedMs, 60_000);
  assert.equal(result.message.text, 'are you there');
  assert.equal(ctx.outbox?.size, 1);
  assert.equal(ctx.outbox?.hasText('openhands', 'are you there'), true);
  // 60s of waiting at 5s a probe is twelve probes, and no more.
  assert.equal(calls.filter((call) => call.method === 'GET').length, 13);
});

test('a refused send stays an error and is not waited on', async () => {
  const clock = fakeClock();
  const { fetch } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ detail: 'nope' }, 403) : json([conversationRecord()]),
  );
  const bridge = createOpenHandsBridge(context({ fetch, clock }));

  await assert.rejects(
    () => bridge.send(CONV_ID, 'hello'),
    (err: unknown) => {
      assert.ok(err instanceof BridgeError);
      assert.equal(err.status, 403);
      return true;
    },
  );
});

test('RESUME_TIMEOUT_MS=0 turns the wait off, so a send returns at once', async () => {
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversationRecord()]),
  );
  const ctx = context({
    fetch,
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY, BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: '0' },
  });
  const bridge = createOpenHandsBridge(ctx);

  const result = await bridge.send(CONV_ID, 'hello');

  assert.equal(result.resumed, undefined);
  assert.equal(result.waitedMs, undefined);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST'],
  );
});

test('a resume wait stops on a terminal state instead of burning the timeout', async () => {
  const clock = fakeClock();
  let probes = 0;
  const outcome = await waitForResume({
    probe: async () => {
      probes += 1;
      const state: ConversationState = {
        id: CONV_ID,
        running: false,
        status: 'error',
        sandbox: 'stopped',
        idle: false,
        resumable: false,
      };
      return state;
    },
    timeoutMs: 180_000,
    pollMs: 5_000,
    clock,
  });

  assert.equal(outcome.resumed, false);
  assert.equal(outcome.waited, true);
  assert.equal(outcome.waitedMs, 5_000);
  assert.equal(probes, 1);
});

test('a probe that throws is not a failed send: the wait keeps asking until the deadline', async () => {
  const clock = fakeClock();
  let probes = 0;
  const outcome = await waitForResume({
    probe: async () => {
      probes += 1;
      if (probes === 1) throw new Error('network blip');
      return { id: CONV_ID, running: true, status: 'running' };
    },
    timeoutMs: 30_000,
    pollMs: 5_000,
    clock,
  });

  assert.equal(outcome.resumed, true);
  assert.equal(outcome.waitedMs, 10_000);
});

test('the poller backs off to the cap and never past it', async () => {
  const timers = fakeTimers();
  const sleeps: number[] = [];
  const originalSet = timers.setTimeout.bind(timers);
  (timers as unknown as { setTimeout: PollerTimers['setTimeout'] }).setTimeout = (run, ms) => {
    sleeps.push(ms);
    return originalSet(run, ms);
  };

  const errors: Error[] = [];
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => {
      throw new Error('503');
    },
    emit: () => {},
    intervalMs: 100,
    maxIntervalMs: 400,
    backoffFactor: 2,
    timers,
    onError: (error) => errors.push(error),
  });

  for (let index = 0; index < 8; index += 1) await timers.tick();
  await subscription.close();

  // The first failure doubles the 100ms interval before the sleep, then the
  // cap takes over and stays there.
  assert.equal(sleeps[0], 200);
  assert.ok(
    sleeps.slice(1).every((ms) => ms === 400),
    `every later sleep is the 400ms cap (got ${sleeps.join(',')})`,
  );
  assert.ok(errors.length >= 8, `every failed poll reports once (${errors.length})`);
  assert.ok(errors.every((error) => error.message === '503'));
});

test('no timer is left behind after close()', async () => {
  const timers = fakeTimers();
  let polls = 0;
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => {
      polls += 1;
      return { messages: [] };
    },
    emit: () => {},
    intervalMs: 1_000,
    timers,
  });

  await timers.tick();
  await timers.tick();
  assert.ok(polls >= 2);
  assert.equal(timers.pending, 1, 'one sleep is pending while the loop runs');

  await subscription.close();

  assert.equal(subscription.closed, true);
  assert.equal(timers.pending, 0, 'close() cleared the pending sleep');
  const before = polls;
  await timers.tick();
  assert.equal(polls, before, 'and nothing polls after close');
});

test('the heartbeat probes the state while nothing arrives, and only on its own cadence', async () => {
  const timers = fakeTimers();
  let heartbeats = 0;
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => ({ messages: [] }),
    emit: () => {},
    intervalMs: 100,
    heartbeatMs: 1_000,
    timers,
    heartbeat: async () => {
      heartbeats += 1;
    },
  });

  for (let index = 0; index < 25; index += 1) await timers.tick();
  await subscription.close();

  assert.equal(heartbeats, 2, '25 polls of 100ms is 2.5s: two heartbeats, not twenty-five');
  assert.equal(timers.pending, 0);
});

test('the heartbeat waits for IDLE_AFTER_MS of quiet before it starts', async () => {
  const timers = fakeTimers();
  let heartbeats = 0;
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => ({ messages: [] }),
    emit: () => {},
    intervalMs: 100,
    heartbeatMs: 1_000,
    idleAfterMs: 5_000,
    timers,
    heartbeat: async () => {
      heartbeats += 1;
    },
  });

  for (let index = 0; index < 40; index += 1) await timers.tick();
  assert.equal(heartbeats, 0, 'four seconds of quiet is not idle yet');

  for (let index = 0; index < 20; index += 1) await timers.tick();
  await subscription.close();

  assert.ok(heartbeats >= 2, `past five seconds the heartbeat runs (${heartbeats})`);
  assert.equal(timers.pending, 0);
});

test('a message resets the quiet clock, so a busy conversation never heartbeats', async () => {
  const timers = fakeTimers();
  let heartbeats = 0;
  let polls = 0;
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => {
      polls += 1;
      return {
        messages: [
          {
            service: 'openhands',
            conversationId: 'conv',
            id: `m${polls}`,
            role: 'assistant',
            text: 'still here',
            kind: 'message' as const,
            timestamp: '2026-12-30T20:00:00Z',
            raw: {},
          },
        ],
      };
    },
    emit: () => {},
    intervalMs: 100,
    heartbeatMs: 1_000,
    idleAfterMs: 500,
    timers,
    heartbeat: async () => {
      heartbeats += 1;
    },
  });

  for (let index = 0; index < 30; index += 1) await timers.tick();
  await subscription.close();

  assert.equal(heartbeats, 0);
});

test('the heartbeat is off when HEARTBEAT_MS is 0', async () => {
  const timers = fakeTimers();
  let heartbeats = 0;
  const subscription = startPoller({
    storeKey: 'openhands:conv',
    store: { get: () => undefined, set: () => {} },
    poll: async () => ({ messages: [] }),
    emit: () => {},
    intervalMs: 100,
    heartbeatMs: 0,
    timers,
    heartbeat: async () => {
      heartbeats += 1;
    },
  });

  for (let index = 0; index < 30; index += 1) await timers.tick();
  await subscription.close();

  assert.equal(heartbeats, 0);
});

test('endpoint settings: the per-service name wins, the process-wide one is the fallback', () => {
  const own = createSettings({
    env: {
      BRIDGESTRUCT_POLL_MS: '7000',
      BRIDGESTRUCT_OPENHANDS_POLL_MS: '9000',
      BRIDGESTRUCT_KILO_CLOUD_POLL_MS: '11000',
    },
  });
  assert.equal(endpointSettings(own, 'openhands').pollMs, 9_000);
  assert.equal(endpointSettings(own, 'kilo-cloud').pollMs, 11_000, 'a dash reads as an underscore');
  assert.equal(endpointSettings(own, 'vant').pollMs, 7_000, 'the global value is the fallback');
  assert.equal(endpointSettings(own, 'vant').resumeTimeoutMs, 180_000, 'and the constant is the default');
});

test('a bad timing value names the variable it came from', () => {
  const settings = createSettings({ env: { BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: 'soon' } });
  assert.throws(
    () => endpointSettings(settings, 'openhands'),
    (err: unknown) => {
      assert.ok(err instanceof BridgeError);
      assert.equal(err.code, 'config');
      assert.match(err.message, /BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS/);
      return true;
    },
  );

  const tooBig = createSettings({ env: { BRIDGESTRUCT_HEARTBEAT_MS: '99999999999' } });
  assert.throws(
    () => endpointSettings(tooBig, 'vant'),
    (err: unknown) => {
      assert.ok(err instanceof BridgeError);
      assert.match(err.message, /BRIDGESTRUCT_HEARTBEAT_MS/);
      return true;
    },
  );
});

test('the shipped global names still work, so an existing install does not change', () => {
  const settings = createSettings({
    env: { BRIDGESTRUCT_POLL_INTERVAL_MS: '8000', BRIDGESTRUCT_POLL_MAX_INTERVAL_MS: '30000' },
  });
  const endpoint = endpointSettings(settings, 'openhands');
  assert.equal(endpoint.pollMs, 8_000);
  assert.equal(endpoint.pollMaxMs, 30_000);

  const own = createSettings({
    env: {
      BRIDGESTRUCT_POLL_INTERVAL_MS: '8000',
      BRIDGESTRUCT_OPENHANDS_POLL_MS: '9000',
    },
  });
  assert.equal(endpointSettings(own, 'openhands').pollMs, 9_000, 'the endpoint still wins');
});

test('the defaults are the behaviour the code had before the block existed', () => {
  const settings = createSettings({ env: {} });
  assert.deepEqual(endpointSettings(settings, 'openhands'), {
    pollMs: 5_000,
    pollMaxMs: 60_000,
    heartbeatMs: 300_000,
    idleAfterMs: 600_000,
    resumeTimeoutMs: 180_000,
    resumePollMs: 5_000,
  });
});
