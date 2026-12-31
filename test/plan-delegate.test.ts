/**
 * A delegation is planned like a send: the path it would take, the child it
 * would make or reuse, the lane permission it needs, and the budget it spends -
 * all before a sandbox exists.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionKey, createActions } from '../src/services/plan.ts';
import type { Action, ActionContext, DelegateAction, RunResult } from '../src/services/plan.ts';
import { lanePolicyFrom } from '../src/services/vant-lane.ts';
import type { LanePath, LaneTree } from '../src/services/vant-lane.ts';
import { BridgeError } from '../src/types.ts';
import type { Bridge, BridgeCapabilities, DelegateHandle, DelegateInput } from '../src/types.ts';
import type { Delegator } from '../src/services/delegate.ts';

const CAPS: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };

function fakeBridge(options: { caps?: Partial<BridgeCapabilities>; subagents?: Bridge['subagents'] } = {}): Bridge {
  const boom = () => {
    throw new Error('a plan touched the bridge');
  };
  return {
    name: 'fake',
    implemented: true,
    capabilities: { ...CAPS, ...options.caps },
    inbound: 'none',
    delivery: 'midstream',
    subagents: options.subagents ?? 'pool',
    list: boom,
    read: boom,
    send: boom,
    start: boom,
    status: boom,
    subscribe: boom,
  } as unknown as Bridge;
}

/** A delegator that records what it was asked, and hands back a child. */
function fakeDelegator(options: { fail?: Error; path?: 'native' | 'pool' } = {}): {
  delegator: Delegator;
  inputs: DelegateInput[];
} {
  const inputs: DelegateInput[] = [];
  return {
    inputs,
    delegator: {
      async delegate(input): Promise<DelegateHandle> {
        inputs.push(input);
        if (options.fail) throw options.fail;
        const path = options.path ?? 'pool';
        return {
          path,
          service: 'fake',
          conversationId: 'child-1',
          status: async () => ({ path, service: 'fake', conversationId: 'child-1', state: 'running' }),
          result: async () => ({ path, service: 'fake', conversationId: 'child-1', state: 'done' }),
          cancel: async () => undefined,
        };
      },
    },
  };
}

const delegation = (over: Partial<DelegateAction> = {}, context?: ActionContext): Action => ({
  kind: 'delegate',
  service: 'fake',
  task: 'Run the site check and report the diff.',
  ...(context ? { context } : {}),
  ...over,
});

const tree: LaneTree = {
  lanes: [
    { id: 'org-1', kind: 'org', name: 'Acme' },
    { id: 'team-1', kind: 'team', name: 'Frontend', parent: 'org-1' },
    { id: 'role-send', kind: 'role', name: 'Sender', parent: 'team-1', permissions: ['lane:send'] },
    { id: 'role-spawn', kind: 'role', name: 'Spawner', parent: 'team-1', permissions: ['lane:spawn'] },
  ],
};

const lane: LanePath = { org: 'org-1', team: 'team-1' };

const committed = (run: RunResult): Extract<RunResult, { dryRun: false }> => {
  if (run.dryRun) assert.fail('a commit returned a plan');
  return run;
};

test('a delegation plan touches neither the bridge nor the delegator', () => {
  const { delegator, inputs } = fakeDelegator();
  const actions = createActions({ bridge: fakeBridge(), delegator });
  const plan = actions.plan(delegation({ title: 'site-check', repository: 'dhaupin/bridgestruct' }));
  assert.equal(plan.verdict, 'pass');
  assert.equal(inputs.length, 0, 'a plan delegated something');
  assert.equal(plan.action, 'delegate');
  assert.equal(plan.estimate.opensConversation, true);
  assert.equal(plan.estimate.steps, 1);
  assert.deepEqual(plan.target, { child: { title: 'site-check', repository: 'dhaupin/bridgestruct' } });
  assert.deepEqual(plan.would.child, {
    title: 'site-check',
    repository: 'dhaupin/bridgestruct',
    isolation: null,
    policy: 'auto',
    path: 'pool',
    mayFallBack: false,
    reuse: 'unknown until the pool reads its titles',
  });
});

