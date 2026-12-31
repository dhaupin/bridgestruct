/**
 * The traveller packet, as Vant defines it.
 *
 * A traveller is Vant's own object: the auditable pin that carries a job's
 * schema from one station to the next. Bridgestruct does not re-invent it, and
 * does not mint one it cannot hand to Vant. It models the four properties that
 * decide whether a packet may move at all, each mirroring Vant's own rule in
 * `lib/traveler.js`:
 *
 *   1. Version-tagged. `tr` names the schema generation, and the packet is
 *      graded under that generation's row, not this module's current one.
 *   2. Bounds are looked up, never hardcoded. A version with no row refuses
 *      typed - the alternative is silently grading a tr/0 packet under tr/1's
 *      numbers, which is an upgrade as a silent renegotiation.
 *   3. A carried policy may only tighten. A packet that widens its own limits
 *      is the defect the limits exist to bound.
 *   4. One owner, one lease. The owner is a canonical scope line, and at most
 *      one holder may hold the packet at a time.
 *
 * Numbers are copied from Vant's `PROFILES` table as read on 2026-12-30
 * (tr/1 and tr/0 both: 512 steps, 524288 bytes, `refuse` on expiry). They live
 * here as a frozen table for the same reason Vant keeps one: reading a bound
 * should be a lookup, and a future divergence should have one home.
 */
import { BridgeError, UsageError } from '../types.ts';

export const TRAVELLER_VERSION = 'tr/1';

/** The generations this module can grade. An unknown one is refused, not guessed. */
export const TRAVELLER_KNOWN: readonly string[] = Object.freeze(['tr/1', 'tr/0']);

export interface TravellerProfile {
  readonly maxSteps: number;
  readonly maxBytes: number;
  readonly onExpire: 'refuse';
}

export const TRAVELLER_PROFILES: Readonly<Record<string, TravellerProfile>> = Object.freeze({
  'tr/1': Object.freeze({ maxSteps: 512, maxBytes: 524_288, onExpire: 'refuse' }),
  'tr/0': Object.freeze({ maxSteps: 512, maxBytes: 524_288, onExpire: 'refuse' }),
});

export class TravellerError extends BridgeError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = 'TravellerError';
  }
}

/** The row a version is graded under. Unknown -> typed refusal, never a fallback. */
export function travellerProfile(version: string = TRAVELLER_VERSION): TravellerProfile {
  const key = String(version);
  const row = Object.prototype.hasOwnProperty.call(TRAVELLER_PROFILES, key)
    ? TRAVELLER_PROFILES[key]
    : undefined;
  if (!row) {
    throw new TravellerError(
      `no profile for traveller version "${key.slice(0, 40)}" (known: ${TRAVELLER_KNOWN.join(', ')}) - bounds are per version, never guessed`,
      'E_TRAVELER_PROFILE',
    );
  }
  return row;
}

/** What a packet may carry. Every field may only tighten the row's value. */
export interface TravellerPolicy {
  readonly maxSteps?: number;
  readonly maxBytes?: number;
  /** Absolute epoch ms. A wall clock, so it survives a restart and a re-send. */
  readonly deadline?: number | null;
  readonly onExpire?: 'refuse';
}

/**
 * A packet in the shape Vant hands across a hop.
 *
 * `owner` is a canonical scope line - `org:`, `dept:`, `team:` or `agent:`
 * followed by an id - because the packet is scoped to one place in the
 * orgchart and a free-form owner would make the scope check meaningless.
 */
export interface TravellerPacket {
  readonly tr: string;
  readonly owner: string;
  readonly slots: Readonly<Record<string, unknown>>;
  readonly policy?: TravellerPolicy;
}

export interface EffectiveTravellerPolicy {
  readonly maxSteps: number;
  readonly maxBytes: number;
  readonly deadline: number | null;
  readonly onExpire: 'refuse';
  /** `true` when the packet carries no policy of its own and says so. */
  readonly defaults: boolean;
}

const OWNER_LINE = /^(?:org|dept|team|agent):[^\s/]+$/;

export function assertOwnerLine(owner: unknown): string {
  if (typeof owner !== 'string' || !OWNER_LINE.test(owner)) {
    throw new TravellerError(
      `traveller owner must be a canonical scope line (org:|dept:|team:|agent:<id>), got ${JSON.stringify(String(owner ?? '').slice(0, 40))}`,
      'E_TRAVELER_SHAPE',
    );
  }
  return owner;
}

/**
 * The policy a packet actually answers to.
 *
 * The carried policy is checked against the row for the packet's own version:
 * a wider step count, a wider byte count, an unimplemented `onExpire` or a
 * malformed deadline is refused by name. A deadline that has passed refuses as
 * expired, because `onExpire` is `refuse` and nothing else is implemented.
 */
