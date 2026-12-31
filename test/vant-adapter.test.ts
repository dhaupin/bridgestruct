/**
 * The Vant adapter: one lane is one conversation, a send is delivered now
 * because Vant's bus has no turn, and a native child is Vant's own attenuated
 * spawn.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVantBridge, parseLaneRef, runningFromVantState } from '../src/adapters/vant.ts';
import type { VantInProcess } from '../src/connectors/vant.ts';
import type { LaneTree } from '../src/services/vant-lane.ts';
import { defaultContext } from '../src/context.ts';
import { BridgeError, CapabilityError, UsageError } from '../src/types.ts';

const tree: LaneTree = {
  lanes: [
    { kind: 'org', id: 'org_1', name: 'Acme Corp' },
    { kind: 'dept', id: 'dept_1', name: 'Engineering', parent: 'org_1' },
    { kind: 'team', id: 'team_1', name: 'Frontend', parent: 'dept_1' },
    { kind: 'team', id: 'team_2', name: 'Backend', parent: 'dept_1' },
    { kind: 'role', id: 'role_1', name: 'Engineer', parent: 'team_1', permissions: ['lane:send'] },
    { kind: 'agent', id: 'agent_1', name: 'Ada', parent: 'team_1' },
    { kind: 'agent', id: 'agent_2', name: 'Grace', parent: 'team_2' },
  ],
};

interface Recorder {
  readonly sent: string[];
  readonly spawned: Record<string, unknown>[];
  readonly subscribed: string[];
  emit(message: { id: string; from: string; content: string; timestamp: number }): void;
}

function fakeVant(over: Partial<VantInProcess> = {}): { vant: VantInProcess; log: Recorder } {
  const sent: string[] = [];
  const spawned: Record<string, unknown>[] = [];
  const subscribed: string[] = [];
  const handlers: ((message: { id: string; from: string; content: string; timestamp: number }) => void)[] = [];
  const states = new Map<string, string>([
    ['agent_1', 'idle'],
    ['agent_2', 'working'],
  ]);

  const vant: VantInProcess = {
    kind: 'in-process',
    can: () => true,
    laneTree: async () => tree,
    listLanes: async (path) => {
      const scope = path.team ?? path.dept ?? path.org;
      const under = (id: string): boolean => {
        let current: string | undefined = id;
        while (current) {
          if (current === scope) return true;
          current = tree.lanes.find((lane) => lane.id === current)?.parent;
        }
        return false;
      };
      return tree.lanes
        .filter((lane) => lane.kind === 'agent' && under(lane.id))
        .map((lane) => ({ ...lane, state: states.get(lane.id) }));
    },
    readMemory: async (name) => ({ name, content: 'note' }),
    listBrains: async () => [],
    send: async (channel, content) => {
      sent.push(`${channel}:${content}`);
      return { channel, content };
    },
    transcript: async () => [
      { id: 'm1', from: 'agent', content: 'first', timestamp: 1_000 },
      { id: 'm2', from: 'user', content: 'second', timestamp: 2_000 },
    ],
    spawn: async (input) => {
      spawned.push({ ...input });
      states.set('agent_new', 'idle');
      return { id: 'agent_new', name: input.name, team: input.team };
    },
    status: async (id) => {
      const state = states.get(id);
      if (!state) throw new BridgeError(`Vant has no agent ${id}`, 'E_VANT_NOT_FOUND');
      return { id, name: id === 'agent_1' ? 'Ada' : 'Grace', state };
    },
    kill: async () => {},
    subscribe: async (channel, handler) => {
      subscribed.push(channel);
      handlers.push(handler);
    },
    ...over,
  };

  return {
    vant,
    log: {
      sent,
      spawned,
      subscribed,
      emit: (message) => {
        for (const handler of handlers) handler(message);
      },
    },
  };
}

const context = (env: Record<string, string> = { BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend' }) =>
  defaultContext({ env });

test('a lane path is parsed in orgchart order, names or ids', () => {
  assert.deepEqual(parseLaneRef('Acme Corp/Engineering/Frontend'), {
    org: 'Acme Corp',
    dept: 'Engineering',
    team: 'Frontend',
    role: undefined,
    agent: undefined,
  });
  assert.throws(() => parseLaneRef('   '), UsageError);
  assert.throws(() => parseLaneRef('a/b/c/d/e/f'), /at most/);
});

test('Vant states map to running, stopped, or unknown', () => {
  assert.equal(runningFromVantState('working'), true);
  assert.equal(runningFromVantState('idle'), false);
  assert.equal(runningFromVantState('paused'), false);
  assert.equal(runningFromVantState('ohm'), null);
});

test('a bridge with no lane refuses rather than guessing the org', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context({}), { vant });
  await assert.rejects(bridge.list(), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /BRIDGESTRUCT_VANT_LANE/);
    return true;
  });
});

test('list reports the agents under the lane, with their live state', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  assert.deepEqual(await bridge.list(), [{ id: 'agent_1', title: 'Ada', status: 'idle' }]);
});

test('status reads one lane, and an unknown lane refuses by name', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const state = await bridge.status('agent_2');
  assert.equal(state.running, true);
  assert.equal(state.status, 'working');
  assert.equal(state.idle, false);
  await assert.rejects(bridge.status('agent_9'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_VANT_NOT_FOUND');
    return true;
  });
});

test('read maps the channel transcript, and a cursor returns only what is after it', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const all = await bridge.read('agent_1');
  assert.deepEqual(all.messages.map((message) => message.id), ['m1', 'm2']);
  assert.equal(all.messages[0]?.timestamp, new Date(1_000).toISOString());
  assert.equal(all.messages[0]?.role, 'agent');

  const after = await bridge.read('agent_1', { cursor: 'm1' });
  assert.deepEqual(after.messages.map((message) => message.id), ['m2']);

  const afterStamp = await bridge.read('agent_1', { cursor: new Date(1_500).toISOString() });
  assert.deepEqual(afterStamp.messages.map((message) => message.id), ['m2']);
});

test('a send lands on the agent channel and is delivered, not queued', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const result = await bridge.send('agent_1', 'hello');
  assert.equal(result.ok, true);
  assert.equal(result.delivery, 'delivered');
  assert.deepEqual(log.sent, ['lane:agent_1:hello']);
});

test('whenBusy: error refuses a working lane, and nothing is sent', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const result = await bridge.send('agent_2', 'hello', { whenBusy: 'error' });
  assert.equal(result.ok, false);
  assert.equal(result.delivery, 'refused');
  assert.match(result.reason ?? '', /mid-turn/);
  assert.deepEqual(log.sent, []);
});

test('a channel prefix can be configured', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant, channel: 'inbox' });
  await bridge.send('agent_1', 'hello');
  assert.deepEqual(log.sent, ['inbox:agent_1:hello']);
});

test('start spawns a lane in the named team and sends the first message', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const started = await bridge.start({ message: 'go' });
  assert.equal(started.id, 'agent_new');
  assert.equal(log.spawned[0]?.team, 'team_1');
  assert.deepEqual(log.sent, ['lane:agent_new:go']);
});

test('start refuses a repository, because a lane is not a checkout', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  await assert.rejects(bridge.start({ message: 'go', repository: 'dhaupin/vant' }), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /no repository/);
    return true;
  });
  assert.doesNotThrow(() => bridge.start({ message: 'go', repository: '-' }));
});

test('start refuses a lane path with no team', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context({ BRIDGESTRUCT_VANT_LANE: 'Acme Corp' }), { vant });
  await assert.rejects(bridge.start({ message: 'go' }), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /inside a team/);
    return true;
  });
});

test('subscribe forwards what the bus publishes, and close stops forwarding', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const seen: string[] = [];
  const subscription = await bridge.subscribe('agent_1', (message) => seen.push(message.text));
  assert.deepEqual(log.subscribed, ['lane:agent_1']);

  log.emit({ id: 'm9', from: 'agent', content: 'arrived', timestamp: 3_000 });
  assert.deepEqual(seen, ['arrived']);

  await subscription.close();
  assert.equal(subscription.closed, true);
  log.emit({ id: 'm10', from: 'agent', content: 'ignored', timestamp: 4_000 });
  assert.deepEqual(seen, ['arrived']);
});

test('findByTitle reuses a lane by exact name and refuses two with one name', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const find = bridge.findByTitle;
  assert.ok(find);
  assert.deepEqual(await find.call(bridge, 'Ada'), { id: 'agent_1', title: 'Ada', status: 'idle' });
  assert.equal(await find.call(bridge, 'Nobody'), undefined);

  const twins = fakeVant({
    laneTree: async () => ({
      lanes: [...tree.lanes, { kind: 'agent', id: 'agent_3', name: 'Ada', parent: 'team_1' }],
    }),
    listLanes: async () => [
      { kind: 'agent', id: 'agent_1', name: 'Ada', parent: 'team_1', state: 'idle' },
      { kind: 'agent', id: 'agent_3', name: 'Ada', parent: 'team_1', state: 'idle' },
    ],
  });
  const twinBridge = createVantBridge(context(), { vant: twins.vant });
  const findTwin = twinBridge.findByTitle;
  assert.ok(findTwin);
  await assert.rejects(findTwin.call(twinBridge, 'Ada'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'ambiguous_title');
    assert.match(error.message, /agent_1, agent_3/);
    return true;
  });
});

test('a native child is spawned through a named parent, so Vant attenuates it', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  assert.equal(bridge.subagents, 'native');
  const launch = bridge.launchChild;
  assert.ok(launch);
  const child = await launch.call(bridge, { task: 'do the thing', parentId: 'agent_1', title: 'child' });
  assert.equal(child?.conversationId, 'agent_new');
  assert.equal(log.spawned[0]?.parent, 'agent_1');
  assert.equal(log.spawned[0]?.name, 'child');
  assert.deepEqual(log.sent, ['lane:agent_new:do the thing']);
});

test('a native child with no parent refuses: an unattenuated set is not a delegation', async () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const launch = bridge.launchChild;
  assert.ok(launch);
  await assert.rejects(launch.call(bridge, { task: 'x' }), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /named parent/);
    return true;
  });
});

test('worktree isolation is refused by name: this native launch does not offer one', async () => {
  const { vant, log } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  const launch = bridge.launchChild;
  assert.ok(launch);
  await assert.rejects(
    launch.call(bridge, { task: 'x', parentId: 'agent_1', isolation: 'worktree' }),
    (error: unknown) => {
      assert.ok(error instanceof CapabilityError);
      assert.match(error.message, /no worktree isolation/);
      return true;
    },
  );
  assert.deepEqual(log.spawned, []);
});

test('the bridge declares what it can do, and claims no webhook it cannot receive', () => {
  const { vant } = fakeVant();
  const bridge = createVantBridge(context(), { vant });
  assert.equal(bridge.implemented, true);
  assert.deepEqual(bridge.capabilities, { list: true, read: true, send: true, start: true, status: true });
  assert.equal(bridge.inbound, 'none');
  assert.equal(bridge.delivery, 'midstream');
});
