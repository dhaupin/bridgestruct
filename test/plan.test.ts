/**
 * Dry run: the plan, the commit, and the promise that the plan touches nothing.
 *
 * The tripwire bridge in this file throws on every method. A plan that calls
 * one, reads one key or writes one row fails the first test, which is the whole
 * claim: a plan is a computation over what the caller already holds.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  PLAN_REFUSALS,
  actionKey,
  createActions,
  createFileLedger,
  createMemoryLedger,
  planRefusalIsRegistered,
  utf8Bytes,
} from '../src/services/plan.ts';
import type { Action, ActionContext, Receipt, ReceiptLedger, RunResult } from '../src/services/plan.ts';
import { TRAVELLER_VERSION } from '../src/services/traveller.ts';
import type { TravellerLease, TravellerPacket } from '../src/services/traveller.ts';
import { DENY_ALL, lanePolicyFrom } from '../src/services/vant-lane.ts';
import type { LanePath, LaneTree } from '../src/services/vant-lane.ts';
import { BridgeError, CapabilityError } from '../src/types.ts';
import type { Bridge, BridgeCapabilities, SendResult } from '../src/types.ts';

const CAPS: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };

interface Calls {
  list: number;
  read: number;
  send: number;
  start: number;
  status: number;
}

/** A bridge that records every call, and can be told to fail. */
function recordingBridge(options: { caps?: Partial<BridgeCapabilities>; fail?: Error } = {}): {
  bridge: Bridge;
  calls: Calls;
  sent: string[];
} {
  const calls: Calls = { list: 0, read: 0, send: 0, start: 0, status: 0 };
  const sent: string[] = [];
  const bridge: Bridge = {
    name: 'fake',
    implemented: true,
    capabilities: { ...CAPS, ...options.caps },
    inbound: 'none',
    delivery: 'midstream',
    subagents: 'none',
    async list() {
      calls.list += 1;
      return [];
    },
    async read() {
      calls.read += 1;
      throw new Error('not used');
    },
    async send(id, message): Promise<SendResult> {
      calls.send += 1;
      if (options.fail) throw options.fail;
      sent.push(message);
      return {
        id,
        ok: true,
        delivery: 'delivered',
        message: {
          service: 'fake',
          conversationId: id,
          id: 'm1',
          role: 'user',
          text: message,
          kind: 'message',
          timestamp: '2026-01-01T00:00:00.000Z',
          raw: {},
        },
      };
    },
    async start() {
      calls.start += 1;
      return { id: 'new-1', state: { id: 'new-1', running: true, status: 'running' } };
    },
    async status(id) {
      calls.status += 1;
      return { id, running: false, status: 'finished' };
    },
    async subscribe() {
      throw new Error('not used');
    },
  };
  return { bridge, calls, sent };
}

/** Every method throws: a plan that reaches the network fails loudly. */
function tripwireBridge(): Bridge {
  const boom = () => {
    throw new Error('a plan touched the bridge');
  };
  return {
    name: 'tripwire',
    implemented: true,
    capabilities: CAPS,
    inbound: 'none',
    delivery: 'midstream',
    subagents: 'none',
    list: boom,
    read: boom,
    send: boom,
    start: boom,
    status: boom,
    subscribe: boom,
  } as unknown as Bridge;
}

/** A commit's result, with the dry-run branch ruled out for the type checker. */
const committed = (run: RunResult): Extract<RunResult, { dryRun: false }> => {
  if (run.dryRun) assert.fail('a commit returned a plan');
  return run;
};

const send = (over: Partial<Action & { kind: 'send' }> = {}, context?: ActionContext): Action => ({
  kind: 'send',
  service: 'fake',
  conversationId: 'conv-1',
  message: 'run the tests',
  ...(context ? { context } : {}),
  ...over,
});

const packet = (over: Partial<TravellerPacket> = {}): TravellerPacket => ({
  tr: TRAVELLER_VERSION,
  owner: 'team:team-fe',
  slots: { job: 'site-check' },
  ...over,
});

