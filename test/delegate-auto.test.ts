/**
 * The `auto` policy: native when the service offers it, pool when it does not,
 * and pool when the native attempt is refused. One test per case.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDelegator, isNativeFallback } from '../src/services/delegate.ts';
import type {
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  DelegateInput,
  NativeLaunch,
  StartInput,
  StartedConversation,
  SubagentMode,
} from '../src/types.ts';
import { CapabilityError, RateLimitError } from '../src/types.ts';

const ALL: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };

interface FakeOptions {
  readonly subagents: SubagentMode;
  readonly launch?: (input: DelegateInput) => Promise<NativeLaunch>;
}

interface FakeBridge extends Bridge {
  readonly launched: DelegateInput[];
  readonly started: StartInput[];
  readonly sent: string[];
}

function fakeBridge(options: FakeOptions): FakeBridge {
  const launched: DelegateInput[] = [];
  const started: StartInput[] = [];
  const sent: string[] = [];
  let next = 1;

  const bridge: FakeBridge = {
    name: 'autotest',
    implemented: true,
    capabilities: ALL,
    inbound: 'poll',
    delivery: 'midstream',
    subagents: options.subagents,
    launched,
    started,
    sent,
    ...(options.launch
      ? {
          async launchChild(input: DelegateInput): Promise<NativeLaunch> {
            launched.push(input);
            return options.launch?.(input) ?? { conversationId: 'native-1' };
          },
        }
      : {}),
    async findByTitle(): Promise<ConversationSummary | undefined> {
      return undefined;
    },
    async list(): Promise<ConversationSummary[]> {
      return [];
    },
    async read(id: string): Promise<ConversationRead> {
      const messages: BridgeMessage[] = [];
      return {
        id,
        state: { id, running: false, status: 'finished' },
        messages,
        finalAnswer: 'pool answer',
      };
    },
    async send(id: string, text: string) {
      sent.push(`${id}:${text}`);
      return {
        id: 'sent-1',
        ok: true,
        delivery: 'queued' as const,
        message: {
          service: 'autotest',
          conversationId: id,
          id: 'sent-1',
          role: 'user',
          text,
          kind: 'message' as const,
          timestamp: '',
          raw: undefined,
        },
      };
    },
    async start(input: StartInput): Promise<StartedConversation> {
      started.push(input);
      const id = `pool-${String(next)}`;
      next += 1;
      return { id };
    },
    async status(id: string): Promise<ConversationState> {
      return { id, running: false, status: 'finished', sandbox: 'RUNNING' };
    },
    async subscribe(): Promise<never> {
      throw new Error('not used');
    },
  };
  return bridge;
}

test('auto runs native when the service launches the child', async () => {
  const bridge = fakeBridge({ subagents: 'native', launch: async () => ({ conversationId: 'child-9' }) });
  const handle = await createDelegator(bridge).delegate({ task: 'Goal\ndo it' });

  assert.equal(handle.path, 'native');
  assert.equal(handle.conversationId, 'child-9');
  assert.equal(bridge.launched.length, 1);
  // The pool was never touched: no conversation started, nothing sent.
  assert.equal(bridge.started.length, 0);
  assert.equal(bridge.sent.length, 0);
});

test('auto falls back to pool when native refuses', async () => {
  const bridge = fakeBridge({
    subagents: 'native',
    launch: async () => {
      throw new CapabilityError('this key cannot launch a child');
    },
  });
  const handle = await createDelegator(bridge).delegate({ task: 'Goal\ndo it' });

  assert.equal(handle.path, 'pool');
  assert.equal(handle.conversationId, 'pool-1');
  const status = await handle.status();
  assert.equal(status.fallbackReason, 'this key cannot launch a child');
  // The same brief reached the pool: a fallback is not a rewrite.
  assert.deepEqual(bridge.started, [{ message: 'Goal\ndo it' }]);
});

test('auto falls back to pool on a plan limit', async () => {
  const bridge = fakeBridge({
    subagents: 'native',
    launch: async () => {
      throw new RateLimitError('plan limit reached', 1_000);
    },
  });
  const handle = await createDelegator(bridge).delegate({ task: 'Goal\ndo it' });
  assert.equal(handle.path, 'pool');
  const status = await handle.status();
  assert.match(status.fallbackReason ?? '', /plan limit/);
});

test('auto runs pool when the adapter declares none', async () => {
  const bridge = fakeBridge({ subagents: 'none' });
  const handle = await createDelegator(bridge).delegate({ task: 'Goal\ndo it' });

  assert.equal(handle.path, 'pool');
  assert.equal(handle.conversationId, 'pool-1');
  assert.equal(bridge.launched.length, 0);
  const status = await handle.status();
  assert.equal(status.fallbackReason, undefined);
});

test('native policy on a pool adapter is a capability error, not a quiet pool run', async () => {
  const bridge = fakeBridge({ subagents: 'pool' });
  await assert.rejects(
    () => createDelegator(bridge).delegate({ task: 'Goal\ndo it', policy: 'native' }),
    (error: unknown) => {
      assert.ok(error instanceof CapabilityError);
      assert.match(error.message, /has no native child launch/);
      return true;
    },
  );
  assert.equal(bridge.started.length, 0);
});

test('an auth failure is not a fallback: it is the answer', async () => {
  const bridge = fakeBridge({
    subagents: 'native',
    launch: async () => {
      throw Object.assign(new Error('401 unauthorized'), { name: 'BridgeError', code: 'http', status: 401 });
    },
  });
  await assert.rejects(() => createDelegator(bridge).delegate({ task: 'Goal\ndo it' }), /401 unauthorized/);
  assert.equal(bridge.started.length, 0);
});

test('isNativeFallback tells a refusal from a bad request', () => {
  assert.equal(isNativeFallback(new CapabilityError('no')), true);
  assert.equal(isNativeFallback(new RateLimitError('slow', 10)), true);
  assert.equal(isNativeFallback(Object.assign(new Error('gone'), { name: 'BridgeError', status: 403 })), true);
  assert.equal(isNativeFallback(Object.assign(new Error('bad'), { name: 'BridgeError', status: 401 })), false);
  assert.equal(isNativeFallback(new Error('boom')), false);
});
