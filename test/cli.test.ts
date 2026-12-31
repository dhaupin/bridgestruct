import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../src/srv/cli.ts';
import type { CliIO } from '../src/srv/cli.ts';
import { createMemoryCursorStore } from '../src/services/cursor-store.ts';
import { json, mockFetch, sleep, waitFor } from './helpers.ts';
import type { Clock } from '../src/types.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-cli-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-cli-key-1a2b3c4d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';
const OTHER_ID = '11112222333344445555666677778888';

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-cli-'));
}

function run(argv: string[], io: Partial<CliIO> & { fetch?: typeof fetch } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const full: CliIO = {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: tmpHome(),
    platform: 'linux',
    warn: () => {},
    store: createMemoryCursorStore(),
    ...io,
  };
  return main(argv, full).then((code) => ({ code, out, err }));
}

function conversation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CONV_ID,
    conversation_url: 'https://app.all-hands.dev/api/v1/conversations/conv-1',
    session_api_key: SESSION_KEY,
    execution_status: 'running',
    sandbox_status: 'running',
    title: 'Scale & Servers',
    selected_repository: 'dhaupin/synmergia',
    selected_branch: 'cairn',
    ...overrides,
  };
}

/** A clock whose sleeps only move the hands. */
function fakeClock(start = 1_700_000_000_000): Clock {
  let now = start;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

function listFetch(): typeof fetch {
  return mockFetch(() => json({ items: [conversation()] })).fetch;
}

test('services lists every adapter, its inbound path and which are not implemented', async () => {
  const { code, out } = await run(['services'], { env: {} });
  assert.equal(code, 0);
  assert.equal(out.length, 4);
  assert.equal(
    out[0],
    'openhands | implemented | configured: no | capabilities: list, read, send, start, status | inbound: poll | delivery: midstream | subagents: native',
  );
  assert.equal(
    out[1],
    'freebuff | not implemented yet | configured: no | capabilities: none | inbound: none | delivery: none | subagents: none',
  );
  assert.equal(
    out[2],
    'vant | implemented | configured: no | capabilities: list, read, send, start, status | inbound: none | delivery: midstream | subagents: native',
  );
  assert.match(out[3] ?? '', /^kilo-cloud \| not implemented yet/);
});

test('openhands list prints one line per conversation', async () => {
  const { code, out, err } = await run(['openhands', 'list', '5'], { fetch: listFetch() });
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.equal(out.length, 1);
  assert.equal(out[0], `${CONV_ID} | running | Scale & Servers | dhaupin/synmergia`);
});

test('openhands last prints recent messages, the final answer and the state line', async () => {
  const { fetch } = mockFetch((call: Call) => {
    if (call.url.includes('/events/search')) {
      return json({
        items: [
          {
            id: 'e2',
            kind: 'ObservationEvent',
            tool_name: 'finish',
            timestamp: '2026-12-30T20:00:02Z',
            observation: { content: [{ type: 'text', text: 'All done.' }] },
          },
          {
            id: 'e1',
            kind: 'MessageEvent',
            timestamp: '2026-12-30T20:00:01Z',
            llm_message: { role: 'user', content: 'Please fix the build.' },
          },
        ],
        next_page_id: null,
      });
    }
    return json([conversation({ execution_status: 'finished' })]);
  });

  const { code, out } = await run(['openhands', 'last', CONV_ID], { fetch });
  assert.equal(code, 0);
  assert.ok(out.includes('--- user'));
  assert.ok(out.includes('Please fix the build.'));
  assert.ok(out.includes('--- agent (final)'));
  assert.ok(out.includes('All done.'));
  assert.ok(out.some((line) => line.includes('status: finished (finished)')));
  assert.ok(out.some((line) => line.includes('sandbox: running')));
});

test('openhands send posts the message and openhands start posts the repo', async () => {
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.endsWith('/api/v1/app-conversations')) {
      return json({ id: 'new-conv', execution_status: 'running' });
    }
    return json({ ok: true });
  });

  const sent = await run(['openhands', 'send', CONV_ID, 'keep', 'going'], { fetch });
  assert.equal(sent.code, 0);
  assert.deepEqual(sent.out, [`sent to ${CONV_ID} (delivered)`]);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[1]?.method, 'POST');
  assert.ok(calls[1]?.url.endsWith(`/api/v1/app-conversations/${CONV_ID}/send-message`));
  assert.deepEqual(JSON.parse(calls[1]?.body ?? 'null'), {
    content: [{ type: 'text', text: 'keep going' }],
  });

  const started = await run(['openhands', 'start', 'owner/repo', 'do', 'work'], { fetch });
  assert.equal(started.code, 0);
  assert.deepEqual(started.out[0], 'started new-conv');
  assert.deepEqual(JSON.parse(calls[2]?.body ?? 'null'), {
    initial_message: { content: [{ type: 'text', text: 'do work' }] },
    selected_repository: 'owner/repo',
  });
});

