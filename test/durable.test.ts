import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createFileQueue, createMemoryQueue } from '../src/services/queue-store.ts';
import type { QueuedDelivery } from '../src/services/queue-store.ts';

const run = promisify(execFile);
const FIXTURES = path.join(import.meta.dirname, 'fixtures');

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-durable-'));
}

function entry(overrides: Partial<QueuedDelivery> = {}): QueuedDelivery {
  return {
    id: 'route:a->b|m1',
    route: 'route:a:1->b:2',
    to: { service: 'b', conversationId: '2' },
    text: 'the answer',
    sourceMessageId: 'm1',
    queuedAt: '2026-12-30T00:00:00.000Z',
    attempts: 1,
    lastError: 'busy',
    ...overrides,
  };
}

/** One router pass in its own process, against the file-backed fake service. */
async function routePass(files: {
  messages: string;
  state: string;
  queue: string;
  cursor: string;
}): Promise<{ sent: string[]; pending: number }> {
  const { stdout } = await run(process.execPath, [
    path.join(FIXTURES, 'route-pass.ts'),
    `--messages=${files.messages}`,
    `--state=${files.state}`,
    `--queue=${files.queue}`,
    `--cursor=${files.cursor}`,
  ]);
  return JSON.parse(stdout) as { sent: string[]; pending: number };
}

async function followPass(files: { messages: string; cursor: string; max: number }): Promise<string[]> {
  const { stdout } = await run(process.execPath, [
    path.join(FIXTURES, 'follow-pass.ts'),
    `--messages=${files.messages}`,
    `--cursor=${files.cursor}`,
    `--max=${files.max}`,
  ]);
  return (JSON.parse(stdout) as { delivered: string[] }).delivered;
}

test('the file queue writes one atomic file per entry and a new instance reads it back', () => {
  const dir = tmpDir();
  const queue = createFileQueue(dir);
  queue.add(entry());
  queue.add(entry({ id: 'route:a->b|m2', sourceMessageId: 'm2', queuedAt: '2026-12-30T00:00:01.000Z', text: 'later' }));

  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 2);
  assert.equal(
    names.every((name) => name.endsWith('.json')),
    true,
    `a temporary file was left behind: ${names.join(', ')}`,
  );

  // A new instance is what the next process sees.
  const reopened = createFileQueue(dir);
  assert.deepEqual(
    reopened.entries().map((item) => item.sourceMessageId),
    ['m1', 'm2'],
  );

  reopened.remove('route:a->b|m1');
  assert.equal(createFileQueue(dir).size, 1);
});

test('the file queue skips one damaged entry instead of losing the queue', () => {
  const dir = tmpDir();
  createFileQueue(dir).add(entry());
  fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');

  const reported: string[] = [];
  const queue = createFileQueue(dir, { onBadEntry: (file) => reported.push(path.basename(file)) });
  assert.equal(queue.entries().length, 1);
  assert.deepEqual(reported, ['broken.json']);
});

test('the memory queue keeps one entry per id, so a retry cannot duplicate it', () => {
  const queue = createMemoryQueue();
  queue.add(entry());
  queue.add(entry({ attempts: 2 }));
  assert.equal(queue.size, 1);
  assert.equal(queue.entries()[0]?.attempts, 2);
});

test('two processes: A parks a message while the service is busy, B delivers it exactly once', async () => {
  const dir = tmpDir();
  const files = {
    messages: path.join(dir, 'messages.json'),
    state: path.join(dir, 'state.json'),
    queue: path.join(dir, 'queue'),
    cursor: path.join(dir, 'cursors.json'),
  };
  fs.writeFileSync(
    files.messages,
    JSON.stringify([{ id: 'm1', role: 'assistant', text: 'the answer' }]),
  );
  fs.writeFileSync(files.state, JSON.stringify({ busy: true, delivered: [] }));

  // Process A: the destination is mid-turn, so nothing is delivered and the
  // message is parked on disk.
  const first = await routePass(files);
  assert.deepEqual(first, { sent: [], pending: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(files.state, 'utf8')).delivered, []);
  assert.equal(createFileQueue(files.queue).size, 1);

  // The turn ends.
  fs.writeFileSync(files.state, JSON.stringify({ busy: false, delivered: [] }));

  // Process B: a different process, with no memory of A, delivers it once.
  const second = await routePass(files);
  assert.deepEqual(second, { sent: ['the answer'], pending: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(files.state, 'utf8')).delivered, ['the answer']);
  assert.equal(createFileQueue(files.queue).size, 0);

  // A third process finds nothing to do, and the destination still has one copy.
  const third = await routePass(files);
  assert.deepEqual(third, { sent: [], pending: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(files.state, 'utf8')).delivered, ['the answer']);
});

test('two processes: an inbound cursor survives the restart, so nothing is delivered twice', async () => {
  const dir = tmpDir();
  const messages = path.join(dir, 'messages.json');
  const cursor = path.join(dir, 'cursors.json');
  fs.writeFileSync(
    messages,
    JSON.stringify([
      { id: 'm1', role: 'assistant', text: 'one' },
      { id: 'm2', role: 'assistant', text: 'two' },
    ]),
  );

  assert.deepEqual(await followPass({ messages, cursor, max: 2 }), ['one', 'two']);

  fs.writeFileSync(
    messages,
    JSON.stringify([
      { id: 'm1', role: 'assistant', text: 'one' },
      { id: 'm2', role: 'assistant', text: 'two' },
      { id: 'm3', role: 'assistant', text: 'three' },
    ]),
  );

  // A new process reads the cursor file, so the two it already saw stay seen.
  assert.deepEqual(await followPass({ messages, cursor, max: 3 }), ['three']);
});
