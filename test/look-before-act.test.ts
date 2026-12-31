/**
 * Look before act on send: read the lane state first, warn on a midstream send,
 * refuse a gone or failed lane, and allow up to 3 good-faith tries with QoS.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createOpenHandsBridge } from '../src/adapters/openhands.ts';
import { defaultContext } from '../src/context.ts';
import { createActions } from '../src/services/plan.ts';
import type { RunResult } from '../src/services/plan.ts';
import { main } from '../src/srv/cli.ts';
import type { CliIO } from '../src/srv/cli.ts';
import type { AdapterContext, Clock } from '../src/types.ts';
import { createMemoryCursorStore } from '../src/services/cursor-store.ts';
import { json, mockFetch } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-look-key-7f6e5d4c3b2a';
const SESSION_KEY = 'session-look-1a2b3c4d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-look-'));
}

function conversation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CONV_ID,
    conversation_url: `https://app.all-hands.dev/api/v1/conversations/${CONV_ID}`,
    session_api_key: SESSION_KEY,
    execution_status: 'running',
    sandbox_status: 'running',
    ...overrides,
  };
}

interface TestClock extends Clock {
  readonly sleeps: number[];
}

function fakeClock(start = 1_700_000_000_000): TestClock {
  let now = start;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
  };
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

const committed = (run: RunResult): Extract<RunResult, { dryRun: false }> => {
  if (run.dryRun) assert.fail('a commit returned a plan');
  return run;
};

test('an idle lane is delivered to and resumes: the turn is started', async () => {
  const clock = fakeClock();
  let probes = 0;
  const { fetch, calls } = mockFetch((call: Call) => {
    if (call.method === 'POST') return json({ ok: true });
    probes += 1;
    if (probes <= 2) {
      return json([conversation({ execution_status: 'finished', sandbox_status: 'running' })]);
    }
    return json([conversation({ execution_status: 'running', sandbox_status: 'running' })]);
  });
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
  const actions = createActions({ bridge, clock });

  const run = committed(await actions.run({ kind: 'send', service: 'openhands', conversationId: CONV_ID, message: 'carry on' }));

  assert.equal(run.committed, true);
  assert.equal(run.receipt.tryCase, 'started');
  assert.equal(run.receipt.started, true);
  assert.equal((run.receipt.result as { resumed?: boolean }).resumed, true);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
});

test('a running lane gets the plain midstream warning in the CLI output', async () => {
  const { fetch } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversation()]),
  );
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: tmpHome(),
    platform: 'linux',
    warn: () => {},
    store: createMemoryCursorStore(),
    fetch,
  };

  const code = await main(['openhands', 'send', CONV_ID, 'midstream task'], io);

  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.match(out.join('\n'), /may be recorded without starting a turn/);
  assert.match(out.join('\n'), /check the lane state/);
});

test('a gone or failed lane is refused and named, and no POST is made', async () => {
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'GET'
      ? json([conversation({ execution_status: 'finished', sandbox_status: 'stopped' })])
      : json({ ok: true }),
  );
  const bridge = createOpenHandsBridge(context({ fetch }));

  const result = await bridge.send(CONV_ID, 'anyone there');

  assert.equal(result.ok, false);
  assert.equal(result.delivery, 'refused');
  assert.match(result.reason ?? '', /gone \(sandbox: stopped\)/);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0);
});

test('a typed refusal is not retried', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ detail: 'bad key' }, 403) : json([conversation()]),
  );
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });

  const run = committed(await actions.run({ kind: 'send', service: 'openhands', conversationId: CONV_ID, message: 'refused task' }));

  assert.equal(run.committed, false);
  assert.equal(run.receipt.outcome, 'failed');
  assert.equal(run.receipt.tryCase, 'typed_refusal');
  assert.equal(run.receipt.try, 1);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1, 'a typed refusal costs one POST');
  assert.deepEqual(clock.sleeps, [], 'a typed refusal does not back off or retry');
});

test('a good-faith resend after a recorded-but-not-started send is allowed', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversation()]),
  );
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });
  const action = { kind: 'send' as const, service: 'openhands', conversationId: CONV_ID, message: 'start the work' };

  const first = committed(await actions.run(action));
  assert.equal(first.committed, true);
  assert.equal(first.receipt.try, 1);
  assert.equal(first.receipt.tryCase, 'recorded_not_started');
  assert.equal(first.receipt.started, false);

  const second = committed(await actions.run(action));
  assert.equal(second.committed, true);
  assert.equal(second.reused, false, 'the good-faith resend is not blocked by dedupe');
  assert.equal(second.receipt.try, 2);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 2);
});

test('a good-faith resend is exempt from the budget gate', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversation()]),
  );
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });
  const action = {
    kind: 'send' as const,
    service: 'openhands',
    conversationId: CONV_ID,
    message: 'budgeted task',
    context: { budget: { limit: 1, spent: 0 } },
  };

  const first = committed(await actions.run(action));
  assert.equal(first.committed, true);
  const second = committed(await actions.run(action));
  assert.equal(second.committed, true, 'the resend rides past the budget gate');
  assert.equal(calls.filter((call) => call.method === 'POST').length, 2);
});

test('the 4th attempt is refused and reports the lane state plainly', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ ok: true }) : json([conversation()]),
  );
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });
  const action = { kind: 'send' as const, service: 'openhands', conversationId: CONV_ID, message: 'try again' };

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const run = committed(await actions.run(action));
    assert.equal(run.committed, true, `attempt ${attempt} is allowed`);
    assert.equal(run.receipt.try, attempt);
  }
  assert.equal(calls.filter((call) => call.method === 'POST').length, 3);

  const fourth = committed(await actions.run(action));
  assert.equal(fourth.committed, false);
  assert.equal(fourth.reused, false);
  assert.equal(fourth.receipt.outcome, 'refused');
  assert.equal(fourth.receipt.error?.code, 'E_GOOD_FAITH');
  assert.match(fourth.receipt.error?.message ?? '', /3 good-faith tries did not start a turn/);
  assert.match(fourth.receipt.error?.message ?? '', /lane state: status: running \(running\)/);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 3, 'the 4th attempt posts nothing');
  const rows = await actions.ledger.list();
  assert.equal(rows.filter((row) => row.tryCase === 'recorded_not_started').length, 3);
});

test('a transport miss retries after the retry-after answer, one try at a time', async () => {
  const clock = fakeClock();
  let posts = 0;
  const { fetch } = mockFetch((call: Call) => {
    if (call.method !== 'POST') return json([conversation()]);
    posts += 1;
    if (posts === 1) {
      return new Response(JSON.stringify({ detail: 'slow down' }), {
        status: 429,
        headers: { 'retry-after': '2', 'content-type': 'application/json' },
      });
    }
    return json({ ok: true });
  });
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });

  const run = committed(await actions.run({ kind: 'send', service: 'openhands', conversationId: CONV_ID, message: 'after a miss' }));

  assert.equal(run.committed, true);
  assert.equal(run.receipt.try, 2);
  assert.equal(posts, 2);
  assert.deepEqual(clock.sleeps, [2000], 'the retry-after header is honoured');
  const rows = await actions.ledger.list();
  assert.equal(rows[0]?.tryCase, 'transport_miss');
  assert.equal(rows[0]?.try, 1);
});

test('three transport misses stop, record each case and report the lane state', async () => {
  const clock = fakeClock();
  const { fetch, calls } = mockFetch((call: Call) =>
    call.method === 'POST' ? json({ detail: 'server down' }, 503) : json([conversation()]),
  );
  const ctx = context({ fetch, clock });
  const bridge = createOpenHandsBridge(ctx);
  const actions = createActions({ bridge, clock });

  const run = committed(await actions.run({ kind: 'send', service: 'openhands', conversationId: CONV_ID, message: 'server down' }));

  assert.equal(run.committed, false);
  assert.equal(run.receipt.outcome, 'failed');
  assert.equal(run.receipt.try, 3);
  assert.match(run.receipt.error?.message ?? '', /3 good-faith tries did not start a turn/);
  assert.match(run.receipt.error?.message ?? '', /try 1: transport_miss/);
  assert.match(run.receipt.error?.message ?? '', /try 3: transport_miss/);
  assert.match(run.receipt.error?.message ?? '', /lane state: status: running/);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 3, '3 tries in total');
  assert.equal(clock.sleeps.length, 2, 'one QoS wait between tries');
});