test('openhands status names an idle agent and says a send resumes it', async () => {
  const { fetch } = mockFetch(() => json([conversation({ execution_status: 'finished' })]));

  const { code, out } = await run(['openhands', 'status', CONV_ID], { fetch });
  assert.equal(code, 0);
  assert.ok(out[0]?.includes('status: finished (finished)'));
  assert.ok(out[0]?.includes('sandbox: running'));
  assert.ok(out[0]?.includes('idle: yes, resumable: yes'));
});

test('openhands send reports the resume it waited for', async () => {
  let reads = 0;
  const { fetch } = mockFetch((call: Call) => {
    if (call.method === 'POST') return json({ ok: true });
    reads += 1;
    // Idle at the pre-read, still idle on the first probe, running on the second.
    return json([conversation(reads <= 2 ? { execution_status: 'finished' } : {})]);
  });

  const { code, out } = await run(['openhands', 'send', CONV_ID, 'go', 'on'], {
    fetch,
    clock: fakeClock(),
    env: {
      BRIDGESTRUCT_OPENHANDS_KEY: KEY,
      BRIDGESTRUCT_OPENHANDS_RESUME_TIMEOUT_MS: '180000',
      BRIDGESTRUCT_OPENHANDS_RESUME_POLL_MS: '5000',
    },
  });

  assert.equal(code, 0);
  assert.deepEqual(out, [`sent to ${CONV_ID} (delivered, agent was idle, resumed after 10s)`]);
});

test('openhands status prints the state', async () => {
  const { fetch } = mockFetch(() =>
    json([conversation({ execution_status: 'finished', sandbox_status: 'stopped' })]),
  );
  const { code, out } = await run(['openhands', 'status', CONV_ID], { fetch });
  assert.equal(code, 0);
  assert.equal(out.length, 1);
  assert.match(out[0] ?? '', /status: finished \(finished\) \| sandbox: stopped/);
});

test('errors redact the key and never echo it', async () => {
  const { fetch } = mockFetch(() => json({ detail: `bad key ${KEY}` }, 401));
  const { code, out, err } = await run(['openhands', 'list'], { fetch });
  assert.equal(code, 1);
  assert.deepEqual(out, []);
  assert.equal(err.length, 1);
  assert.ok(!err[0]?.includes(KEY));
  assert.match(err[0] ?? '', /\[redacted\]/);
});

test('a missing key gives a clear error naming the env var', async () => {
  const { code, err } = await run(['openhands', 'list'], { env: {}, fetch: listFetch() });
  assert.equal(code, 1);
  assert.match(err[0] ?? '', /BRIDGESTRUCT_OPENHANDS_KEY/);
});

test('an unimplemented adapter says so and exits 1', async () => {
  const { code, err } = await run(['freebuff', 'list'], {
    env: { BRIDGESTRUCT_FREEBUFF_KEY: 'fb-key-1234567890' },
  });
  assert.equal(code, 1);
  assert.match(err[0] ?? '', /freebuff is not implemented yet/);
});

test('usage errors exit 2', async () => {
  const missingId = await run(['openhands', 'last'], { fetch: listFetch() });
  assert.equal(missingId.code, 2);
  assert.match(missingId.err.join('\n'), /last needs a conversation id/);

  const badCommand = await run(['openhands', 'explode'], { fetch: listFetch() });
  assert.equal(badCommand.code, 2);

  const unknownService = await run(['nope', 'list'], { fetch: listFetch() });
  assert.equal(unknownService.code, 2);
  assert.match(unknownService.err.join('\n'), /unknown service/);

  const shortRoute = await run(['route', 'openhands', CONV_ID], { fetch: listFetch() });
  assert.equal(shortRoute.code, 2);
  assert.match(shortRoute.err.join('\n'), /route needs/);

  const missingFollowId = await run(['openhands', 'follow'], { fetch: listFetch() });
  assert.equal(missingFollowId.code, 2);
  assert.match(missingFollowId.err.join('\n'), /follow needs a conversation id/);
});

