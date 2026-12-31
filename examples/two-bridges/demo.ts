/**
 * Two bridges, one router, no keys and no network.
 *
 * `planner` is the sender and `runner` is the receiver. Both are the same
 * `Bridge` shape a real adapter implements; the transport under them is a
 * scripted list of messages and a `busy` flag, so this runs anywhere.
 *
 * What it shows, in four beats:
 *
 * 1. A task reaches a bridge that is mid-turn, so it queues for the end of the turn.
 * 2. A short amendment reaches the same mid-turn bridge, so it is injected into
 *    the running turn instead.
 * 3. The turn ends, and the next message is delivered outright.
 * 4. An adapter that declares no capabilities refuses before any call, so a
 *    misconfigured route fails where the mistake is.
 *
 * Run it: `node examples/two-bridges/demo.ts`
 */
import { createRouter } from '../../src/services/router.ts';
import { createMemoryCursorStore } from '../../src/services/cursor-store.ts';
import { CapabilityError } from '../../src/types.ts';
import type {
  Bridge,
  BridgeCapabilities,
  BridgeMessage,
  DeliveryOutcome,
  SendResult,
} from '../../src/types.ts';

interface ScriptedMessage {
  readonly id: string;
  readonly text: string;
}

/** What one service did with what it was given. */
interface Received {
  readonly text: string;
  readonly outcome: DeliveryOutcome;
}

const ALL: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };
const NONE: BridgeCapabilities = { list: false, read: false, send: false, start: false, status: false };

/**
 * A service over an array. `busy` is the turn it is running; `send` answers the
 * way a real service does, which is what the router's busy rule reacts to.
 */
function createScriptedService(
  name: string,
  messages: readonly ScriptedMessage[],
): {
  bridge: Bridge;
  received: Received[];
  finishTurn(): void;
  append(message: ScriptedMessage): void;
} {
  const script = [...messages];
  const received: Received[] = [];
  let busy = true;

  const toMessage = (message: ScriptedMessage): BridgeMessage => ({
    service: name,
    conversationId: 'conv',
    id: message.id,
    role: 'assistant',
    text: message.text,
    kind: 'message',
    timestamp: '2026-12-30T00:00:00Z',
    raw: message,
  });

  const bridge: Bridge = {
    name,
    implemented: true,
    capabilities: ALL,
    inbound: 'poll',
    delivery: 'midstream',
    subagents: 'none',
    async list() {
      return [];
    },
    async read(_id, options) {
      const start = options?.cursor ? script.findIndex((item) => item.id === options.cursor) + 1 : 0;
      const page = script.slice(start);
      const last = page.at(-1);
      return {
        id: 'conv',
        state: { id: 'conv', running: busy, status: busy ? 'running' : 'finished' },
        messages: page.map(toMessage),
        ...(last ? { cursor: last.id } : {}),
      };
    },
    async send(_id, text, sendOptions): Promise<SendResult> {
      const policy = sendOptions?.whenBusy ?? 'queue';
      const outcome: DeliveryOutcome = !busy
        ? 'delivered'
        : policy === 'inject'
          ? 'injected'
          : policy === 'queue'
            ? 'queued'
            : 'refused';
      received.push({ text, outcome });
      return {
        id: 'conv',
        ok: outcome !== 'refused',
        delivery: outcome,
        message: {
          service: name,
          conversationId: 'conv',
          id: `sent-${received.length}`,
          role: 'user',
          text,
          kind: 'message',
          timestamp: '2026-12-30T00:00:00Z',
          raw: {},
        },
        ...(outcome === 'refused' ? { reason: `${name} is mid-turn and whenBusy is 'error'` } : {}),
      };
    },
    async start() {
      return { id: 'conv' };
    },
    async status() {
      return { id: 'conv', running: busy, status: busy ? 'running' : 'finished' };
    },
    async subscribe() {
      throw new Error('the demo reads once per beat');
    },
  };

  return {
    bridge,
    received,
    finishTurn: () => {
      busy = false;
    },
    append: (message) => {
      script.push(message);
    },
  };
}