const tree: LaneTree = {
  lanes: [
    { id: 'org-1', kind: 'org', name: 'Acme' },
    { id: 'dept-1', kind: 'dept', name: 'Eng', parent: 'org-1' },
    { id: 'team-1', kind: 'team', name: 'Frontend', parent: 'dept-1' },
    { id: 'role-1', kind: 'role', name: 'Engineer', parent: 'team-1', permissions: ['lane:send'] },
    { id: 'role-2', kind: 'role', name: 'Contractor', parent: 'team-1', permissions: [] },
    { id: 'agent-1', kind: 'agent', name: 'agent-7', parent: 'team-1' },
  ],
};

const lane: LanePath = { org: 'org-1', dept: 'dept-1', team: 'team-1' };

test('a plan touches nothing: no bridge call, no ledger row, no file, no lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-plan-'));
  const ledgerFile = path.join(dir, 'receipts.jsonl');
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge, ledger: createFileLedger(ledgerFile) });

  const plan = actions.plan(send());
  assert.equal(plan.verdict, 'pass');
  assert.deepEqual(calls, { list: 0, read: 0, send: 0, start: 0, status: 0 });
  assert.equal(fs.existsSync(ledgerFile), false, 'a plan must not create the ledger');
  assert.deepEqual(fs.readdirSync(dir), [], 'a plan must not write anything');
  assert.equal((await actions.ledger.list()).length, 0);

  // The tripwire is the stronger claim: nothing below the planner is reached.
  const strict = createActions({ bridge: tripwireBridge() });
  const strictPlan = strict.plan(send({ context: { traveller: packet(), budget: { limit: 3, spent: 0 } } }));
  assert.equal(strictPlan.verdict, 'pass');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a plan and a commit agree on the verdict for the same input', async () => {
  const cases: { name: string; action: Action; context?: ActionContext }[] = [
    { name: 'plain send', action: send() },
    { name: 'empty message', action: send({ message: '   ' }) },
    { name: 'empty id', action: send({ conversationId: '' }) },
    { name: 'no send capability', action: send(), context: undefined },
    {
      name: 'bad repository',
      action: { kind: 'start', service: 'fake', repository: 'not-a-repo', message: 'go' },
    },
    {
      name: 'traveller past its byte ceiling',
      action: send({ message: 'x'.repeat(600_000) }, { traveller: packet() }),
    },
    {
      name: 'traveller with a broken owner',
      action: send({}, { traveller: packet({ owner: 'nobody' }) }),
    },
    {
      name: 'lease held by someone else',
      action: send({}, {
        traveller: packet(),
        holder: 'agent:other',
        lease: { owner: 'team:team-fe', holder: 'agent:7', expiresAt: Date.now() + 60_000 },
      }),
    },
    {
      name: 'lane denies the role',
      action: send({}, { tree, lane, roleId: 'role-2', lanePolicy: DENY_ALL, repository: 'a/b', busy: false }),
    },
    {
      name: 'pool with no busy state',
      action: send({}, { tree, lane, roleId: 'role-1', repository: 'a/b', busy: null }),
    },
    { name: 'zero budget', action: send({}, { budget: { limit: 0, spent: 0 } }) },
    { name: 'negative spent', action: send({}, { budget: { limit: 5, spent: -1 } }) },
    { name: 'budget already spent', action: send({}, { budget: { limit: 1, spent: 1 } }) },
    { name: 'budget has room', action: send({}, { budget: { limit: 2, spent: 1 } }) },
  ];

  for (const { name, action } of cases) {
    const { bridge, calls } = recordingBridge();
    const actions = createActions({ bridge });
    const plan = actions.plan(action);
    const run = await actions.run(action);
    assert.equal(run.plan.verdict, plan.verdict, `${name}: the commit planned something else`);
    if (plan.verdict === 'refuse') {
      assert.equal(run.committed, false, `${name}: a refused plan committed`);
      const receipt = committed(run).receipt;
      assert.equal(receipt.outcome, 'refused', `${name}: a refused plan reported another outcome`);
      assert.equal(receipt.refusal?.code, plan.refusal?.code, `${name}: a different refusal code`);
      assert.equal(calls.send, 0, `${name}: a refused plan still sent`);
      assert.equal(calls.start, 0, `${name}: a refused plan still started`);
    } else {
      assert.equal(run.committed, true, `${name}: a passing plan did not commit`);
      assert.equal(calls.send + calls.start, 1, `${name}: a passing plan did not act once`);
    }
  }
});