test('--version prints the package version', async () => {
  const { code, out } = await run(['--version']);
  assert.equal(code, 0);
  assert.match(out[0] ?? '', /^\d+\.\d+\.\d+$/);
});

test('follow prints a message that arrives after the subscription starts', async () => {
  const history: Record<string, unknown>[] = [
    {
      id: 'm1',
      kind: 'MessageEvent',
      timestamp: '2026-12-30T20:00:01Z',
      llm_message: { role: 'assistant', content: 'old news' },
    },
  ];

  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events?')) {
      const id = new URL(call.url).searchParams.get('id');
      return json(history.filter((event) => event.id === id));
    }
    if (call.url.includes('/events/search')) {
      const url = new URL(call.url);
      if (url.searchParams.get('sort_order') === 'TIMESTAMP_DESC') {
        return json({ items: [...history].reverse(), next_page_id: null });
      }
      const since = url.searchParams.get('timestamp__gte') ?? '';
      return json({
        items: history.filter((event) => String(event.timestamp) >= since),
        next_page_id: null,
      });
    }
    return json([conversation()]);
  });

  const out: string[] = [];
  const err: string[] = [];
  const done = main(['openhands', 'follow', CONV_ID, '--interval=50', '--max=1'], {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir: tmpHome(),
    platform: 'linux',
    warn: () => {},
    store: createMemoryCursorStore(),
    fetch,
  });

  await waitFor(
    () => calls.some((call: Call) => call.url.includes('sort_order=TIMESTAMP_DESC')),
    'the baseline read',
  );
  history.push({
    id: 'm2',
    kind: 'MessageEvent',
    timestamp: '2026-12-30T20:00:02Z',
    llm_message: { role: 'assistant', content: 'new news' },
  });

  const code = await Promise.race([
    done,
    sleep(5000).then(() => {
      throw new Error('follow did not exit after the first message');
    }),
  ]);
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.deepEqual(out, ['--- assistant', 'new news']);
});

test('route --once forwards the newest agent message to the other conversation', async () => {
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events/search')) {
      return json({
        items: [
          {
            id: 'e2',
            kind: 'MessageEvent',
            timestamp: '2026-12-30T20:00:02Z',
            llm_message: { role: 'assistant', content: 'the answer' },
          },
          {
            id: 'e1',
            kind: 'MessageEvent',
            timestamp: '2026-12-30T20:00:01Z',
            llm_message: { role: 'user', content: 'the question' },
          },
        ],
        next_page_id: null,
      });
    }
    if (call.url.includes('/send-message')) return json({ ok: true });
    return json([conversation()]);
  });

  const { code, out, err } = await run(
    ['route', 'openhands', CONV_ID, 'openhands', OTHER_ID, '--once'],
    { fetch },
  );

  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.deepEqual(out, [`forwarded to openhands ${OTHER_ID}: the answer`]);

  const post = calls.find((call: Call) => call.url.includes('/send-message'));
  assert.ok(post);
  assert.ok(post.url.endsWith(`/app-conversations/${OTHER_ID}/send-message`));
  assert.deepEqual(JSON.parse(post.body ?? 'null'), {
    content: [{ type: 'text', text: 'the answer' }],
  });
});

test('route --once with nothing new says so and sends nothing', async () => {
  const { fetch, calls } = mockFetch((call) => {
    if (call.url.includes('/events/search')) return json({ items: [], next_page_id: null });
    return json([conversation()]);
  });

  const { code, out } = await run(
    ['route', 'openhands', CONV_ID, 'openhands', OTHER_ID, '--once'],
    { fetch },
  );

  assert.equal(code, 0);
  assert.deepEqual(out, ['nothing new']);
  assert.equal(calls.some((call: Call) => call.url.includes('/send-message')), false);
});
