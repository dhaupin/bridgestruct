/**
 * The traveller packet: version-tagged, bounds looked up per version, a carried
 * policy that may only tighten, and one owner with one lease.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRAVELLER_PROFILES,
  TRAVELLER_VERSION,
  assertOwnerLine,
  checkTravellerBounds,
  claimTraveller,
  describeTraveller,
  travellerPolicyOf,
  travellerProfile,
} from '../src/services/traveller.ts';
import type { TravellerPacket } from '../src/services/traveller.ts';
import { BridgeError, UsageError } from '../src/types.ts';

const packet = (over: Partial<TravellerPacket> = {}): TravellerPacket => ({
  tr: TRAVELLER_VERSION,
  owner: 'team:team-fe',
  slots: { job: 'site-check' },
  ...over,
});

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof BridgeError);
    return error.code;
  }
  assert.fail('expected a refusal');
};

test('the profile table is frozen data, so a read cannot move a bound', () => {
  assert.equal(Object.isFrozen(TRAVELLER_PROFILES), true);
  const row = travellerProfile('tr/1');
  assert.equal(Object.isFrozen(row), true);
  assert.deepEqual({ ...row }, { maxSteps: 512, maxBytes: 524_288, onExpire: 'refuse' });
  assert.throws(() => {
    (row as unknown as { maxSteps: number }).maxSteps = 10_000;
  }, TypeError);
  assert.equal(travellerProfile('tr/1').maxSteps, 512);
});

test('bounds are looked up per version, so tr/0 and tr/1 can diverge later', () => {
  assert.deepEqual({ ...travellerProfile('tr/0') }, { ...travellerProfile('tr/1') });
  assert.deepEqual({ ...travellerProfile() }, { ...travellerProfile('tr/1') });
});

test('an unknown version refuses typed, with the known list, never a guess', () => {
  assert.throws(
    () => travellerProfile('tr/9'),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_TRAVELER_PROFILE');
      assert.match(error.message, /tr\/9/);
      assert.match(error.message, /known: tr\/1, tr\/0/);
      return true;
    },
  );
});

test('a packet with no policy answers to its version row and says so', () => {
  const policy = travellerPolicyOf(packet());
  assert.equal(policy.defaults, true);
  assert.equal(policy.maxSteps, 512);
  assert.equal(policy.maxBytes, 524_288);
  assert.equal(policy.deadline, null);
  assert.equal(policy.onExpire, 'refuse');
});

test('a carried policy may tighten a bound', () => {
  const policy = travellerPolicyOf(packet({ policy: { maxSteps: 40, maxBytes: 1000 } }));
  assert.equal(policy.defaults, false);
  assert.equal(policy.maxSteps, 40);
  assert.equal(policy.maxBytes, 1000);
});

test('a carried policy that widens a bound is refused, not clamped', () => {
  assert.equal(codeOf(() => travellerPolicyOf(packet({ policy: { maxSteps: 513 } }))), 'E_TRAVELER_POLICY');
  assert.equal(codeOf(() => travellerPolicyOf(packet({ policy: { maxBytes: 524_289 } }))), 'E_TRAVELER_POLICY');
  assert.equal(codeOf(() => travellerPolicyOf(packet({ policy: { maxSteps: 0 } }))), 'E_TRAVELER_POLICY');
  assert.throws(
    () => travellerPolicyOf(packet({ policy: { maxSteps: 513 } })),
    /may only tighten/,
  );
});

test('a malformed deadline is a policy refusal and a passed one is expired', () => {
  assert.equal(codeOf(() => travellerPolicyOf(packet({ policy: { deadline: -1 } }))), 'E_TRAVELER_POLICY');
  assert.equal(
    codeOf(() => travellerPolicyOf(packet({ policy: { deadline: 1_000 } }), 2_000)),
    'E_TRAVELER_EXPIRED',
  );
  const future = travellerPolicyOf(packet({ policy: { deadline: 5_000 } }), 2_000);
  assert.equal(future.deadline, 5_000);
});

test('an unimplemented onExpire is refused by name', () => {
  const bad = packet({ policy: { onExpire: 'queue' as unknown as 'refuse' } });
  assert.equal(codeOf(() => travellerPolicyOf(bad)), 'E_TRAVELER_POLICY');
});

test('bounds are enforced at a hop, against the packet’s own policy', () => {
  const tightened = packet({ policy: { maxSteps: 2, maxBytes: 10 } });
  assert.equal(codeOf(() => checkTravellerBounds(tightened, 3, 5)), 'E_TRAVELER_STEP');
  assert.equal(codeOf(() => checkTravellerBounds(tightened, 2, 11)), 'E_TRAVELER_POLICY');
  assert.doesNotThrow(() => checkTravellerBounds(tightened, 2, 10));
});

test('an owner must be a canonical scope line', () => {
  assert.equal(assertOwnerLine('team:qa'), 'team:qa');
  assert.equal(assertOwnerLine('agent:agent-7'), 'agent:agent-7');
  for (const bad of ['qa', 'team:', 'team:qa/team:other', 'org: ', '']) {
    assert.equal(codeOf(() => assertOwnerLine(bad)), 'E_TRAVELER_SHAPE', bad);
  }
});

test('the lease admits one holder, and the same holder renews', () => {
  const lease = claimTraveller(undefined, { packet: packet(), holder: 'agent-7', now: 1000, ttlMs: 500 });
  assert.deepEqual(lease, { owner: 'team:team-fe', holder: 'agent-7', expiresAt: 1500 });

  const renewed = claimTraveller(lease, { packet: packet(), holder: 'agent-7', now: 1200, ttlMs: 500 });
  assert.equal(renewed.expiresAt, 1700);
});

test('a second holder is refused while the lease is live', () => {
  const lease = claimTraveller(undefined, { packet: packet(), holder: 'agent-7', now: 1000, ttlMs: 500 });
  assert.throws(
    () => claimTraveller(lease, { packet: packet(), holder: 'agent-9', now: 1200 }),
    (error: unknown) => {
      assert.ok(error instanceof BridgeError);
      assert.equal(error.code, 'E_TRAVELER_LEASE');
      assert.match(error.message, /leased to "agent-7"/);
      assert.match(error.message, /one holder at a time/);
      return true;
    },
  );
});

test('an expired lease can be taken, so a crashed holder does not strand the packet', () => {
  const lease = claimTraveller(undefined, { packet: packet(), holder: 'agent-7', now: 1000, ttlMs: 500 });
  const taken = claimTraveller(lease, { packet: packet(), holder: 'agent-9', now: 1500 });
  assert.equal(taken.holder, 'agent-9');
});

test('a lease cannot be held under another owner’s name', () => {
  const lease = claimTraveller(undefined, { packet: packet(), holder: 'agent-7', now: 1000 });
  assert.equal(
    codeOf(() => claimTraveller(lease, { packet: packet({ owner: 'team:team-be' }), holder: 'agent-7' })),
    'E_TRAVELER_SHAPE',
  );
});

test('a lease needs a holder and a positive ttl', () => {
  assert.throws(() => claimTraveller(undefined, { packet: packet(), holder: '  ' }), UsageError);
  assert.throws(() => claimTraveller(undefined, { packet: packet(), holder: 'a', ttlMs: 0 }), UsageError);
});

test('a receipt label names the generation, the owner and the holder', () => {
  const lease = claimTraveller(undefined, { packet: packet(), holder: 'agent-7', now: 1000 });
  assert.equal(describeTraveller(packet(), lease), 'tr/1 team:team-fe@agent-7');
  assert.equal(describeTraveller(packet()), 'tr/1 team:team-fe');
});
