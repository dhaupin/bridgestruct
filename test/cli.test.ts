import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli.ts';
import type { CliIO } from '../src/cli.ts';
import { json, mockFetch } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-cli-key-9f8e7d6c5b4a';
const SESSION_KEY = 'session-cli-key-1a2b3c4d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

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

function listFetch(): typeof fetch {
  return mockFetch(() =>
    json({
      items: [conversation({ session_api_key: SESSION_KEY })],
    }),
  ).fetch;
}

test('services lists every adapter and says which are not implemented', async () => {
  const { code, out } = await run(['services'], { env: {} });
  assert.equal(code, 0);
  assert.equal(out.length, 4);
  assert.match(out[0] ?? '', /^openhands \| implemented \| configured: no \| capabilities: list, read, send, start, status$/);
  assert.match(out[1] ?? '', /^freebuff \| not implemented yet \| configured: no \| capabilities: none$/);
  assert.match(out[2] ?? '', /^vant \| not implemented yet/);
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
            kind: 'ObservationEvent',
            tool_name: 'finish',
            observation: { content: [{ type: 'text', text: 'All done.' }] },
          },
          {
            kind: 'MessageEvent',
            llm_message: { role: 'user', content: 'Please fix the build.' },
          },
        ],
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
    if (call.url.endsWith('/api/v1/app-conversations')) return json({ id: 'new-conv', execution_status: 'running' });
    return json({ ok: true });
  });

  const sent = await run(['openhands', 'send', CONV_ID, 'keep', 'going'], { fetch });
  assert.equal(sent.code, 0);
  assert.deepEqual(sent.out, [`sent to ${CONV_ID}`]);
  assert.equal(calls[0]?.method, 'POST');
  assert.ok(calls[0]?.url.endsWith(`/api/v1/app-conversations/${CONV_ID}/send-message`));
  assert.deepEqual(JSON.parse(calls[0]?.body ?? 'null'), {
    content: [{ type: 'text', text: 'keep going' }],
  });

  const started = await run(['openhands', 'start', 'owner/repo', 'do', 'work'], { fetch });
  assert.equal(started.code, 0);
  assert.deepEqual(started.out[0], 'started new-conv');
  assert.deepEqual(JSON.parse(calls[1]?.body ?? 'null'), {
    initial_message: { content: [{ type: 'text', text: 'do work' }] },
    selected_repository: 'owner/repo',
  });
});

test('openhands status prints the state', async () => {
  const { fetch } = mockFetch(() => json([conversation({ execution_status: 'finished', sandbox_status: 'stopped' })]));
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
});

test('--version prints the package version', async () => {
  const { code, out } = await run(['--version']);
  assert.equal(code, 0);
  assert.match(out[0] ?? '', /^\d+\.\d+\.\d+$/);
});