/** A slot with no contract behind it: every call refuses, and the key is never read. */
function createEmptySlot(name: string): Bridge {
  const fail = (): never => {
    throw new CapabilityError(`${name} does not declare any capability`);
  };
  return {
    name,
    implemented: false,
    capabilities: NONE,
    inbound: 'none',
    delivery: 'none',
    subagents: 'none',
    list: async () => fail(),
    read: async () => fail(),
    send: async () => fail(),
    start: async () => fail(),
    status: async () => fail(),
    subscribe: async () => fail(),
  };
}

const OUTCOME_WORDS: Record<DeliveryOutcome, string> = {
  delivered: 'delivered',
  queued: 'queued for the end of the turn',
  injected: 'injected into the running turn',
  refused: 'refused',
};

export interface DemoResult {
  readonly transcript: readonly string[];
  readonly received: readonly Received[];
}

export async function runDemo(): Promise<DemoResult> {
  const planner = createScriptedService('planner', [{ id: 'p1', text: 'run the failing test suite' }]);
  const amendment = createScriptedService('planner', [{ id: 'a1', text: 'use --filter=api instead' }]);
  const runner = createScriptedService('runner', []);
  const empty = createEmptySlot('kilo-cloud');

  const router = createRouter({
    bridges: {
      planner: planner.bridge,
      'planner-amend': amendment.bridge,
      runner: runner.bridge,
      'kilo-cloud': empty,
    },
    store: createMemoryCursorStore(),
  });

  const transcript: string[] = [];
  const taskRoute = {
    from: { service: 'planner', conversationId: 'conv' },
    to: { service: 'runner', conversationId: 'conv' },
    intent: 'task' as const,
  };
  const amendmentRoute = {
    from: { service: 'planner-amend', conversationId: 'conv' },
    to: { service: 'runner', conversationId: 'conv' },
    intent: 'amendment' as const,
  };

  // Beats 1 and 2: the same busy bridge, two intents, two different answers.
  const first = await router.forwardOnce(taskRoute);
  transcript.push(
    `planner -> runner (task, runner mid-turn): "${first[0]?.text ?? ''}" -> ${OUTCOME_WORDS[runner.received[0]?.outcome ?? 'refused']}`,
  );
  const second = await router.forwardOnce(amendmentRoute);
  transcript.push(
    `planner -> runner (amendment, runner mid-turn): "${second[0]?.text ?? ''}" -> ${OUTCOME_WORDS[runner.received[1]?.outcome ?? 'refused']}`,
  );

  // Beat 3: the turn ends, so the next task lands instead of waiting.
  runner.finishTurn();
  planner.append({ id: 'p2', text: 'and post the summary here' });
  transcript.push('runner finished its turn');
  const third = await router.forwardOnce(taskRoute);
  transcript.push(
    `planner -> runner (task, runner idle): "${third[0]?.text ?? ''}" -> ${OUTCOME_WORDS[third[0] ? 'delivered' : 'refused']}`,
  );

  // Beat 4: a slot with no contract refuses where the mistake is, before a call.
  try {
    await router.forwardOnce({
      from: { service: 'planner', conversationId: 'conv' },
      to: { service: 'kilo-cloud', conversationId: 'conv' },
      intent: 'task',
    });
    transcript.push('kilo-cloud accepted a send, which it must not');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    transcript.push(`planner -> kilo-cloud refused before any call: ${message}`);
  }

  await router.close();
  transcript.push(
    `runner received ${runner.received.length}: ${runner.received
      .map((item) => `${item.outcome} "${item.text}"`)
      .join(', ')}`,
  );

  return { transcript, received: runner.received };
}

if (process.argv[1]?.endsWith('demo.ts')) {
  const { transcript } = await runDemo();
  for (const line of transcript) process.stdout.write(`${line}\n`);
}