test('every refusal names a code from the closed registry', async () => {
  const actions = createActions({ bridge: recordingBridge().bridge, gate: undefined });
  const inputs: Action[] = [
    send({ message: '' }),
    send({ conversationId: '' }),
    { kind: 'start', service: 'fake', repository: 'x', message: 'go' },
    send({}, { traveller: packet({ tr: 'tr/9' }) }),
    send({}, { traveller: packet({ owner: 'x' }) }),
    send({}, { traveller: packet(), lease: { owner: 'team:team-fe', holder: 'a', expiresAt: Date.now() + 1 } }),
    send({}, { tree, lane, roleId: 'role-2', lanePolicy: DENY_ALL }),
    send({}, { tree, lane, roleId: 'role-1', lanePolicy: lanePolicyFrom(tree), repository: 'a/b', busy: null }),
    send({}, { budget: { limit: -1, spent: 0 } }),
  ];
  const codes = new Set<string>();
  for (const input of inputs) {
    const plan = actions.plan(input);
    if (plan.verdict !== 'refuse') continue;
    assert.ok(plan.refusal);
    codes.add(plan.refusal.code);
    assert.equal(planRefusalIsRegistered(plan.refusal.code), true, `${plan.refusal.code} is not registered`);
    assert.ok(plan.refusal.reason.length > 0);
  }
  assert.ok(codes.size >= 6, `expected several distinct refusals, saw ${[...codes].join(', ')}`);
  for (const code of codes) assert.ok(code in PLAN_REFUSALS);
});

test('the plan is not a token: a commit plans again and refuses what the world became', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const lease: TravellerLease = {
    owner: 'team:team-fe',
    holder: 'agent:local',
    expiresAt: Date.now() + 60_000,
  };
  const first = actions.plan(send({}, { traveller: packet(), lease }));
  assert.equal(first.verdict, 'pass');

  // Someone else takes the lease between the plan and the commit.
  const taken: TravellerLease = { ...lease, holder: 'agent:someone-else' };
  const run = await actions.run(send({}, { traveller: packet(), lease: taken }));
  assert.equal(run.committed, false);
  assert.equal(committed(run).receipt.refusal?.code, 'E_LEASE');
  assert.equal(calls.send, 0);
});

test('two commits of one action at once send once, and both get the same receipt', async () => {
  const { bridge, calls, sent } = recordingBridge();
  const actions = createActions({ bridge });
  const action = send();
  const [a, b] = await Promise.all([actions.run(action), actions.run(action)]);
  assert.equal(calls.send, 1, 'the same action was sent twice');
  assert.deepEqual(sent, ['run the tests']);
  assert.equal(committed(a).receipt.id, committed(b).receipt.id);
  assert.equal(committed(a).receipt.outcome, 'sent');
});

test('a completed action replays from the ledger instead of sending again', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const first = await actions.run(send());
  assert.equal(first.committed, true);
  const second = await actions.run(send());
  assert.equal(second.committed, false);
  assert.equal(second.reused, true);
  assert.equal(second.receipt.id, first.receipt.id);
  assert.deepEqual(second.result, first.result);
  assert.equal(calls.send, 1);
});

test('a failed commit leaves a failed receipt, and the retry is allowed', async () => {
  let attempts = 0;
  const { bridge } = recordingBridge();
  const flaky: Bridge = {
    ...bridge,
    async send(id, message) {
      attempts += 1;
      if (attempts === 1) throw new CapabilityError('the provider died after the lock');
      return bridge.send(id, message);
    },
  };
  const actions = createActions({ bridge: flaky });
  const first = await actions.run(send());
  assert.equal(first.committed, false);
  assert.equal(committed(first).receipt.outcome, 'failed');
  assert.equal(committed(first).receipt.error?.code, 'capability');
  assert.equal((await actions.ledger.list()).length, 1);

  const retry = await actions.run(send());
  assert.equal(retry.committed, true, 'a failure must stay retryable');
  assert.equal(retry.reused, false);
  assert.equal(attempts, 2);
});

