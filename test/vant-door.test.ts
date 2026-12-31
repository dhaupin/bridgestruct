/**
 * The door: six routes, Vant's two credential shapes, a policy that denies by
 * default, and a refusal status a caller can branch on.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVantDoor } from '../src/srv/vant.ts';
import { createVantBridge } from '../src/adapters/vant.ts';
import { defaultContext } from '../src/context.ts';
import type { VantInProcess } from '../src/connectors/vant.ts';
import { BridgeError } from '../src/types.ts';

const tree = {
  lanes: [
    { kind: 'org' as const, id: 'org_1', name: 'Acme Corp' },
    { kind: 'dept' as const, id: 'dept_1', name: 'Engineering', parent: 'org_1' },
    { kind: 'team' as const, id: 'team_1', name: 'Frontend', parent: 'dept_1' },
    { kind: 'agent' as const, id: 'agent_1', name: 'Ada', parent: 'team_1' },
  ],
};

function fakeVant(): VantInProcess {
  return {
    kind: 'in-process',
    can: () => true,
    laneTree: async () => tree,
    listLanes: async () => [{ ...tree.lanes[3]!, state: 'idle' }],
    readMemory: async (name) => ({ name, content: 'note' }),
    listBrains: async () => [],
    send: async (channel, content) => ({ channel, content }),
    transcript: async () => [{ id: 'm1', from: 'agent', content: 'hi', timestamp: 1_000 }],
    spawn: async (input) => ({ id: 'agent_2', name: input.name }),
    status: async (id) => {
      if (id !== 'agent_1' && id !== 'agent_2') {
        throw new BridgeError(`Vant has no agent ${id}`, 'E_VANT_NOT_FOUND');
      }
      return { id, name: id === 'agent_1' ? 'Ada' : 'child', state: 'idle' };
    },
    kill: async () => {},
    subscribe: async () => {},
  };
}

function door(policy?: { grants: Record<string, readonly string[]>; denies?: Record<string, readonly string[]> }) {
  const bridge = createVantBridge(
    defaultContext({ env: { BRIDGESTRUCT_VANT_LANE: 'Acme Corp/Engineering/Frontend' } }),
    { vant: fakeVant() },
  );
  return createVantDoor({
    bridge,
    auth: {
      apiKey: 'vant-key',
      verifyToken: (token) =>
        token === 'session-token' ? { valid: true, payload: { roles: ['Engineer'] } } : { valid: false },
      policy: policy ?? { grants: {} },
    },
  });
}

const key = { 'x-api-key': 'vant-key' };

test('a request with no credential is refused 401, and says what to send', async () => {
  const response = await door().handle({ method: 'GET', path: '/bridges', headers: {} });
  assert.equal(response.status, 401);
  assert.equal(JSON.parse(response.body).code, 'E_AUTH');
  assert.match(JSON.parse(response.body).error, /x-api-key/);
});

test('a wrong key is refused, and a wrong session token too', async () => {
  const wrongKey = await door().handle({ method: 'GET', path: '/bridges', headers: { 'x-api-key': 'nope' } });
  assert.equal(wrongKey.status, 401);

  const wrongToken = await door().handle({
    method: 'GET',
    path: '/bridges',
    headers: { authorization: 'Bearer nope' },
  });
  assert.equal(wrongToken.status, 401);
});

test('the API key is admin, as Vant’s own single-key door treats it', async () => {
  const response = await door().handle({ method: 'GET', path: '/capabilities', headers: key });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.caller, 'key');
  assert.equal(body.policy, 'admin');
  assert.equal(body.delivery, 'midstream');
  assert.equal(body.subagents, 'native');
  assert.equal(body.traveller.version, 'tr/1');
  assert.equal(body.traveller.profiles['tr/1'].maxSteps, 512);
});

test('a session with no grant is refused 403, deny by default', async () => {
  const response = await door().handle({
    method: 'GET',
    path: '/bridges',
    headers: { authorization: 'Bearer session-token' },
  });
  assert.equal(response.status, 403);
  const body = JSON.parse(response.body);
  assert.equal(body.code, 'E_LANE_POLICY');
  assert.equal(body.permission, 'lane:list');
  assert.match(body.error, /Engineer/);
});

test('a grant for one permission does not grant another', async () => {
  const withList = door({ grants: { 'lane:list': ['Engineer'] } });
  const list = await withList.handle({
    method: 'GET',
    path: '/bridges',
    headers: { authorization: 'Bearer session-token' },
  });
  assert.equal(list.status, 200);

  const send = await withList.handle({
    method: 'POST',
    path: '/bridges/agent_1/send',
    headers: { authorization: 'Bearer session-token' },
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(send.status, 403);
  assert.equal(JSON.parse(send.body).permission, 'lane:send');
});

test('GET /bridges lists the lane, and GET /bridges/:lane reads one state', async () => {
  const body = JSON.parse((await door().handle({ method: 'GET', path: '/bridges', headers: key })).body);
  assert.deepEqual(body.lanes, [{ id: 'agent_1', title: 'Ada', status: 'idle' }]);

  const state = await door().handle({ method: 'GET', path: '/bridges/agent_1', headers: key });
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.body).running, false);

  const missing = await door().handle({ method: 'GET', path: '/bridges/agent_9', headers: key });
  assert.equal(missing.status, 404);
  assert.equal(JSON.parse(missing.body).code, 'E_VANT_NOT_FOUND');
});

test('GET /bridges/:lane/read carries the transcript and a cursor', async () => {
  const response = await door().handle({ method: 'GET', path: '/bridges/agent_1/read?limit=10', headers: key });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.deepEqual(body.messages.map((message: { id: string }) => message.id), ['m1']);
  assert.equal(body.cursor, 'm1');
});

test('POST /bridges/:lane/send needs text, and reports the delivery', async () => {
  const empty = await door().handle({
    method: 'POST',
    path: '/bridges/agent_1/send',
    headers: key,
    body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);
  assert.equal(JSON.parse(empty.body).code, 'E_USAGE');

  const sent = await door().handle({
    method: 'POST',
    path: '/bridges/agent_1/send',
    headers: key,
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(sent.status, 200);
  assert.equal(JSON.parse(sent.body).delivery, 'delivered');
});

test('POST /bridges/:lane/start answers 201 with the new lane', async () => {
  const response = await door().handle({
    method: 'POST',
    path: '/bridges/team_1/start',
    headers: key,
    body: JSON.stringify({ message: 'go' }),
  });
  assert.equal(response.status, 201);
  assert.equal(JSON.parse(response.body).id, 'agent_2');
});

test('a body that is not JSON is a 400, not a 500', async () => {
  const response = await door().handle({
    method: 'POST',
    path: '/bridges/agent_1/send',
    headers: key,
    body: '{not json',
  });
  assert.equal(response.status, 400);
  assert.equal(JSON.parse(response.body).code, 'E_USAGE');
});

test('an unknown route lists the six that exist', async () => {
  const response = await door().handle({ method: 'GET', path: '/nope', headers: key });
  assert.equal(response.status, 404);
  const body = JSON.parse(response.body);
  assert.equal(body.code, 'E_ROUTE');
  assert.match(body.error, /GET \/capabilities/);
});
