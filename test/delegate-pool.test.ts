/**
 * The pool delegator: reuse by exact title, refuse a dead sandbox, start when
 * nothing matches, and return the child's final answer.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDelegator } from '../src/services/delegate.ts';
import type {
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  StartInput,
  StartedConversation,
  SubagentMode,
} from '../src/types.ts';
import { CapabilityError } from '../src/types.ts';

interface FakeConversation {
  readonly id: string;
  title?: string;
  sandbox?: string;
  running?: boolean | null;
  answer?: string;
}

interface PoolOptions {
  readonly conversations?: FakeConversation[];
  readonly subagents?: SubagentMode;
  readonly capabilities?: Partial<BridgeCapabilities>;
  readonly findByTitle?: boolean;
}

interface PoolBridge extends Bridge {
  readonly sent: { id: string; text: string }[];
  readonly started: StartInput[];
  readonly lookups: string[];
}

const ALL: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };

function poolBridge(options: PoolOptions = {}): PoolBridge {
  const conversations = options.conversations ?? [];
  const capabilities = { ...ALL, ...options.capabilities };
  const sent: { id: string; text: string }[] = [];
  const started: StartInput[] = [];
  const lookups: string[] = [];
  let next = 1;

  const find = (id: string): FakeConversation => {
    const found = conversations.find((conversation) => conversation.id === id);
    if (!found) throw new Error(`no conversation ${id}`);
    return found;
  };

  const bridge: PoolBridge = {
    name: 'pooltest',
    implemented: true,
    capabilities,
    inbound: 'poll',
    delivery: 'midstream',
    subagents: options.subagents ?? 'pool',
    sent,
    started,
    lookups,
    ...(options.findByTitle === false
      ? {}
      : {
          async findByTitle(title: string): Promise<ConversationSummary | undefined> {
            lookups.push(title);
            const found = conversations.find((conversation) => conversation.title === title);
            return found === undefined ? undefined : { id: found.id, ...(found.title ? { title: found.title } : {}) };
          },
        }),
    async list(): Promise<ConversationSummary[]> {
      return conversations.map((conversation) => ({ id: conversation.id }));
    },
    async read(id: string): Promise<ConversationRead> {
      const found = find(id);
      const messages: BridgeMessage[] = [];
      const read: ConversationRead = {
        id,
        state: await bridge.status(id),
        messages,
        ...(found.answer === undefined ? {} : { finalAnswer: found.answer }),
      };
      return read;
    },
    async send(id: string, text: string) {
      const found = find(id);
      sent.push({ id, text });
      found.running = true;
      return {
        id: `sent-${String(sent.length)}`,
        ok: true,
        delivery: 'queued' as const,
        message: {
          service: 'pooltest',
          conversationId: id,
          id: `sent-${String(sent.length)}`,
          role: 'user',
          text,
          kind: 'message' as const,
          timestamp: '2026-12-30T00:00:00Z',
          raw: undefined,
        },
      };
    },
    async start(input: StartInput): Promise<StartedConversation> {
      started.push(input);
      const id = `new-${String(next)}`;
      next += 1;
      conversations.push({ id, running: true });
      return { id };
    },
    async status(id: string): Promise<ConversationState> {
      const found = find(id);
      const state: ConversationState = {
        id,
        running: found.running ?? true,
        status: found.running === false ? 'finished' : 'running',
      };
      if (found.sandbox !== undefined) state.sandbox = found.sandbox;
      return state;
    },
    async subscribe(): Promise<never> {
      throw new Error('not used');
    },
  };
  return bridge;
}

const BRIEF = 'Goal\nfix the failing test';

test('pool reuses a conversation with the exact title', async () => {
  const bridge = poolBridge({
    conversations: [{ id: 'conv-1', title: 'docs pass', sandbox: 'RUNNING', running: false }],
  });
  const handle = await createDelegator(bridge).delegate({ task: BRIEF, title: 'docs pass' });

  assert.equal(handle.path, 'pool');
  assert.equal(handle.conversationId, 'conv-1');
  assert.deepEqual(bridge.sent, [{ id: 'conv-1', text: BRIEF }]);
  assert.equal(bridge.started.length, 0);
  assert.deepEqual(bridge.lookups, ['docs pass']);

  const status = await handle.status();
  assert.equal(status.reused, true);
  assert.equal(status.title, 'docs pass');
});

test('pool refuses a found conversation whose sandbox is gone', async () => {
  const bridge = poolBridge({
    conversations: [{ id: 'conv-2', title: 'old task', sandbox: 'MISSING' }],
  });

  await assert.rejects(
    () => createDelegator(bridge).delegate({ task: BRIEF, title: 'old task' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /is archived \(sandbox: MISSING\)/);
      assert.match(error.message, /Pass a different title/);
      assert.equal((error as { code?: string }).code, 'sandbox_gone');
      return true;
    },
  );
  // Nothing was sent and nothing was started: a refusal, not a silent fork.
  assert.equal(bridge.sent.length, 0);
  assert.equal(bridge.started.length, 0);
});

test('pool starts a conversation when no title matches, and returns its id', async () => {
  const bridge = poolBridge({ conversations: [{ id: 'conv-1', title: 'someone else', sandbox: 'RUNNING' }] });
  const handle = await createDelegator(bridge).delegate({
    task: BRIEF,
    title: 'new task',
    repository: 'dhaupin/bridgestruct',
  });

  assert.equal(handle.path, 'pool');
  assert.equal(handle.conversationId, 'new-1');
  assert.deepEqual(bridge.started, [{ message: BRIEF, repository: 'dhaupin/bridgestruct' }]);
  assert.equal(bridge.sent.length, 0);
  assert.deepEqual(bridge.lookups, ['new task']);

  const status = await handle.status();
  assert.equal(status.reused, false);
  assert.equal(status.title, 'new task');
});

test('pool starts a conversation when the adapter cannot search by title', async () => {
  const bridge = poolBridge({ findByTitle: false });
  const handle = await createDelegator(bridge).delegate({ task: BRIEF, title: 'anything' });
  assert.equal(handle.conversationId, 'new-1');
  assert.equal(bridge.lookups.length, 0);
});

test('the result is the child final answer', async () => {
  const bridge = poolBridge({
    conversations: [{ id: 'conv-3', title: 'docs pass', sandbox: 'RUNNING', running: false, answer: 'done: docs updated' }],
  });
  const handle = await createDelegator(bridge).delegate({ task: BRIEF, title: 'docs pass' });
  const result = await handle.result({ waitMs: 10 });

  assert.equal(result.state, 'done');
  assert.equal(result.answer, 'done: docs updated');
  assert.equal(result.conversationId, 'conv-3');
  assert.equal(result.path, 'pool');
});

test('a finished child with no answer is a failure, not a done', async () => {
  const conversation: FakeConversation = { id: 'conv-4', title: 'docs pass', sandbox: 'RUNNING', running: true };
  const bridge = poolBridge({ conversations: [conversation] });
  const handle = await createDelegator(bridge).delegate({ task: BRIEF, title: 'docs pass' });
  conversation.running = false;
  const result = await handle.status();
  assert.equal(result.state, 'failed');
  assert.match(result.reason ?? '', /without a final answer/);
});

test('result waits through running, then returns the answer', async () => {
  const conversation: FakeConversation = { id: 'conv-5', title: 'docs pass', sandbox: 'RUNNING', running: true };
  const bridge = poolBridge({ conversations: [conversation] });
  const handle = await createDelegator(bridge, { pollMs: 1 }).delegate({ task: BRIEF, title: 'docs pass' });

  setTimeout(() => {
    conversation.running = false;
    conversation.answer = 'done after a while';
  }, 15);

  const result = await handle.result({ waitMs: 2_000 });
  assert.equal(result.state, 'done');
  assert.equal(result.answer, 'done after a while');
});

test('result stops waiting at waitMs and says the child is still running', async () => {
  const bridge = poolBridge({
    conversations: [{ id: 'conv-6', title: 'docs pass', sandbox: 'RUNNING', running: true }],
  });
  const handle = await createDelegator(bridge, { pollMs: 1 }).delegate({ task: BRIEF, title: 'docs pass' });
  const result = await handle.result({ waitMs: 5 });
  assert.equal(result.state, 'running');
  assert.match(result.reason ?? '', /still running/);
});

test('pool refuses to start when the adapter declares no start', async () => {
  const bridge = poolBridge({ capabilities: { start: false } });
  await assert.rejects(
    () => createDelegator(bridge).delegate({ task: BRIEF, title: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof CapabilityError);
      assert.match(error.message, /declares no start capability/);
      return true;
    },
  );
});

test('an empty adapter refuses the pool with the capability it is missing', async () => {
  const bridge = poolBridge({ capabilities: { start: false, send: false, status: false } });
  await assert.rejects(() => createDelegator(bridge).delegate({ task: BRIEF }), CapabilityError);
});

test('cancel says plainly that there is no verified stop', async () => {
  const bridge = poolBridge({ conversations: [{ id: 'conv-7', title: 'docs pass', sandbox: 'RUNNING' }] });
  const handle = await createDelegator(bridge).delegate({ task: BRIEF, title: 'docs pass' });
  await assert.rejects(() => handle.cancel(), /no verified stop/);
});

test('an empty task is refused before anything is launched', async () => {
  const bridge = poolBridge({});
  await assert.rejects(() => createDelegator(bridge).delegate({ task: '   ' }), /needs a task text/);
  assert.equal(bridge.started.length, 0);
});
