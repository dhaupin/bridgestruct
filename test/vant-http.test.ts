/**
 * The HTTP connector: one door (`POST /call`), Vant's tier refusals kept as they
 * come, and no invented endpoint.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVantHttp } from '../src/connectors/vant-http.ts';
import { BridgeError, RateLimitError } from '../src/types.ts';
import { json, mockFetch } from './helpers.ts';

const options = (handler: Parameters<typeof mockFetch>[0]) => {
  const mocked = mockFetch(handler);
  return { connector: createVantHttp({ baseUrl: 'http://vant.test/', apiKey: 'k', fetch: mocked.fetch }), calls: mocked.calls };
};

test('a call posts {tool, args} to /call with the key, and trims the base URL', async () => {
  const { connector, calls } = options(() => json({ agents: [] }));
  await connector.call({ tool: 'agent_list' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'http://vant.test/call');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['x-api-key'], 'k');
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), { tool: 'agent_list', args: {} });
});

test('a tool refusal keeps Vant’s own code, even on HTTP 200', async () => {
  const { connector } = options(() =>
    json({ error: 'not found', tool: 'agent_spawn' }),
  );
  await assert.rejects(connector.spawn({ name: 'child' }), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_VANT_TOOL');
    assert.match(error.message, /not found/);
    return true;
  });
});

test('the agent list is read from `agents`, and a shape it does not know is empty', async () => {
  const listed = options(() => json({ agents: [{ id: 'agent_1', name: 'Ada' }] }));
  assert.deepEqual(await listed.connector.agents(), [{ id: 'agent_1', name: 'Ada' }]);

  const odd = options(() => json({ items: [] }));
  assert.deepEqual(await odd.connector.agents(), []);
});

test('messages go through msg_list, and a send through msg_send', async () => {
  const { connector, calls } = options(() => json({ messages: [{ id: 'm1' }] }));
  assert.deepEqual(await connector.messages('lane:agent_1', 10), [{ id: 'm1' }]);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), {
    tool: 'msg_list',
    args: { channel: 'lane:agent_1', limit: 10 },
  });

  await connector.send('lane:agent_1', 'hello');
  assert.deepEqual(JSON.parse(calls[1]?.body ?? '{}'), {
    tool: 'msg_send',
    args: { channel: 'lane:agent_1', content: 'hello', from: 'bridgestruct' },
  });
});

test('a memory read returns the content, and a missing one names the tier', async () => {
  const good = options(() => json({ content: 'note' }));
  assert.equal(await good.connector.memory('notes'), 'note');

  const bad = options(() => json({}));
  await assert.rejects(bad.connector.memory('notes'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_VANT_SHAPE');
    assert.match(error.message, /exposed tier/);
    return true;
  });
});

test('health reads the one probe route, deep on request', async () => {
  const { connector, calls } = options(() => json({ ok: true }));
  await connector.health();
  await connector.health(true);
  assert.equal(calls[0]?.url, 'http://vant.test/health');
  assert.equal(calls[1]?.url, 'http://vant.test/health?deep=1');
});

test('a 429 is a RateLimitError carrying the wait Vant named', async () => {
  const { connector } = options(
    () => new Response('{"error":"slow down"}', { status: 429, headers: { 'retry-after': '3' } }),
  );
  await assert.rejects(connector.call({ tool: 'agent_list' }), (error: unknown) => {
    assert.ok(error instanceof RateLimitError);
    assert.equal(error.retryAfterMs, 3_000);
    return true;
  });
});

test('a 5xx keeps its status, so a router can park and retry it', async () => {
  const { connector } = options(() => json({ error: 'boom' }, 503));
  await assert.rejects(connector.call({ tool: 'agent_list' }), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'http');
    assert.equal(error.status, 503);
    return true;
  });
});

test('a body that is not JSON names what came back instead', async () => {
  const { connector } = options(
    () => new Response('<html>nope</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  );
  await assert.rejects(connector.call({ tool: 'agent_list' }), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'shape');
    assert.match(error.message, /not JSON/);
    return true;
  });
});

test('a dropped connection is a network error, not a shape error', async () => {
  const { connector } = options(() => {
    throw new Error('ECONNREFUSED');
  });
  await assert.rejects(connector.call({ tool: 'agent_list' }), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'network');
    assert.match(error.message, /ECONNREFUSED/);
    return true;
  });
});

test('the door roster reads GET /bridges with the Vant key', async () => {
  const { connector, calls } = options(() =>
    json({ face: 'api', lanes: [{ address: 'org_1|team_1|agent_1', agent: 'agent_1' }] }),
  );
  const lanes = await connector.lanes();
  assert.equal(calls[0]?.url, 'http://vant.test/bridges');
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.headers['x-api-key'], 'k');
  assert.deepEqual(lanes.map((lane) => lane.agent), ['agent_1']);
});

test('a door send posts text to /bridges/<lane>/send with encoded segments', async () => {
  const { connector, calls } = options(() =>
    json({ lane: 'org_1|dept_1|team_1|role_1|agent_1', delivered: true, channel: 'lane:agent_1' }),
  );
  const result = await connector.sendLane(['org_1', 'dept 1', 'team_1', 'role_1', 'agent_1'], 'hello', {
    author: 'bridgestruct',
  });
  assert.equal(
    calls[0]?.url,
    'http://vant.test/bridges/org_1/dept%201/team_1/role_1/agent_1/send',
  );
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['x-api-key'], 'k');
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), { text: 'hello', author: 'bridgestruct' });
  assert.equal(result.delivered, true);
  assert.equal(result.channel, 'lane:agent_1');
});

test('a door start posts the spawn request to /bridges/<lane>/start', async () => {
  const { connector, calls } = options(() =>
    json({ lane: 'org_1|dept_1|team_1|role_1', agent: { id: 'agent_2', name: 'vant-child' } }),
  );
  const result = await connector.startLane(['org_1', 'dept_1', 'team_1', 'role_1'], { name: 'vant-child' });
  assert.equal(calls[0]?.url, 'http://vant.test/bridges/org_1/dept_1/team_1/role_1/start');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['x-api-key'], 'k');
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), { name: 'vant-child' });
  assert.equal(result.agent?.id, 'agent_2');
});

test('a 429 ESCROW_DENIED keeps its code as a budget refusal, not a rate limit', async () => {
  const { connector } = options(() =>
    json({ error: 'request budget is exhausted', code: 'ESCROW_DENIED' }, 429),
  );
  await assert.rejects(connector.sendLane(['org_1'], 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error instanceof RateLimitError, false);
    assert.equal(error.code, 'ESCROW_DENIED');
    assert.equal(error.status, 429);
    assert.match(error.message, /budget is exhausted/);
    return true;
  });
});

test('a door refusal keeps Vant’s 403 code, and the key is redacted from its message', async () => {
  const secret = 'vant-secret-key-123';
  const mocked = mockFetch(() =>
    json(
      { error: `Sandbox: capability not allowed - canWrite is false (key ${secret} was seen)`, code: 'CAPABILITY_NOT_ALLOWED' },
      403,
    ),
  );
  const connector = createVantHttp({ baseUrl: 'http://vant.test', apiKey: secret, fetch: mocked.fetch });
  await assert.rejects(connector.sendLane(['org_1'], 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'CAPABILITY_NOT_ALLOWED');
    assert.equal(error.status, 403);
    assert.equal(error.message.includes(secret), false);
    assert.match(error.message, /redacted/i);
    return true;
  });
});