test('an aborted commit sends nothing and leaves a cancelled receipt', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const controller = new AbortController();
  controller.abort();
  const run = await actions.run(send(), { signal: controller.signal });
  assert.equal(run.committed, false);
  assert.equal(committed(run).receipt.outcome, 'cancelled');
  assert.equal(committed(run).receipt.error?.code, 'E_ABORTED');
  assert.equal(calls.send, 0);
});

test('a dry run returns the plan and no receipt, and does not lock', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const run = await actions.run(send(), { dryRun: true });
  assert.equal(run.dryRun, true);
  assert.equal(run.committed, false);
  assert.equal('receipt' in run, false);
  assert.equal(calls.send, 0);
  assert.equal((await actions.ledger.list()).length, 0);
});

test('the receipt carries the traveller, the grant and the layers that admitted it', async () => {
  const { bridge } = recordingBridge();
  const actions = createActions({
    bridge,
    gate: {
      keyFor: () => 'never-called',
      hasKey: () => true,
      planFor: () => ({ ok: true, source: 'env' }),
    },
  });
  const run = await actions.run(
    send({}, {
      traveller: packet(),
      tree,
      lane,
      roleId: 'role-1',
      lanePolicy: lanePolicyFrom(tree),
      repository: 'dhaupin/bridgestruct',
      busy: false,
      budget: { limit: 2, spent: 0 },
    }),
  );
  assert.equal(run.committed, true);
  const receipt = committed(run).receipt;
  assert.equal(receipt.traveller, 'tr/1 team:team-fe');
  assert.equal(receipt.grant.source, 'env');
  assert.equal(receipt.delivery, 'delivered');
  assert.equal(receipt.outcome, 'sent');
  assert.ok(receipt.durationMs >= 0);
  assert.equal(receipt.at.includes('T'), true);
});

test('a file ledger keeps a receipt across a new process, and skips a torn line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-ledger-'));
  const file = path.join(dir, 'receipts.jsonl');
  const { bridge } = recordingBridge();
  const first = await createActions({ bridge, ledger: createFileLedger(file) }).run(send());
  assert.equal(first.committed, true);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0] ?? '{}').idempotencyKey, committed(first).receipt.idempotencyKey);

  // A crash mid-append leaves half a line; the reader skips it, the rest survives.
  fs.appendFileSync(file, '{"idempotencyKey": "torn');
  const reopened = createFileLedger(file);
  assert.equal((reopened.list() as readonly unknown[]).length, 1);
  const found = await reopened.find(committed(first).receipt.idempotencyKey);
  assert.equal(found?.outcome, 'sent');
});

test('a read action plans, changes nothing, and cannot be committed', async () => {
  const { bridge } = recordingBridge();
  const actions = createActions({ bridge });
  const plan = actions.plan({ kind: 'read', service: 'fake', verb: 'list' });
  assert.equal(plan.verdict, 'pass');
  assert.equal(plan.estimate.changes, false);
  assert.equal(plan.estimate.steps, 0);
  await assert.rejects(() => actions.run({ kind: 'read', service: 'fake', verb: 'list' }), /changes nothing/);
});

test('the idempotency key is stable across calls and differs across messages', () => {
  const one = actionKey(send());
  assert.equal(actionKey(send()), one);
  assert.notEqual(actionKey(send({ message: 'other' })), one);
  assert.notEqual(actionKey(send({ whenBusy: 'inject' })), one);
  assert.notEqual(actionKey({ kind: 'start', service: 'fake', message: 'run the tests' }), one);
  assert.equal(actionKey({ kind: 'read', service: 'fake', verb: 'list' }), actionKey({ kind: 'read', service: 'fake', verb: 'list' }));
});

test('utf8Bytes counts what the wire carries, not what a string length says', () => {
  assert.equal(utf8Bytes('abc'), 3);
  assert.equal(utf8Bytes('é'), 2);
  assert.equal(utf8Bytes('日本'), 6);
  assert.equal(utf8Bytes('😀'), 4);
});

