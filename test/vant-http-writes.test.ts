/**
 * Vant writes over the `/bridges` door: `send` and `start` post to Vant when
 * `BRIDGESTRUCT_VANT_BASE` is set, the key comes from the capability gate, and
 * reads and the no-base path stay in-process.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVantBridge } from '../src/adapters/vant.ts';
import { VantSandboxError } from '../src/connectors/vant.ts';
import type { VantInProcess } from '../src/connectors/vant.ts';
import { defaultContext } from '../src/context.ts';
import type { LaneTree } from '../src/services/vant-lane.ts';
import { BridgeError, MissingKeyError, UsageError } from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';

const KEY = 'vant-secret-key-123';

const tree: LaneTree = {
  lanes: [
    { kind: 'org', id: 'org_1', name: 'Acme Corp' },
    { kind: 'dept', id: 'dept_1', name: 'Engineering', parent: 'org_1' },
    { kind: 'team', id: 'team_1', name: 'Frontend', parent: 'dept_1' },
    { kind: 'role', id: 'role_1', name: 'Engineer', parent: 'team_1', permissions: ['lane:send'] },
    { kind: 'agent', id: 'agent_1', name: 'Ada', parent: 'team_1' },
    { kind: 'agent', id: 'agent_2', name: 'Grace', parent: 'team_1' },
  ],
};

function fakeVant(over: Partial<VantInProcess> = {}): { vant: VantInProcess; calls: string[] } {
  const calls: string[] = [];
  const states = new Map<string, string>([
    ['agent_1', 'idle'],
    ['agent_2', 'working'],
    ['agent_new', 'idle'],
  ]);
  const vant: VantInProcess = {
    kind: 'in-process',
    can: () => true,
    laneTree: async () => tree,
    listLanes: async () => [{ ...tree.lanes[4]!, state: 'idle' }],
    readMemory: async (name) => ({ name, content: 'note' }),
    listBrains: async () => [],
    send: async (channel, content) => {
      calls.push(`send:${channel}:${content}`);
      return { channel, content };
    },
    transcript: async () => [],
    spawn: async (input) => {
      calls.push(`spawn:${input.name}`);
      return { id: 'agent_new', name: input.name, team: input.team };
    },
    status: async (id) => {
      const state = states.get(id);
      if (!state) throw new BridgeError(`Vant has no agent ${id}`, 'E_VANT_NOT_FOUND');
      return { id, name: id === 'agent_1' ? 'Ada' : 'child', state };
    },
    kill: async () => {},
    subscribe: async () => {},
    ...over,
  };
  return { vant, calls };
}

interface DoorState {
  readonly roster: { address: string; agent: string }[];
}

function doorServer(overrides: { send?: () => Response; start?: () => Response } = {}) {
  const state: DoorState = {
    roster: [{ address: 'org_1|dept_1|team_1|role_1|agent_1', agent: 'agent_1' }],
  };
  const mocked = mockFetch((call) => {
    if (call.method === 'GET' && call.url.endsWith('/bridges')) {
      return json({ face: 'api', lanes: state.roster });
    }
    if (call.method === 'POST' && call.url.endsWith('/start')) {
      if (overrides.start) return overrides.start();
      state.roster.push({ address: 'org_1|dept_1|team_1|role_1|agent_new', agent: 'agent_new' });
      return json({ face: 'api', lane: 'org_1|dept_1|team_1|role_1', agent: { id: 'agent_new', name: 'vant-child' } }, 201);
    }
    if (call.method === 'POST' && call.url.endsWith('/send')) {
      if (overrides.send) return overrides.send();
      return json({ face: 'api', channel: 'lane:agent_1', delivered: true, message: { id: 'm1', timestamp: 1_000 } });
    }
    return json({ error: `unexpected ${call.method} ${call.url}`, code: 'E_ROUTE' }, 404);
  });
  return { ...mocked, state };
}

function bridgeWith(
  server: ReturnType<typeof doorServer>,
  env: Record<string, string>,
  vant: VantInProcess,
) {
  const ctx = defaultContext({
    env,
    fetch: server.fetch,
    homedir: '/nonexistent-bridgestruct-home',
    warn: () => {},
  });
  return createVantBridge(ctx, { vant });
}

const laneEnv = {
  BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend',
  BRIDGESTRUCT_VANT_BASE: 'http://vant.test',
  BRIDGESTRUCT_VANT_KEY: KEY,
};

test('send goes through POST /bridges/<lane>/send with the key, not in-process', async () => {
  const server = doorServer();
  const { vant, calls } = fakeVant({
    send: async () => {
      throw new VantSandboxError('canWrite');
    },
  });
  const bridge = bridgeWith(server, laneEnv, vant);
  const result = await bridge.send('agent_1', 'hello');
  assert.equal(result.ok, true);
  assert.equal(result.delivery, 'delivered');
  assert.deepEqual(calls, []);

  const post = server.calls.find((call) => call.method === 'POST');
  assert.equal(post?.url, 'http://vant.test/bridges/org_1/dept_1/team_1/role_1/agent_1/send');
  assert.equal(post?.headers['x-api-key'], KEY);
  assert.deepEqual(JSON.parse(post?.body ?? '{}'), { text: 'hello', author: 'bridgestruct' });
});

test('start goes through POST /bridges/<lane>/start, then sends the first message to the new agent', async () => {
  const server = doorServer();
  const { vant, calls } = fakeVant({
    spawn: async () => {
      throw new VantSandboxError('canSpawn');
    },
  });
  const bridge = bridgeWith(
    server,
    { ...laneEnv, BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend/Engineer' },
    vant,
  );
  const started = await bridge.start({ message: 'go' });
  assert.equal(started.id, 'agent_new');
  assert.equal(started.state?.status, 'idle');
  assert.deepEqual(calls, []);

  const posts = server.calls.filter((call) => call.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0]?.url, 'http://vant.test/bridges/org_1/dept_1/team_1/role_1/start');
  assert.equal(posts[0]?.headers['x-api-key'], KEY);
  assert.match(JSON.parse(posts[0]?.body ?? '{}').name, /^vant-/);
  assert.equal(posts[1]?.url, 'http://vant.test/bridges/org_1/dept_1/team_1/role_1/agent_new/send');
  assert.deepEqual(JSON.parse(posts[1]?.body ?? '{}'), { text: 'go', author: 'bridgestruct' });
});

test('without BRIDGESTRUCT_VANT_BASE a write keeps the in-process sandbox refusal', async () => {
  const server = doorServer();
  const { vant } = fakeVant({
    send: async () => {
      throw new VantSandboxError('canWrite');
    },
  });
  const bridge = bridgeWith(
    server,
    { BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend' },
    vant,
  );
  await assert.rejects(bridge.send('agent_1', 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_SANDBOX');
    assert.match(error.message, /withholds canWrite/);
    return true;
  });
  assert.equal(server.calls.length, 0);
});

test('a bridge with no lane still refuses before any door call', async () => {
  const server = doorServer();
  const { vant } = fakeVant();
  const bridge = bridgeWith(server, { BRIDGESTRUCT_VANT_BASE: 'http://vant.test', BRIDGESTRUCT_VANT_KEY: KEY }, vant);
  await assert.rejects(bridge.send('agent_1', 'hello'), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /BRIDGESTRUCT_VANT_LANE/);
    return true;
  });
  assert.equal(server.calls.length, 0);
});

test('the capability gate supplies the door key, and a missing key names the env var', async () => {
  const server = doorServer();
  const { vant } = fakeVant();
  const bridge = bridgeWith(
    server,
    { BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend', BRIDGESTRUCT_VANT_BASE: 'http://vant.test' },
    vant,
  );
  await assert.rejects(bridge.send('agent_1', 'hello'), (error: unknown) => {
    assert.ok(error instanceof MissingKeyError);
    assert.match(error.message, /BRIDGESTRUCT_VANT_KEY/);
    return true;
  });
  assert.equal(server.calls.length, 0);
});

test('whenBusy: error still refuses a working lane before the door send', async () => {
  const server = doorServer();
  const { vant } = fakeVant();
  const bridge = bridgeWith(server, laneEnv, vant);
  const result = await bridge.send('agent_2', 'hello', { whenBusy: 'error' });
  assert.equal(result.ok, false);
  assert.equal(result.delivery, 'refused');
  assert.equal(server.calls.filter((call) => call.method === 'POST').length, 0);
});

test('a 429 ESCROW_DENIED from the door keeps its code and redacts the key', async () => {
  const server = doorServer({
    send: () => json({ error: `request budget is exhausted (key ${KEY} was echoed)`, code: 'ESCROW_DENIED' }, 429),
  });
  const { vant } = fakeVant();
  const bridge = bridgeWith(server, laneEnv, vant);
  await assert.rejects(bridge.send('agent_1', 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'ESCROW_DENIED');
    assert.equal(error.status, 429);
    assert.equal(error.message.includes(KEY), false);
    assert.match(error.message, /redacted/i);
    return true;
  });
});

test('a door 403 capability refusal keeps Vant’s code', async () => {
  const server = doorServer({
    send: () => json({ error: 'Sandbox: capability not allowed - canWrite is false', code: 'CAPABILITY_NOT_ALLOWED' }, 403),
  });
  const { vant } = fakeVant();
  const bridge = bridgeWith(server, laneEnv, vant);
  await assert.rejects(bridge.send('agent_1', 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'CAPABILITY_NOT_ALLOWED');
    assert.equal(error.status, 403);
    return true;
  });
});