test('the path comes from what the adapter declares, never from a guess', () => {
  const native = createActions({
    bridge: fakeBridge({ subagents: 'native' }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation());
  assert.equal(native.would.child?.path, 'native');
  assert.equal(native.would.child?.mayFallBack, true, 'auto on a native service can fall back to the pool');

  const nativeOnly = createActions({
    bridge: fakeBridge({ subagents: 'native', caps: { send: false, start: false } }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation());
  assert.equal(nativeOnly.would.child?.path, 'native');
  assert.equal(nativeOnly.would.child?.mayFallBack, false);

  const noChild = createActions({
    bridge: fakeBridge({ subagents: 'none', caps: { send: false, start: false } }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation());
  assert.equal(noChild.verdict, 'refuse');
  assert.equal(noChild.refusal?.code, 'E_SUBAGENTS');
  assert.equal(noChild.would.child, null);
});

test('policy native on a service with no native child refuses in the registry’s words', () => {
  const plan = createActions({
    bridge: fakeBridge({ subagents: 'none' }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation({ policy: 'native' }));
  assert.equal(plan.refusal?.code, 'E_SUBAGENTS');
  assert.match(plan.refusal?.reason ?? '', /subagents "none"/);
});

test('policy pool on an adapter that cannot start refuses before a key is asked', () => {
  const plan = createActions({
    bridge: fakeBridge({ caps: { start: false } }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation({ policy: 'pool' }));
  assert.equal(plan.refusal?.code, 'E_CAPABILITY');
  assert.equal(plan.refusal?.checkpoint, 'capability');
  assert.match(plan.refusal?.reason ?? '', /"start" and "send"/);
});

test('a delegation needs a task, and a repository in owner/name form', () => {
  const actions = createActions({ bridge: fakeBridge(), delegator: fakeDelegator().delegator });
  assert.equal(actions.plan(delegation({ task: '   ' })).refusal?.code, 'E_PLAN_INPUT');
  assert.equal(actions.plan(delegation({ repository: 'nope' })).refusal?.code, 'E_PLAN_INPUT');
});

test('a delegation asks for lane:spawn, not lane:send', () => {
  const actions = createActions({ bridge: fakeBridge(), delegator: fakeDelegator().delegator });
  const sender = actions.plan(
    delegation({}, { tree, lane, roleId: 'role-send', lanePolicy: lanePolicyFrom(tree) }),
  );
  assert.equal(sender.refusal?.code, 'E_LANE');
  assert.match(sender.refusal?.reason ?? '', /lane:spawn is not granted/);

  const spawner = actions.plan(
    delegation(
      {},
      {
        tree,
        lane,
        roleId: 'role-spawn',
        lanePolicy: lanePolicyFrom(tree),
        repository: 'dhaupin/bridgestruct',
        busy: false,
      },
    ),
  );
  assert.equal(spawner.verdict, 'pass');
});

test('a native child is not checked against the pool, and a pooled one is', () => {
  const native = createActions({
    bridge: fakeBridge({ subagents: 'native', caps: { send: false, start: false } }),
    delegator: fakeDelegator().delegator,
  }).plan(delegation({}, { tree, lane, roleId: 'role-spawn', lanePolicy: lanePolicyFrom(tree), busy: null }));
  assert.equal(native.verdict, 'pass', 'a native child does not need an idle pool');

  const pooled = createActions({
    bridge: fakeBridge(),
    delegator: fakeDelegator().delegator,
  }).plan(delegation({}, { tree, lane, roleId: 'role-spawn', lanePolicy: lanePolicyFrom(tree), busy: null }));
  assert.equal(pooled.refusal?.code, 'E_POOL');
});

test('a delegation commits once, records a delegated receipt, and is not replayed', async () => {
  const { delegator, inputs } = fakeDelegator();
  const actions = createActions({ bridge: fakeBridge(), delegator, ledger: undefined });
  const action = delegation({ title: 'site-check' });
  const first = await actions.run(action);
  assert.equal(committed(first).committed, true);
  assert.equal(committed(first).receipt.outcome, 'delegated');
  assert.equal(committed(first).receipt.conversationId, 'child-1');
  assert.equal(committed(first).receipt.replayable, false);
  assert.deepEqual(committed(first).receipt.result, {
    path: 'pool',
    service: 'fake',
    conversationId: 'child-1',
    title: 'site-check',
  });
  assert.equal((committed(first).result as DelegateHandle).conversationId, 'child-1');

  // A second run is a second delegation: the pool decides by title whether it
  // reuses the child, so the ledger must not answer for it.
  const second = await actions.run(action);
  assert.equal(committed(second).reused, false);
  assert.equal(inputs.length, 2);
  assert.equal((await actions.ledger.list()).length, 2);
});

test('a delegation the provider refuses is a failed receipt, and stays retryable', async () => {
  const failing = fakeDelegator({ fail: new BridgeError('no child for this key', 'capability') });
  const actions = createActions({ bridge: fakeBridge(), delegator: failing.delegator });
  const run = await actions.run(delegation());
  assert.equal(committed(run).committed, false);
  assert.equal(committed(run).receipt.outcome, 'failed');
  assert.equal(committed(run).receipt.error?.code, 'capability');
  assert.equal((await actions.ledger.list()).length, 1);
});

test('a delegation passes the task, title, policy and isolation through unchanged', async () => {
  const { delegator, inputs } = fakeDelegator();
  const actions = createActions({ bridge: fakeBridge({ subagents: 'native' }), delegator });
  await actions.run(
    delegation({
      title: 'site-check',
      repository: 'dhaupin/bridgestruct',
      isolation: 'worktree',
      policy: 'native',
      parentId: 'parent-1',
    }),
  );
  assert.deepEqual(inputs[0], {
    task: 'Run the site check and report the diff.',
    title: 'site-check',
    repository: 'dhaupin/bridgestruct',
    isolation: 'worktree',
    policy: 'native',
    parentId: 'parent-1',
  });
});

test('a delegation spends one step against a budget, and refuses past it', async () => {
  const actions = createActions({ bridge: fakeBridge(), delegator: fakeDelegator().delegator });
  const room = actions.plan(delegation({}, { budget: { limit: 2, spent: 1 } }));
  assert.equal(room.verdict, 'pass');
  assert.equal(room.cost?.remaining, 1);

  const past = await actions.run(delegation({}, { budget: { limit: 1, spent: 1 } }));
  assert.equal(committed(past).receipt.outcome, 'refused');
  assert.equal(committed(past).receipt.refusal?.code, 'E_BUDGET');
});

test('the idempotency key tells one delegation from another', () => {
  const base = actionKey(delegation({ title: 'a' }));
  assert.equal(actionKey(delegation({ title: 'a' })), base);
  assert.notEqual(actionKey(delegation({ title: 'b' })), base);
  assert.notEqual(actionKey(delegation({ title: 'a', policy: 'native' })), base);
  assert.notEqual(actionKey(delegation({ title: 'a', task: 'something else' })), base);
  // A budget is context, not identity: the same action with a tighter budget is
  // the same action, and a completed one still replays.
  assert.equal(actionKey(delegation({ title: 'a' }, { budget: { limit: 1, spent: 0 } })), base);
});