test('a budget reports what the action would cost against the ceiling', () => {
  const actions = createActions({ bridge: recordingBridge().bridge });
  const plan = actions.plan(send({}, { budget: { limit: 4, spent: 2, unit: 'steps' } }));
  assert.deepEqual(plan.cost, {
    unit: 'steps',
    estimated: 1,
    limit: 4,
    spent: 2,
    remaining: 2,
    verdict: 'within',
  });
  const over = actions.plan(send({}, { budget: { limit: 2, spent: 2 } }));
  assert.equal(over.verdict, 'refuse');
  assert.equal(over.refusal?.code, 'E_BUDGET');
  assert.equal(over.cost?.verdict, 'exceeded');
});

test('a gate that only knows hasKey still plans, and says the source is the gate', () => {
  const actions = createActions({
    bridge: recordingBridge().bridge,
    gate: { keyFor: () => 'k', hasKey: () => true },
  });
  const plan = actions.plan(send());
  assert.equal(plan.grant.verdict, 'pass');
  assert.equal(plan.grant.source, 'gate');

  const refused = createActions({
    bridge: recordingBridge().bridge,
    gate: { keyFor: () => 'k', hasKey: () => false },
  }).plan(send());
  assert.equal(refused.verdict, 'refuse');
  assert.equal(refused.refusal?.code, 'E_KEY');
});

test('a ledger that only counts completed commits does not replay a refusal', async () => {
  const rows: string[] = [];
  const ledger: ReceiptLedger = {
    append: (receipt) => {
      rows.push(receipt.outcome);
    },
    find: () => undefined,
    list: () => [],
  };
  const { bridge } = recordingBridge();
  const actions = createActions({ bridge, ledger });
  const run = await actions.run(send({ message: '' }));
  assert.equal(committed(run).receipt.outcome, 'refused');
  assert.deepEqual(rows, ['refused']);
  assert.ok(actions.ledger === ledger);
});

test('a bridge that is a declared slot refuses before any capability is asked', () => {
  const slot: Bridge = {
    ...recordingBridge().bridge,
    name: 'slot',
    implemented: false,
    capabilities: { list: false, read: false, send: false, start: false, status: false },
  };
  const plan = createActions({ bridge: slot }).plan(send());
  assert.equal(plan.refusal?.code, 'E_SERVICE_UNIMPLEMENTED');
  assert.equal(plan.checkpoints.at(-1)?.id, 'service');
});

test('an unknown traveller version refuses with the traveller’s own words', () => {
  const plan = createActions({ bridge: recordingBridge().bridge }).plan(
    send({}, { traveller: packet({ tr: 'tr/9' }) }),
  );
  assert.equal(plan.refusal?.code, 'E_TRAVELLER');
  assert.equal(plan.refusal?.cause, 'E_TRAVELER_PROFILE');
  assert.match(plan.refusal?.reason ?? '', /tr\/9/);
});

test('a refusal is a BridgeError-free result: the plan reports, it does not throw', () => {
  const actions = createActions({ bridge: recordingBridge().bridge });
  assert.doesNotThrow(() => actions.plan(send({}, { traveller: packet({ owner: 'x' }) })));
  const plan = actions.plan(send({}, { traveller: packet({ owner: 'x' }) }));
  assert.equal(plan.verdict, 'refuse');
  assert.equal(plan.checkpoints.filter((checkpoint) => checkpoint.verdict === 'skip').length > 0, true);
});

test('the memory ledger keeps the newest row per key and lists them all', () => {
  const ledger = createMemoryLedger();
  const base = {
    idempotencyKey: 'k1',
    action: 'send' as const,
    service: 'fake',
    target: { conversationId: 'c' },
    verdict: 'pass' as const,
    refusal: null,
    traveller: null,
    grant: { capability: 'send' as const, verdict: 'pass' as const },
    at: '2026-01-01T00:00:00.000Z',
    durationMs: 1,
  };
  ledger.append({ ...base, id: 'a', outcome: 'failed' });
  assert.equal(ledger.find('k1'), undefined, 'a failure is not a completed commit');
  ledger.append({ ...base, id: 'b', outcome: 'sent' });
  assert.equal((ledger.find('k1') as Receipt | undefined)?.id, 'b');
  assert.equal((ledger.list() as readonly Receipt[]).length, 2);
});