export function travellerPolicyOf(
  packet: TravellerPacket,
  now: number = Date.now(),
): EffectiveTravellerPolicy {
  const row = travellerProfile(packet.tr);
  const carried = packet.policy;
  if (carried === undefined || carried === null) {
    return {
      maxSteps: row.maxSteps,
      maxBytes: row.maxBytes,
      deadline: null,
      onExpire: row.onExpire,
      defaults: true,
    };
  }

  let maxSteps = row.maxSteps;
  if (carried.maxSteps !== undefined) {
    if (!Number.isInteger(carried.maxSteps) || carried.maxSteps < 1) {
      throw new TravellerError('policy.maxSteps must be a positive integer', 'E_TRAVELER_POLICY');
    }
    if (carried.maxSteps > row.maxSteps) {
      throw new TravellerError(
        `policy.maxSteps ${carried.maxSteps} widens the ${row.maxSteps}-step ceiling - a carried policy may only tighten`,
        'E_TRAVELER_POLICY',
      );
    }
    maxSteps = carried.maxSteps;
  }

  let maxBytes = row.maxBytes;
  if (carried.maxBytes !== undefined) {
    if (!Number.isInteger(carried.maxBytes) || carried.maxBytes < 1) {
      throw new TravellerError('policy.maxBytes must be a positive integer', 'E_TRAVELER_POLICY');
    }
    if (carried.maxBytes > row.maxBytes) {
      throw new TravellerError(
        `policy.maxBytes ${carried.maxBytes} widens the ${row.maxBytes}-byte ceiling - a carried policy may only tighten`,
        'E_TRAVELER_POLICY',
      );
    }
    maxBytes = carried.maxBytes;
  }

  let deadline: number | null = null;
  if (carried.deadline !== undefined && carried.deadline !== null) {
    if (!Number.isFinite(carried.deadline) || carried.deadline <= 0) {
      throw new TravellerError(
        'policy.deadline must be a future epoch-ms stamp, or null for no deadline',
        'E_TRAVELER_POLICY',
      );
    }
    if (now >= carried.deadline) {
      throw new TravellerError(
        `the carried deadline passed at ${new Date(carried.deadline).toISOString()} - the hop refuses`,
        'E_TRAVELER_EXPIRED',
      );
    }
    deadline = carried.deadline;
  }

  if (carried.onExpire !== undefined && carried.onExpire !== 'refuse') {
    throw new TravellerError(
      `policy.onExpire ${JSON.stringify(String(carried.onExpire).slice(0, 40))} is not implemented (known: refuse)`,
      'E_TRAVELER_POLICY',
    );
  }

  return { maxSteps, maxBytes, deadline, onExpire: row.onExpire, defaults: false };
}

/** Refuse a hop that would exceed the packet's own bounds. */
export function checkTravellerBounds(
  packet: TravellerPacket,
  steps: number,
  bytes: number,
  now: number = Date.now(),
): EffectiveTravellerPolicy {
  const policy = travellerPolicyOf(packet, now);
  if (steps > policy.maxSteps) {
    throw new TravellerError(
      `hop would land step ${steps}, past the ${policy.maxSteps}-step ceiling`,
      'E_TRAVELER_STEP',
    );
  }
  if (bytes > policy.maxBytes) {
    throw new TravellerError(
      `hop would carry ${bytes} bytes, past the ${policy.maxBytes}-byte ceiling`,
      'E_TRAVELER_POLICY',
    );
  }
  return policy;
}

/**
 * The one owner lease.
 *
 * A packet has one owner for life; a lease decides which holder may move it
 * now. A second holder is refused while the first's lease is live, and an
 * expired lease can be taken - otherwise a crashed holder would strand the
 * packet forever.
 */
export interface TravellerLease {
  readonly owner: string;
  readonly holder: string;
  readonly expiresAt: number;
}

export interface LeaseRequest {
  readonly packet: TravellerPacket;
  readonly holder: string;
  readonly now?: number;
  /** How long the claim lasts. Default one hour. */
  readonly ttlMs?: number;
}

export const LEASE_TTL_MS = 3_600_000;

export function claimTraveller(
  current: TravellerLease | undefined,
  request: LeaseRequest,
): TravellerLease {
  const owner = assertOwnerLine(request.packet.owner);
  const holder = String(request.holder ?? '').trim();
  if (!holder) throw new UsageError('a lease needs a holder (who is moving the packet)');

  const now = request.now ?? Date.now();
  const ttlMs = request.ttlMs ?? LEASE_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs < 1) {
    throw new UsageError('a lease ttl must be a positive number of milliseconds');
  }

  if (current) {
    if (current.owner !== owner) {
      throw new TravellerError(
        `lease owner "${current.owner}" is not the packet's owner "${owner}" - one packet, one owner`,
        'E_TRAVELER_SHAPE',
      );
    }
    const live = current.expiresAt > now;
    if (live && current.holder !== holder) {
      throw new TravellerError(
        `packet is leased to "${current.holder}" until ${new Date(current.expiresAt).toISOString()} - one holder at a time (wait, or take it after the lease expires)`,
        'E_TRAVELER_LEASE',
      );
    }
  }

  return { owner, holder, expiresAt: now + ttlMs };
}

/** `tr/1 team:qa@agent-7` - the label a receipt carries. */
export function describeTraveller(packet: TravellerPacket, lease?: TravellerLease): string {
  const held = lease ? `@${lease.holder}` : '';
  return `${packet.tr} ${packet.owner}${held}`;
}
