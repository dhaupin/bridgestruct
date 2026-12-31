/**
 * The lane schema: five Vant orgchart levels in one shape, ids inside and names
 * at the edge, and a policy that denies by default with a deny winning at any
 * layer.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DENY_ALL,
  describeLanePath,
  laneAllows,
  laneMembers,
  layeredRoles,
  resolveLanePath,
} from '../src/services/vant-lane.ts';
import type { LaneTree } from '../src/services/vant-lane.ts';
import { BridgeError, UsageError } from '../src/types.ts';

const tree: LaneTree = {
  lanes: [
    { kind: 'org', id: 'org-acme', name: 'Acme Corp' },
    { kind: 'dept', id: 'dept-eng', name: 'Engineering', parent: 'org-acme' },
    { kind: 'dept', id: 'dept-ops', name: 'Operations', parent: 'org-acme' },
    { kind: 'team', id: 'team-fe', name: 'Frontend', parent: 'dept-eng' },
    { kind: 'team', id: 'team-be', name: 'Backend', parent: 'dept-eng' },
    { kind: 'role', id: 'role-senior', name: 'Senior Engineer', parent: 'team-fe', chain: ['Engineer'] },
    { kind: 'role', id: 'role-eng', name: 'Engineer', parent: 'team-fe' },
    { kind: 'role', id: 'role-lead', name: 'Lead', parent: 'team-fe', chain: ['Senior Engineer'] },
    { kind: 'agent', id: 'agent-7', name: 'Ada', parent: 'team-fe' },
    { kind: 'agent', id: 'agent-9', name: 'Grace', parent: 'team-be' },
  ],
};

// Two teams that share a name: the edge has to refuse rather than guess.
const shared: LaneTree = {
  lanes: [
    { kind: 'org', id: 'org-acme', name: 'Acme Corp' },
    { kind: 'dept', id: 'dept-eng', name: 'Engineering', parent: 'org-acme' },
    { kind: 'dept', id: 'dept-ops', name: 'Operations', parent: 'org-acme' },
    { kind: 'team', id: 'team-fe', name: 'Frontend', parent: 'dept-eng' },
    { kind: 'team', id: 'team-fe-2', name: 'Frontend', parent: 'dept-ops' },
  ],
};

test('a lane path resolves names to ids at every level', () => {
  const path = resolveLanePath(tree, {
    org: 'Acme Corp',
    dept: 'Engineering',
    team: 'Frontend',
    role: 'Senior Engineer',
    agent: 'Ada',
  });
  assert.deepEqual(path, {
    org: 'org-acme',
    dept: 'dept-eng',
    team: 'team-fe',
    role: 'role-senior',
    agent: 'agent-7',
  });
  assert.equal(describeLanePath(path), 'lane:org-acme/lane:dept-eng/lane:team-fe/lane:role-senior/lane:agent-7');
});

test('ids pass through unchanged, so a resolved path is idempotent', () => {
  const once = resolveLanePath(tree, { org: 'org-acme', team: 'team-be' });
  assert.deepEqual(resolveLanePath(tree, once), once);
});

test('an org alone is a lane path', () => {
  assert.deepEqual(resolveLanePath(tree, { org: 'Acme Corp' }), { org: 'org-acme' });
});

test('a path with no org is refused: a team alone has no home', () => {
  assert.throws(() => resolveLanePath(tree, { team: 'Frontend' }), UsageError);
});

test('an unknown name is refused by name, not by a silent miss', () => {
  assert.throws(
    () => resolveLanePath(tree, { org: 'Acme Corp', team: 'Mobile' }),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_LANE_NOT_FOUND');
      assert.match(error.message, /Mobile/);
      return true;
    },
  );
});

test('a name that two lanes share is refused, with both ids', () => {
  assert.throws(
    () => resolveLanePath(shared, { org: 'Acme Corp', team: 'Frontend' }),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_LANE_AMBIGUOUS');
      assert.match(error.message, /team-fe, team-fe-2/);
      assert.match(error.message, /pass the id/);
      return true;
    },
  );
});

test('a team under the wrong dept is a mismatch, not a miss', () => {
  assert.throws(
    () => resolveLanePath(tree, { org: 'Acme Corp', dept: 'Operations', team: 'team-fe' }),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_LANE_MISMATCH');
      assert.match(error.message, /not under dept "Operations"/);
      return true;
    },
  );
});

test('a role outside the named team is a mismatch', () => {
  assert.throws(
    () => resolveLanePath(tree, { org: 'Acme Corp', dept: 'Engineering', team: 'team-be', role: 'Lead' }),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_LANE_MISMATCH');
      assert.match(error.message, /role "Lead" is not under team "Backend"/);
      return true;
    },
  );
});

test('laneMembers lists the agents under a path, and only those', () => {
  const frontend = laneMembers(tree, resolveLanePath(tree, { org: 'Acme Corp', team: 'Frontend' }));
  assert.deepEqual(frontend.map((lane) => lane.id), ['agent-7']);

  const engineering = laneMembers(tree, resolveLanePath(tree, { org: 'Acme Corp', dept: 'Engineering' }));
  assert.deepEqual(engineering.map((lane) => lane.id).sort(), ['agent-7', 'agent-9']);
});

test('layered roles follow the chain, outermost last, and a cycle stops', () => {
  assert.deepEqual(layeredRoles(tree, 'role-lead'), ['Lead', 'Senior Engineer', 'Engineer']);
  assert.deepEqual(layeredRoles(tree, 'role-senior'), ['Senior Engineer', 'Engineer']);

  const looping: LaneTree = {
    lanes: [
      { kind: 'role', id: 'a', name: 'A', parent: 't', chain: ['B'] },
      { kind: 'role', id: 'b', name: 'B', parent: 't', chain: ['A'] },
    ],
  };
  assert.deepEqual(layeredRoles(looping, 'a'), ['A', 'B']);
});

test('a policy denies by default: no grant is a denial', () => {
  assert.equal(laneAllows(DENY_ALL, 'lane:send', ['Lead']), false);
  assert.equal(laneAllows({ grants: {} }, 'lane:send', []), false);
});

test('a grant reaches the roles the chain layers in', () => {
  const policy = { grants: { 'lane:send': ['Engineer'] } };
  assert.equal(laneAllows(policy, 'lane:send', layeredRoles(tree, 'role-lead')), true);
  assert.equal(laneAllows(policy, 'lane:send', ['Lead']), false);
});

test('a deny wins over a grant at any layer', () => {
  const policy = {
    grants: { 'lane:send': ['Engineer', 'Contractor'] },
    denies: { 'lane:send': ['Contractor'] },
  };
  assert.equal(laneAllows(policy, 'lane:send', ['Engineer']), true);
  assert.equal(laneAllows(policy, 'lane:send', ['Contractor']), false);
  // one denied role in the set refuses the whole set, whatever else grants it
  assert.equal(laneAllows(policy, 'lane:send', ['Engineer', 'Contractor']), false);
});

test('a permission nobody mentions is denied even when another is granted', () => {
  const policy = { grants: { 'lane:read': ['Lead'] } };
  assert.equal(laneAllows(policy, 'lane:read', ['Lead']), true);
  assert.equal(laneAllows(policy, 'lane:send', ['Lead']), false);
});