test('a commit through a bridge that throws a plain error is a crash, not a receipt', async () => {
  const { bridge } = recordingBridge();
  const broken: Bridge = {
    ...bridge,
    send: () => Promise.reject(new Error('not a BridgeError')),
  };
  const actions = createActions({ bridge: broken });
  await assert.rejects(() => actions.run(send()), /not a BridgeError/);
  assert.equal((await actions.ledger.list()).length, 0);
});

test('a send the service refuses at delivery keeps its own words and its code', async () => {
  const { bridge } = recordingBridge();
  const refusing: Bridge = {
    ...bridge,
    async send(id) {
      return {
        id,
        ok: false,
        delivery: 'refused',
        message: {
          service: 'fake',
          conversationId: id,
          id: 'm1',
          role: 'user',
          text: '',
          kind: 'message',
          timestamp: '',
          raw: {},
        },
        reason: 'fake is mid-turn and whenBusy is error',
      };
    },
  };
  const run = await createActions({ bridge: refusing }).run(send({ whenBusy: 'error' }));
  assert.equal(run.committed, false);
  assert.equal(committed(run).receipt.outcome, 'refused');
  assert.equal(committed(run).receipt.error?.code, 'E_DELIVERY_REFUSED');
  assert.match(committed(run).receipt.error?.message ?? '', /mid-turn/);
});

test('a plan never holds a lock: two plans of one action both return', () => {
  const actions = createActions({ bridge: recordingBridge().bridge });
  const first = actions.plan(send());
  const second = actions.plan(send());
  assert.equal(first.idempotencyKey, second.idempotencyKey);
  assert.equal(first.verdict, 'pass');
  assert.equal(second.verdict, 'pass');
});

test('a refused commit records the refusal, and a second commit refuses again', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const action = send({}, { budget: { limit: 1, spent: 1 } });
  const first = await actions.run(action);
  const second = await actions.run(action);
  assert.equal(committed(first).receipt.outcome, 'refused');
  assert.equal(committed(second).receipt.outcome, 'refused');
  assert.equal(second.reused, false);
  assert.equal(calls.send, 0);
  assert.equal((await actions.ledger.list()).length, 2);
});

test('a start commits once and replays with its conversation id', async () => {
  const { bridge, calls } = recordingBridge();
  const actions = createActions({ bridge });
  const action: Action = { kind: 'start', service: 'fake', repository: 'a/b', message: 'go' };
  const first = await actions.run(action);
  assert.equal(first.committed, true);
  assert.equal((first.result as { id: string }).id, 'new-1');
  assert.equal(first.receipt.conversationId, 'new-1');
  const second = await actions.run(action);
  assert.equal(second.reused, true);
  assert.equal((second.result as { id: string }).id, 'new-1');
  assert.equal(calls.start, 1);
});

test('a capability the adapter does not declare refuses before a key is asked', () => {
  let asked = 0;
  const actions = createActions({
    bridge: recordingBridge({ caps: { send: false } }).bridge,
    gate: {
      keyFor: () => 'k',
      hasKey: () => true,
      planFor: () => {
        asked += 1;
        return { ok: true };
      },
    },
  });
  const plan = actions.plan(send());
  assert.equal(plan.refusal?.code, 'E_CAPABILITY');
  assert.equal(asked, 0, 'the gate was asked for a call the adapter never declared');
});

test('a traveller that fits is described, and one that does not names its ceiling', () => {
  const actions = createActions({ bridge: recordingBridge().bridge });
  const fits = actions.plan(send({}, { traveller: packet() }));
  assert.equal(fits.traveller?.label, 'tr/1 team:team-fe');
  assert.equal(fits.traveller?.maxSteps, 512);

  const wide = actions.plan(
    send({ message: 'x'.repeat(600_000) }, { traveller: packet() }),
  );
  assert.equal(wide.refusal?.code, 'E_TRAVELLER');
  assert.match(wide.refusal?.reason ?? '', /524288/);
});

test('a bridge error from a provider is a failed receipt, and its words survive', async () => {
  const { bridge } = recordingBridge({ fail: new BridgeError('the sandbox is gone', 'not_found', 404) });
  const run = await createActions({ bridge }).run(send());
  assert.equal(committed(run).receipt.outcome, 'failed');
  assert.equal(committed(run).receipt.error?.code, 'not_found');
  assert.match(committed(run).receipt.error?.message ?? '', /sandbox is gone/);
});
