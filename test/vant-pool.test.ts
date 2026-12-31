/**
 * The pool from inside Vant: one roster with two sources, four layers that all
 * have to be present, and a receipt that says who admitted the work.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  POOL_LAYERS,
  poolAdmits,
  poolReceipt,
  poolRoster,
  requirePoolAdmission,
} from '../src/services/vant-pool.ts';
import type { PoolRequest } from '../src/services/vant-pool.ts';
import { lanePolicyFrom } from '../src/services/vant-lane.ts';
import type { LaneTree } from '../src/services/vant-lane.ts';
import { BridgeError } from '../src/types.ts';

const tree: LaneTree = {
  lanes: [
    { kind: 'org', id: 'org_1', name: 'Acme Corp' },
    { kind: 'dept', id: 'dept_1', name: 'Engineering', parent: 'org_1' },
    { kind: 'team', id: 'team_1', name: 'Frontend', parent: 'dept_1' },
    { kind: 'role', id: 'role_1', name: 'Engineer', parent: 'team_1', chain: [], permissions: ['lane:start'] },
    { kind: 'role', id: 'role_2', name: 'Senior', parent: 'team_1', chain: ['Engineer'], permissions: [] },
    { kind: 'agent', id: 'agent_1', name: 'Ada', parent: 'team_1' },
  ],
};

const policy = lanePolicyFrom(tree);

const request = (over: Partial<PoolRequest> = {}): PoolRequest => ({
  tree,
  lane: { org: 'org_1', dept: 'dept_1', team: 'team_1' },
  roleId: 'role_1',
  policy,
  permission: 'lane:start',
  repository: 'dhaupin/bridgestruct',
  busy: false,
  ...over,
});

test('the four layers are named', () => {
  assert.deepEqual([...POOL_LAYERS], ['lane', 'role', 'repo', 'busy']);
});

test('all four layers present admits, and reports the lane and roles', () => {
  const decision = poolAdmits(request());
  assert.equal(decision.ok, true);
  assert.equal(decision.ok && decision.lane, 'team_1');
  assert.deepEqual(decision.ok && decision.roles, ['Engineer']);
});

test('a missing layer blocks, and the refusal names it', () => {
  const noRepo = poolAdmits(request({ repository: undefined }));
  assert.equal(noRepo.ok, false);
  assert.deepEqual(noRepo.ok === false && noRepo.missing, ['repo']);

  const noTeam = poolAdmits(request({ lane: { org: 'org_1' } }));
  assert.deepEqual(noTeam.ok === false && noTeam.missing, ['lane']);

  const noRole = poolAdmits(request({ roleId: undefined }));
  assert.deepEqual(noRole.ok === false && noRole.missing, ['role']);
});

test('an unknown busy state blocks: null is not "idle"', () => {
  const unknown = poolAdmits(request({ busy: null }));
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.ok === false && unknown.missing, ['busy']);
  assert.match(unknown.ok === false ? unknown.reason : '', /unknown/);
});

test('a busy lane blocks a pooled start', () => {
  const busy = poolAdmits(request({ busy: true }));
  assert.deepEqual(busy.ok === false && busy.missing, ['busy']);
  assert.match(busy.ok === false ? busy.reason : '', /mid-turn/);
});

test('two missing layers are reported together, in one round trip', () => {
  const both = poolAdmits(request({ repository: '-', busy: null }));
  assert.deepEqual(both.ok === false && both.missing, ['repo', 'busy']);
});

test('a role that grants nothing grants nothing, even with a chain beneath it', () => {
  // Senior builds on Engineer, and Engineer grants lane:start: the chain is
  // layered, so the permission is inherited downward from the named role.
  const inherited = poolAdmits(request({ roleId: 'role_2' }));
  assert.equal(inherited.ok, true);

  const nothing = poolAdmits(request({ permission: 'lane:deploy' }));
  assert.equal(nothing.ok, false);
  assert.deepEqual(nothing.ok === false && nothing.missing, ['role']);
  assert.match(nothing.ok === false ? nothing.reason : '', /do not grant lane:deploy/);
});

test('a policy that denies the role beats the grant', () => {
  const denied = poolAdmits(
    request({ policy: { ...policy, denies: { 'lane:start': ['Engineer'] } } }),
  );
  assert.equal(denied.ok, false);
  assert.deepEqual(denied.ok === false && denied.missing, ['role']);
});

test('the gate throws the refusal with its code', () => {
  assert.throws(
    () => requirePoolAdmission(request({ repository: undefined })),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_POOL_LAYER');
      return true;
    },
  );
});

test('one roster lists lanes and pool conversations, labelled, without duplicates', () => {
  const roster = poolRoster(
    [
      { kind: 'team', id: 'team_1', name: 'Frontend' },
      { kind: 'agent', id: 'agent_1', name: 'Ada', parent: 'team_1', state: 'idle' },
    ],
    [
      { id: 'conv_1', title: 'pooled task' },
      { id: 'agent_1', title: 'Ada again' },
    ],
  );
  assert.deepEqual(roster, [
    { id: 'agent_1', title: 'Ada', status: 'idle', source: 'lane' },
    { id: 'conv_1', title: 'pooled task', status: undefined, source: 'pool' },
  ]);
});

test('a receipt carries the layers that admitted the work', () => {
  const admission = requirePoolAdmission(request());
  const receipt = poolReceipt({
    service: 'openhands',
    conversationId: 'conv_1',
    state: 'finished',
    answer: 'done',
    admission,
    repository: 'dhaupin/bridgestruct',
    traveller: 'tr/1 team:qa@agent-7',
    at: '2026-12-30T21:00:00.000Z',
  });
  assert.deepEqual(receipt, {
    service: 'openhands',
    conversationId: 'conv_1',
    state: 'finished',
    answer: 'done',
    lane: 'team_1',
    roles: ['Engineer'],
    repository: 'dhaupin/bridgestruct',
    traveller: 'tr/1 team:qa@agent-7',
    at: '2026-12-30T21:00:00.000Z',
  });
});

test('a receipt without an answer still names the lane', () => {
  const admission = requirePoolAdmission(request());
  const receipt = poolReceipt({
    service: 'vant',
    conversationId: 'agent_1',
    state: 'idle',
    admission,
    repository: 'dhaupin/bridgestruct',
    at: '2026-12-30T21:00:00.000Z',
  });
  assert.equal('answer' in receipt, false);
  assert.equal(receipt.lane, 'team_1');
});
