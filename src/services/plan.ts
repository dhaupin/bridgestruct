/**
 * Dry run: one implementation, two paths.
 *
 * Every outward action is planned first and committed second, and both paths
 * run the same checkpoints in the same order from the same function. `run()`
 * never accepts a plan as an argument - it plans again from the action - so a
 * plan cannot drift from what the commit does, and a stale plan cannot be
 * replayed as a token after the world moved.
 *
 * A plan touches nothing: no network, no file write, no ledger row, no lock.
 * The key checkpoint asks the gate for a verdict, never for a key.
 *
 * What a plan cannot know is named rather than guessed: whether the agent is
 * mid-turn is the service's answer at send time, and a provider may refuse at
 * send time for a reason no local check can see.
 */
import fs from 'node:fs';
import path from 'node:path';
import { calculateDelay } from '@creadev.org/qos/retry';
import { systemClock } from '../clock.ts';
import { BridgeError, RateLimitError, UsageError } from '../types.ts';
import type {
  Bridge,
  BridgeCapability,
  BusyPolicy,
  CapabilityGate,
  Clock,
  DelegateInput,
  DelegatePath,
  DelegatePolicy,
  DeliveryOutcome,
  SendResult,
} from '../types.ts';
import { createDelegator } from './delegate.ts';
import type { Delegator } from './delegate.ts';
import {
  TravellerError,
  checkTravellerBounds,
  claimTraveller,
  describeTraveller,
} from './traveller.ts';
import type { TravellerLease, TravellerPacket } from './traveller.ts';
import { DENY_ALL, describeLanePath, laneAllows, layeredRoles } from './vant-lane.ts';
import type { LanePath, LanePolicy, LaneTree } from './vant-lane.ts';
import { poolAdmits } from './vant-pool.ts';

/**
 * The closed set of codes a plan can refuse with. A code outside this record is
 * a bug in the planner, not a new refusal: the registry is the vocabulary, and
 * a test walks every refusal to keep it closed.
 */
export const PLAN_REFUSALS = Object.freeze({
  E_PLAN_INPUT: 'the action is missing something a plan needs',
  E_SERVICE_UNKNOWN: 'the service is not one this library serves',
  E_SERVICE_UNIMPLEMENTED: 'the service is a declared slot with no adapter',
  E_CAPABILITY: 'the adapter does not declare the capability this action needs',
  E_SUBAGENTS: 'the adapter declares no way to run a child conversation',
  E_KEY: 'no key is available, or the gate withholds it for this call',
  E_TRAVELLER: 'the traveller packet is malformed or past its bounds',
  E_LEASE: 'the packet is leased to another holder, or its owner is not the packet owner',
  E_LANE: 'the lane policy does not grant this permission to these roles',
  E_POOL: 'a pooled action is missing a layer',
  E_BUDGET: 'the action would spend past the budget',
  E_BUDGET_INVALID: 'the budget is zero, negative or inconsistent',
  E_ABORTED: 'the caller cancelled before the commit',
  E_GOOD_FAITH: 'the lane did not start a turn after 3 good-faith tries',
} as const);

export type PlanRefusalCode = keyof typeof PLAN_REFUSALS;

export function planRefusalIsRegistered(code: string): code is PlanRefusalCode {
  return Object.hasOwn(PLAN_REFUSALS, code);
}

/** What the caller allows one action to spend, in whole steps. */
export interface Budget {
  /** The ceiling. A zero or negative limit is a broken budget, not a tight one. */
  readonly limit: number;
  /** What is already spent. */
  readonly spent: number;
  /** What a step counts, for the receipt. Default `steps`. */
  readonly unit?: string;
}

/**
 * The policy layers an action answers to. Every field is optional: a caller
 * with a key and a message meets none of them, and that is a complete call.
 */
export interface ActionContext {
  readonly traveller?: TravellerPacket;
  /** The lease currently held, when the caller knows it. */
  readonly lease?: TravellerLease;
  /** Who would move the packet. Default `agent:local`. */
  readonly holder?: string;
  readonly tree?: LaneTree;
  readonly lane?: LanePath;
  readonly roleId?: string;
  readonly lanePolicy?: LanePolicy;
  readonly repository?: string;
  /** `null` means the service did not say, which blocks a pooled action. */
  readonly busy?: boolean | null;
  readonly budget?: Budget;
}

export interface SendAction {
  readonly kind: 'send';
  readonly service: string;
  readonly conversationId: string;
  readonly message: string;
  readonly whenBusy?: BusyPolicy;
  readonly context?: ActionContext;
}

export interface StartAction {
  readonly kind: 'start';
  readonly service: string;
  /** Omit for a conversation without a repository. */
  readonly repository?: string;
  readonly message: string;
  readonly context?: ActionContext;
}

/** A read changes nothing, so its plan checks only that the read is allowed. */
export interface ReadAction {
  readonly kind: 'read';
  readonly service: string;
  readonly verb: 'list' | 'last' | 'status' | 'follow';
  readonly conversationId?: string;
  /**
   * Check this capability instead of the verb's own. A route's target is
   * probed for `send` without a message, because the message is whatever
   * arrives next and the point of the probe is the capability and the key.
   */
  readonly capability?: BridgeCapability;
}

/**
 * A delegation: one task in a child conversation. It is the action that spends
 * the most - a sandbox, a model, a wall clock - so it is planned like a send.
 */
export interface DelegateAction {
  readonly kind: 'delegate';
  readonly service: string;
  /** The brief. Use `buildBrief` so it is self-contained. */
  readonly task: string;
  /** A stable title. The pool reuses a conversation with this exact title. */
  readonly title?: string;
  readonly repository?: string;
  readonly isolation?: 'worktree' | 'shared';
  readonly policy?: DelegatePolicy;
  readonly parentId?: string;
  readonly context?: ActionContext;
}

export type Action = SendAction | StartAction | ReadAction | DelegateAction;

export type PlanTarget =
  | { readonly conversationId: string }
  | { readonly repository: string | null }
  | { readonly verb: ReadAction['verb'] }
  | { readonly child: { readonly title: string | null; readonly repository: string | null } };

export type CheckpointId =
  | 'input'
  | 'service'
  | 'capability'
  | 'grant'
  | 'traveller'
  | 'lease'
  | 'lane'
  | 'pool'
  | 'budget';

export interface PlanCheckpoint {
  readonly id: CheckpointId;
  readonly verdict: 'pass' | 'refuse' | 'skip';
  /** Present on a refusal, and always one of `PLAN_REFUSALS`. */
  readonly code?: PlanRefusalCode;
  /** The library's own words for this verdict. */
  readonly reason: string;
  /** The code the layer below refused with (`E_TRAVELER_STEP`, `E_POOL_LAYER`). */
  readonly cause?: string;
}

export interface PlanRefusal {
  readonly code: PlanRefusalCode;
  readonly checkpoint: CheckpointId;
  readonly reason: string;
  readonly cause?: string;
}

export interface PlanGrant {
  readonly capability: BridgeCapability;
  readonly verdict: 'pass' | 'refuse' | 'unknown';
  /** Where the key would come from. Never the key. */
  readonly source?: 'env' | 'file' | 'override' | 'gate';
  /** The env var a caller would set, for a refusal that names its fix. */
  readonly envVar?: string;
  readonly reason?: string;
}

export interface PlanEstimate {
  /** Hops this action costs. One for a send or a start, none for a read. */
  readonly steps: number;
  /** The message as it would travel, in UTF-8 bytes, plus the packet's slots. */
  readonly bytes: number;
  readonly messages: number;
  readonly opensConversation: boolean;
  readonly changes: boolean;
}

export interface PlanCost {
  readonly unit: string;
  readonly estimated: number;
  readonly limit: number;
  readonly spent: number;
  readonly remaining: number;
  readonly verdict: 'within' | 'exceeded';
}

export interface Plan {
  readonly action: Action['kind'];
  readonly service: string;
  readonly target: PlanTarget;
  readonly would: {
    readonly message: string | null;
    readonly whenBusy: BusyPolicy | null;
    readonly repository: string | null;
    /** A delegation's child: which path, which title, and whether it may reuse. */
    readonly child: {
      readonly title: string | null;
      readonly repository: string | null;
      readonly isolation: 'worktree' | 'shared' | null;
      readonly policy: DelegatePolicy;
      readonly path: DelegatePath;
      readonly mayFallBack: boolean;
      readonly reuse: 'unknown until the pool reads its titles';
    } | null;
  };
  readonly traveller: {
    readonly label: string;
    readonly maxSteps: number;
    readonly maxBytes: number;
  } | null;
  readonly grant: PlanGrant;
  readonly checkpoints: readonly PlanCheckpoint[];
  readonly verdict: 'pass' | 'refuse';
  readonly refusal: PlanRefusal | null;
  readonly cost: PlanCost | null;
  readonly estimate: PlanEstimate;
  readonly idempotencyKey: string;
  readonly at: string;
  /** Always true: a plan is the dry run, and it says so in the object. */
  readonly dryRun: true;
}

export type ReceiptOutcome = 'sent' | 'started' | 'delegated' | 'refused' | 'failed' | 'cancelled';

/** Which case a send try was, so a report after 3 misses says plainly what happened. */
export type TryCase = 'started' | 'recorded_not_started' | 'transport_miss' | 'typed_refusal';

export const MAX_GOOD_FAITH_TRIES = 3;

/**
 * What one commit left behind. A receipt names the layers that let the action
 * through and the traveller it travelled in, so an answer can be traced without
 * reading logs. It never carries a key.
 */
export interface Receipt {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly action: Action['kind'];
  readonly service: string;
  readonly target: PlanTarget;
  readonly verdict: 'pass' | 'refuse';
  readonly refusal: PlanRefusal | null;
  readonly traveller: string | null;
  readonly grant: PlanGrant;
  readonly outcome: ReceiptOutcome;
  readonly delivery?: DeliveryOutcome;
  readonly conversationId?: string;
  readonly error?: { readonly code: string; readonly message: string };
  /** Which good-faith try this was, from 1 to 3. */
  readonly try?: number;
  /** Which case this try was. A typed refusal is never retried. */
  readonly tryCase?: TryCase;
  /** `true` when the send is known to have started or continued a turn. */
  readonly started?: boolean;
  readonly at: string;
  readonly durationMs: number;
  /**
   * Whether the same action may return this row instead of acting again. A send
   * or a start is replayable; a delegation is recorded but not replayed, because
   * the pool decides by title whether a second run reuses the child or makes one.
   */
  readonly replayable?: boolean;
  /** The provider's answer, kept so a replay can return the original result. */
  readonly result?: unknown;
}

export interface ReceiptLedger {
  append(receipt: Receipt): void | Promise<void>;
  /** The completed commit for this key, when there is one. A failure is not one. */
  find(idempotencyKey: string): Receipt | undefined | Promise<Receipt | undefined>;
  list(): readonly Receipt[] | Promise<readonly Receipt[]>;
}

export interface ActionDeps {
  readonly bridge: Bridge;
  /** The gate that would release the key. Without one the grant is `unknown`. */
  readonly gate?: CapabilityGate;
  /** Where receipts land. Default: memory, so a plan writes nothing anywhere. */
  readonly ledger?: ReceiptLedger;
  /** The delegation seam. Default one over `bridge`, with the same clock. */
  readonly delegator?: Delegator;
  /** Time. Default the system clock. */
  readonly now?: () => number;
  /** The clock a default delegator polls with. Default the system clock. */
  readonly clock?: Clock;
}

export type RunResult =
  | {
      readonly plan: Plan;
      readonly dryRun: true;
      readonly committed: false;
      readonly reused: false;
    }
  | {
      readonly plan: Plan;
      readonly dryRun: false;
      readonly committed: true;
      readonly reused: false;
      readonly receipt: Receipt;
      readonly result: unknown;
    }
  | {
      readonly plan: Plan;
      readonly dryRun: false;
      readonly committed: false;
      readonly reused: boolean;
      readonly receipt: Receipt;
      readonly result?: unknown;
    };

export interface RunOptions {
  /** Plan only. The default commits. */
  readonly dryRun?: boolean;
  readonly signal?: AbortSignal;
}

const DEFAULT_HOLDER = 'agent:local';
const REPOSITORY = /^[^\s/]+\/[^\s/]+$/;

/** A 64-bit FNV-1a over the canonical action, as 16 hex characters. */
export function actionKey(action: Action): string {
  const parts: string[] =
    action.kind === 'send'
      ? ['send', action.service, action.conversationId, action.message, action.whenBusy ?? 'queue']
      : action.kind === 'start'
        ? ['start', action.service, action.repository ?? '-', action.message]
        : action.kind === 'delegate'
          ? [
              'delegate',
              action.service,
              action.title ?? '-',
              action.repository ?? '-',
              action.isolation ?? '-',
              action.policy ?? 'auto',
              action.task,
            ]
          : ['read', action.service, action.verb, action.conversationId ?? '-'];
  const text = parts.map((part) => `${part.length}:${part}`).join('|');
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** UTF-8 bytes without a Node or DOM global, so the count is the same everywhere. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function capabilityFor(action: Action): BridgeCapability {
  if (action.kind === 'send') return 'send';
  if (action.kind === 'start' || action.kind === 'delegate') return 'start';
  return action.capability ?? (action.verb === 'status' ? 'status' : 'read');
}

function iso(at: number): string {
  return new Date(at).toISOString();
}

function contextOf(action: Action): ActionContext {
  return action.kind === 'read' ? {} : (action.context ?? {});
}

function permissionFor(action: Action): string {
  return action.kind === 'start' || action.kind === 'delegate' ? 'lane:spawn' : 'lane:send';
}

interface PathDecision {
  readonly path: DelegatePath;
  readonly mayFallBack: boolean;
  readonly ok: boolean;
  readonly code?: PlanRefusalCode;
  readonly reason: string;
}

/**
 * Which path a delegation would take, decided from what the adapter declares and
 * nothing else. `auto` prefers a native child and says whether it may fall back,
 * because a fallback needs the pool's two capabilities as well.
 */
function delegatePathFor(action: DelegateAction, bridge: Bridge): PathDecision {
  const policy = action.policy ?? 'auto';
  const native = bridge.subagents === 'native';
  const pool = bridge.capabilities.start && bridge.capabilities.send;
  if (policy === 'native') {
    return native
      ? { path: 'native', mayFallBack: false, ok: true, reason: `${bridge.name} launches a native child` }
      : {
          path: 'native',
          mayFallBack: false,
          ok: false,
          code: 'E_SUBAGENTS',
          reason: `${bridge.name} declares subagents "${bridge.subagents}", so policy "native" has no child to launch`,
        };
  }
  if (policy === 'pool') {
    return pool
      ? { path: 'pool', mayFallBack: false, ok: true, reason: `${bridge.name} runs the child as its own conversation` }
      : {
          path: 'pool',
          mayFallBack: false,
          ok: false,
          code: 'E_CAPABILITY',
          reason: `${bridge.name} cannot run a pooled child: it needs both "start" and "send"`,
        };
  }
  if (native) {
    return {
      path: 'native',
      mayFallBack: pool,
      ok: true,
      reason: `${bridge.name} launches a native child${pool ? ', with a pooled fallback' : ''}`,
    };
  }
  if (pool) {
    return { path: 'pool', mayFallBack: false, ok: true, reason: `${bridge.name} runs the child as its own conversation` };
  }
  return {
    path: 'pool',
    mayFallBack: false,
    ok: false,
    code: 'E_SUBAGENTS',
    reason: `${bridge.name} can neither launch a child nor start a conversation`,
  };
}

export function estimateOf(action: Action, traveller?: TravellerPacket): PlanEstimate {
  const message = action.kind === 'read' ? '' : action.kind === 'delegate' ? action.task : action.message;
  const bytes = traveller
    ? utf8Bytes(message) + utf8Bytes(JSON.stringify(traveller.slots))
    : utf8Bytes(message);
  const writes = action.kind !== 'read';
  return {
    steps: writes ? 1 : 0,
    bytes,
    messages: writes ? 1 : 0,
    opensConversation: action.kind === 'start' || action.kind === 'delegate',
    changes: writes,
  };
}

interface Walked {
  readonly checkpoints: PlanCheckpoint[];
  readonly grant: PlanGrant;
  readonly traveller: Plan['traveller'];
}

/**
 * The checkpoints, in the one order plan and commit both use. A refusal stops
 * the walk, because a later check may depend on an earlier one passing.
 *
 * The grant and the traveller block are returned rather than recomputed: a
 * broker-backed gate may count what it is asked, and a packet past its bounds
 * must not be graded twice (the second grading would throw out of the plan).
 */
function walk(action: Action, deps: ActionDeps, now: number): Walked {
  const checkpoints: PlanCheckpoint[] = [];
  const context = contextOf(action);
  const capability = capabilityFor(action);
  let grant: PlanGrant = {
    capability,
    verdict: 'unknown',
    reason: 'not reached: an earlier checkpoint refused',
  };
  let traveller: Plan['traveller'] = null;
  const done = (): Walked => ({ checkpoints, grant, traveller });

  const pass = (id: CheckpointId, reason: string): void => {
    checkpoints.push({ id, verdict: 'pass', reason });
  };
  const skip = (id: CheckpointId, reason: string): void => {
    checkpoints.push({ id, verdict: 'skip', reason });
  };
  const refuse = (
    id: CheckpointId,
    code: PlanRefusalCode,
    reason: string,
    cause?: string,
  ): void => {
    checkpoints.push({ id, verdict: 'refuse', code, reason, ...(cause ? { cause } : {}) });
  };

  // input: what the action itself must carry
  if (action.kind === 'send') {
    if (action.conversationId.trim() === '') {
      refuse('input', 'E_PLAN_INPUT', 'a send needs a conversation id');
      return done();
    }
    if (action.message.trim() === '') {
      refuse('input', 'E_PLAN_INPUT', 'a send needs message text');
      return done();
    }
    pass('input', `one message to ${action.conversationId}`);
  } else if (action.kind === 'start') {
    if (action.message.trim() === '') {
      refuse('input', 'E_PLAN_INPUT', 'a start needs message text');
      return done();
    }
    if (action.repository !== undefined && action.repository !== '' && !REPOSITORY.test(action.repository)) {
      refuse('input', 'E_PLAN_INPUT', `a repository is owner/name, got ${JSON.stringify(action.repository)}`);
      return done();
    }
    pass(
      'input',
      action.repository ? `one conversation in ${action.repository}` : 'one conversation with no repository',
    );
  } else if (action.kind === 'delegate') {
    if (action.task.trim() === '') {
      refuse('input', 'E_PLAN_INPUT', 'a delegation needs a task');
      return done();
    }
    if (action.repository !== undefined && action.repository !== '' && !REPOSITORY.test(action.repository)) {
      refuse('input', 'E_PLAN_INPUT', `a repository is owner/name, got ${JSON.stringify(action.repository)}`);
      return done();
    }
    pass(
      'input',
      action.title ? `one child titled ${JSON.stringify(action.title)}` : 'one child with no title to reuse',
    );
  } else {
    pass(
      'input',
      action.conversationId ? `${action.verb} of ${action.conversationId}` : `${action.verb}, which changes nothing`,
    );
  }

  // service: known and implemented
  if (!deps.bridge.implemented) {
    refuse('service', 'E_SERVICE_UNIMPLEMENTED', `${deps.bridge.name} is a declared slot: no capability, no endpoint`);
    return done();
  }
  pass('service', `${deps.bridge.name} is implemented`);

  // capability: declared by the adapter, or - for a child - by its path
  const path = action.kind === 'delegate' ? delegatePathFor(action, deps.bridge) : undefined;
  if (path) {
    if (!path.ok) {
      refuse('capability', path.code ?? 'E_CAPABILITY', path.reason);
      return done();
    }
    pass('capability', path.reason);
  } else if (!deps.bridge.capabilities[capability]) {
    refuse(
      'capability',
      'E_CAPABILITY',
      `${deps.bridge.name} does not declare the "${capability}" capability, so nothing would be sent`,
    );
    return done();
  } else {
    pass('capability', `${deps.bridge.name} declares "${capability}"`);
  }

  // grant: the gate's verdict, without a key leaving it
  // The gate is asked only for a capability the adapter declared: an
  // undeclared call never reaches the thing that holds the key.
  if (deps.bridge.capabilities[capability]) {
    grant = grantFor(action, deps, capability);
    if (grant.verdict === 'refuse') {
      refuse('grant', 'E_KEY', grant.reason ?? PLAN_REFUSALS.E_KEY);
      return done();
    }
    if (grant.verdict === 'unknown') skip('grant', grant.reason ?? 'no gate was supplied');
    else pass('grant', grant.reason ?? `the key would come from ${grant.source ?? 'the gate'}`);
  }

  // traveller: shape, policy and bounds, graded by the traveller module itself
  if (!context.traveller) {
    skip('traveller', 'no traveller on this action');
  } else {
    try {
      const estimate = estimateOf(action, context.traveller);
      const policy = checkTravellerBounds(context.traveller, estimate.steps, estimate.bytes, now);
      traveller = {
        label: describeTraveller(context.traveller, context.lease),
        maxSteps: policy.maxSteps,
        maxBytes: policy.maxBytes,
      };
      pass(
        'traveller',
        `${describeTraveller(context.traveller, context.lease)} carries ${estimate.bytes} bytes in ${estimate.steps} step, inside ${policy.maxSteps}/${policy.maxBytes}`,
      );
    } catch (error) {
      if (!(error instanceof TravellerError)) throw error;
      refuse('traveller', 'E_TRAVELLER', error.message, error.code);
      return done();
    }
  }

  // lease: the one-holder rule, asked without taking the lease
  if (!context.traveller) {
    skip('lease', 'no traveller, so no lease to hold');
  } else {
    try {
      const lease = claimTraveller(context.lease, {
        packet: context.traveller,
        holder: context.holder ?? DEFAULT_HOLDER,
        now,
      });
      pass('lease', `the lease would go to ${lease.holder} until ${iso(lease.expiresAt)}`);
    } catch (error) {
      if (!(error instanceof BridgeError)) throw error;
      refuse('lease', 'E_LEASE', error.message, error.code);
      return done();
    }
  }

  // lane: the role chain and the permission
  if (!context.tree || !context.lane || !context.roleId) {
    skip('lane', 'no lane, role or tree on this action');
  } else {
    const policy = context.lanePolicy ?? DENY_ALL;
    const roles = layeredRoles(context.tree, context.roleId);
    const permission = permissionFor(action);
    if (!laneAllows(policy, permission, roles)) {
      refuse(
        'lane',
        'E_LANE',
        `${permission} is not granted to ${roles.length === 0 ? 'no role' : roles.join(', ')} in ${describeLanePath(context.lane)}`,
      );
      return done();
    }
    pass('lane', `${permission} is granted to ${roles.join(', ')}`);
  }

  // pool: the four layers, all at once
  if (!context.tree || !context.lane) {
    skip('pool', 'no lane on this action');
  } else if (path && path.path === 'native' && !path.mayFallBack) {
    skip('pool', 'a native child is not a pooled one');
  } else {
    const decision = poolAdmits({
      tree: context.tree,
      lane: context.lane,
      ...(context.roleId ? { roleId: context.roleId } : {}),
      ...(context.lanePolicy ? { policy: context.lanePolicy } : {}),
      permission: permissionFor(action),
      ...(context.repository ? { repository: context.repository } : {}),
      ...(context.busy !== undefined ? { busy: context.busy } : {}),
    });
    if (!decision.ok) {
      refuse('pool', 'E_POOL', decision.reason, decision.code);
      return done();
    }
    pass('pool', `admitted by ${decision.lane} as ${decision.roles.join(', ')}`);
  }

  // budget: what the action would cost against the ceiling
  if (!context.budget) {
    skip('budget', 'no budget on this action');
  } else {
    const budget = context.budget;
    const unit = budget.unit ?? 'steps';
    const steps = estimateOf(action, context.traveller).steps;
    if (!Number.isFinite(budget.limit) || budget.limit <= 0) {
      refuse('budget', 'E_BUDGET_INVALID', `a budget limit must be a positive number of ${unit}, got ${budget.limit}`);
      return done();
    }
    if (!Number.isFinite(budget.spent) || budget.spent < 0 || budget.spent > budget.limit) {
      refuse(
        'budget',
        'E_BUDGET_INVALID',
        `a spent amount must be between 0 and the ${budget.limit}-${unit} limit, got ${budget.spent}`,
      );
      return done();
    }
    const cost = budget.spent + steps;
    if (cost > budget.limit) {
      refuse(
        'budget',
        'E_BUDGET',
        `${steps} more ${unit} would reach ${cost}, past the ${budget.limit}-${unit} limit (${budget.limit - budget.spent} left)`,
      );
      return done();
    }
    pass('budget', `${steps} ${unit} would leave ${budget.limit - cost} of ${budget.limit}`);
  }

  return done();
}

function grantFor(action: Action, deps: ActionDeps, capability: BridgeCapability): PlanGrant {
  if (!deps.gate) {
    return { capability, verdict: 'unknown', reason: 'no gate was supplied, so the key is not planned' };
  }
  const gate = deps.gate;
  if (gate.planFor) {
    const verdict = gate.planFor(deps.bridge.name, capability, deps.bridge.capabilities);
    return {
      capability,
      verdict: verdict.ok ? 'pass' : 'refuse',
      ...(verdict.source ? { source: verdict.source } : {}),
      ...(verdict.envVar ? { envVar: verdict.envVar } : {}),
      ...(verdict.reason ? { reason: verdict.reason } : {}),
    };
  }
  if (gate.hasKey(deps.bridge.name)) {
    return { capability, verdict: 'pass', source: 'gate', reason: 'the gate holds a key for this service' };
  }
  return {
    capability,
    verdict: 'refuse',
    reason: `no key for ${deps.bridge.name}: the gate has none, and the adapter cannot ask for one`,
  };
}

function receiptStarted(receipt: Receipt): boolean {
  if (typeof receipt.started === 'boolean') return receipt.started;
  if (receipt.outcome !== 'sent') return false;
  const result = receipt.result as SendResult | undefined;
  if (result) {
    if (typeof result.started === 'boolean') return result.started;
    if (result.resumed === false) return false;
    if (result.delivery === 'queued' || result.delivery === 'injected') return false;
  }
  return true;
}

/** A good-faith try is a send that was recorded without a turn, or a transport miss. */
function isGoodFaithReceipt(receipt: Receipt): boolean {
  if (receipt.outcome === 'sent' && !receiptStarted(receipt)) return true;
  if (receipt.outcome === 'failed' && receipt.tryCase === 'transport_miss') return true;
  if (receipt.outcome === 'failed' && receipt.tryCase === undefined) {
    const code = receipt.error?.code;
    return code === 'network' || code === 'rate_limit' || (code === 'http' && receipt.error?.message !== undefined);
  }
  return false;
}

/** Transport or server faults ride QoS; a typed refusal is not a network miss. */
function sendFailureCase(error: unknown): 'transport_miss' | 'typed_refusal' {
  if (error instanceof RateLimitError) return 'transport_miss';
  if (error instanceof BridgeError) {
    if (error.code === 'network') return 'transport_miss';
    if (error.code === 'http' && (error.status === undefined || error.status === 429 || error.status >= 500)) {
      return 'transport_miss';
    }
  }
  return 'typed_refusal';
}

/** The QoS answer for one failed try: `retry-after` first, otherwise backoff. */
function retryDelayFor(error: unknown, tryNumber: number): number {
  const maxDelayMs = 30_000;
  if (error instanceof RateLimitError && error.retryAfterMs !== undefined) {
    return Math.min(Math.max(0, error.retryAfterMs), maxDelayMs);
  }
  return calculateDelay(tryNumber - 1, 250, maxDelayMs, 2, false);
}

function summariseTry(receipt: Receipt): string {
  const label = receipt.tryCase ?? 'unknown';
  if (receipt.outcome === 'sent') {
    return `try ${String(receipt.try ?? '?')}: recorded without a turn`;
  }
  const status = receipt.error?.code ? ` ${receipt.error.code}` : '';
  const detail = receipt.error?.message ? ` (${receipt.error.message})` : '';
  return `try ${String(receipt.try ?? '?')}: ${label}${status}${detail}`;
}

async function laneReport(bridge: Bridge, id: string): Promise<string> {
  if (!bridge.capabilities.status) return 'state not readable';
  try {
    const state = await bridge.status(id);
    const label = state.running === true ? 'running' : state.running === false ? 'finished' : 'unknown';
    const parts = [`status: ${state.status} (${label})`, `sandbox: ${state.sandbox ?? 'unknown'}`];
    if (state.idle === true) parts.push('idle: yes, resumable: yes');
    else if (state.idle === false) parts.push('idle: no');
    return parts.join(' | ');
  } catch (error) {
    return `state could not be read (${error instanceof Error ? error.message : String(error)})`;
  }
}

function costOf(action: Action, context: ActionContext): PlanCost | null {
  if (!context.budget) return null;
  const steps = estimateOf(action, context.traveller).steps;
  const unit = context.budget.unit ?? 'steps';
  const spent = Number.isFinite(context.budget.spent) ? context.budget.spent : 0;
  const limit = Number.isFinite(context.budget.limit) ? context.budget.limit : 0;
  return {
    unit,
    estimated: steps,
    limit,
    spent,
    remaining: Math.max(0, limit - spent),
    verdict: spent + steps > limit ? 'exceeded' : 'within',
  };
}

export interface Actions {
  plan(action: Action): Plan;
  run(action: Action, options?: RunOptions): Promise<RunResult>;
  readonly ledger: ReceiptLedger;
}

export function createActions(deps: ActionDeps): Actions {
  const ledger = deps.ledger ?? createMemoryLedger();
  const now = deps.now ?? (() => Date.now());
  const clock = deps.clock ?? systemClock;
  /** One commit per key at a time: two callers of one action share the call. */
  const inflight = new Map<string, Promise<RunResult>>();

  const plan = (action: Action): Plan => {
    const at = now();
    const context = contextOf(action);
    const walked = walk(action, deps, at);
    const checkpoints = walked.checkpoints;
    const refused = checkpoints.find((checkpoint) => checkpoint.verdict === 'refuse');
    return {
      action: action.kind,
      service: action.service,
      target:
        action.kind === 'send'
          ? { conversationId: action.conversationId }
          : action.kind === 'start'
            ? { repository: action.repository ?? null }
            : action.kind === 'delegate'
              ? { child: { title: action.title ?? null, repository: action.repository ?? null } }
              : { verb: action.verb },
      would: {
        message:
          action.kind === 'read' ? null : action.kind === 'delegate' ? action.task : action.message,
        whenBusy: action.kind === 'send' ? (action.whenBusy ?? 'queue') : null,
        repository:
          action.kind === 'start' || action.kind === 'delegate'
            ? (action.repository ?? null)
            : (context.repository ?? null),
        child:
          action.kind === 'delegate'
            ? (() => {
                const path = delegatePathFor(action, deps.bridge);
                if (!path.ok) return null;
                return {
                  title: action.title ?? null,
                  repository: action.repository ?? null,
                  isolation: action.isolation ?? null,
                  policy: action.policy ?? 'auto',
                  path: path.path,
                  mayFallBack: path.mayFallBack,
                  reuse: 'unknown until the pool reads its titles' as const,
                };
              })()
            : null,
      },
      traveller: walked.traveller,
      grant: walked.grant,
      checkpoints,
      verdict: refused ? 'refuse' : 'pass',
      refusal: refused
        ? {
            code: refused.code ?? 'E_PLAN_INPUT',
            checkpoint: refused.id,
            reason: refused.reason,
            ...(refused.cause ? { cause: refused.cause } : {}),
          }
        : null,
      cost: costOf(action, context),
      estimate: estimateOf(action, context.traveller),
      idempotencyKey: actionKey(action),
      at: iso(at),
      dryRun: true,
    };
  };

  const receiptFor = (
    action: Action,
    planned: Plan,
    outcome: ReceiptOutcome,
    startedAt: number,
    extra: {
      delivery?: DeliveryOutcome;
      conversationId?: string;
      error?: { code: string; message: string };
      replayable?: boolean;
      result?: unknown;
      try?: number;
      tryCase?: TryCase;
      started?: boolean;
    } = {},
  ): Receipt => ({
    id: `${action.service}:${planned.idempotencyKey}:${outcome}`,
    idempotencyKey: planned.idempotencyKey,
    action: action.kind,
    service: action.service,
    target: planned.target,
    verdict: planned.verdict,
    refusal: planned.refusal,
    traveller: planned.traveller?.label ?? null,
    grant: planned.grant,
    outcome,
    ...extra,
    at: iso(now()),
    durationMs: Math.max(0, now() - startedAt),
  });

  const execute = async (
    action: Action,
    signal: AbortSignal | undefined,
    goodFaith: readonly Receipt[] = [],
  ): Promise<RunResult> => {
    // A good-faith resend is exempt from the budget gate. Key, capability and
    // lane checks still apply: a typed refusal is never retried.
    let effective: Action = action;
    if (action.kind === 'send' && goodFaith.length > 0 && action.context?.budget) {
      const { budget: _budget, ...context } = action.context;
      effective = { ...action, context };
    }
    // Plan again, from the action: the plan is not a token, and the world may
    // have moved since the caller last looked.
    const planned = plan(effective);
    const startedAt = now();
    if (planned.verdict === 'refuse') {
      const receipt = receiptFor(effective, planned, 'refused', startedAt);
      await ledger.append(receipt);
      return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
    }
    if (signal?.aborted) {
      const receipt = receiptFor(action, planned, 'cancelled', startedAt, {
        error: { code: 'E_ABORTED', message: PLAN_REFUSALS.E_ABORTED },
      });
      await ledger.append(receipt);
      return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
    }

    if (action.kind === 'read') {
      throw new UsageError(`a ${action.kind} changes nothing, so there is nothing to commit`);
    }

    if (action.kind === 'delegate') {
      const delegator =
        deps.delegator ??
        createDelegator(deps.bridge, deps.clock ? { clock: deps.clock } : {});
      const input: DelegateInput = {
        task: action.task,
        ...(action.title ? { title: action.title } : {}),
        ...(action.repository ? { repository: action.repository } : {}),
        ...(action.isolation ? { isolation: action.isolation } : {}),
        ...(action.policy ? { policy: action.policy } : {}),
        ...(action.parentId ? { parentId: action.parentId } : {}),
      };
      try {
        const handle = await delegator.delegate(input);
        const receipt = receiptFor(action, planned, 'delegated', startedAt, {
          conversationId: handle.conversationId,
          replayable: false,
          result: {
            path: handle.path,
            service: handle.service,
            conversationId: handle.conversationId,
            ...(action.title ? { title: action.title } : {}),
          },
        });
        await ledger.append(receipt);
        return { plan: planned, dryRun: false, committed: true, reused: false, receipt, result: handle };
      } catch (error) {
        if (!(error instanceof BridgeError)) throw error;
        const receipt = receiptFor(action, planned, signal?.aborted ? 'cancelled' : 'failed', startedAt, {
          error: { code: error.code, message: error.message },
          replayable: false,
        });
        await ledger.append(receipt);
        return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
      }
    }

    try {
      if (action.kind === 'send') {
        const history: string[] = goodFaith.map(summariseTry);
        let tryNumber = goodFaith.length + 1;
        for (;;) {
          try {
            const result = await deps.bridge.send(action.conversationId, action.message, {
              whenBusy: action.whenBusy ?? 'queue',
            });
            if (result.delivery === 'refused') {
              // A typed refusal is not a network miss: record it and stop.
              const receipt = receiptFor(effective, planned, 'refused', startedAt, {
                delivery: result.delivery,
                conversationId: result.id,
                result,
                try: tryNumber,
                tryCase: 'typed_refusal',
                error: { code: 'E_DELIVERY_REFUSED', message: result.reason ?? 'the service refused the send' },
              });
              await ledger.append(receipt);
              return { plan: planned, dryRun: false, committed: false, reused: false, receipt, result };
            }
            const started =
              typeof result.started === 'boolean'
                ? result.started
                : result.resumed === true || result.delivery === 'delivered';
            const tryCase: TryCase = started ? 'started' : 'recorded_not_started';
            const receipt = receiptFor(effective, planned, 'sent', startedAt, {
              delivery: result.delivery,
              conversationId: result.id,
              result,
              try: tryNumber,
              tryCase,
              started,
            });
            await ledger.append(receipt);
            return { plan: planned, dryRun: false, committed: true, reused: false, receipt, result };
          } catch (error) {
            if (!(error instanceof BridgeError)) throw error;
            const tryCase = sendFailureCase(error);
            if (tryCase === 'transport_miss' && tryNumber < MAX_GOOD_FAITH_TRIES) {
              const failed = receiptFor(effective, planned, 'failed', startedAt, {
                try: tryNumber,
                tryCase,
                error: { code: error.code, message: error.message },
              });
              await ledger.append(failed);
              history.push(summariseTry(failed));
              await clock.sleep(retryDelayFor(error, tryNumber));
              tryNumber += 1;
              continue;
            }
            const state = await laneReport(deps.bridge, action.conversationId);
            const failed = receiptFor(effective, planned, 'failed', startedAt, {
              try: tryNumber,
              tryCase,
              error: { code: error.code, message: error.message },
            });
            history.push(summariseTry(failed));
            const message =
              tryCase === 'transport_miss'
                ? `3 good-faith tries did not start a turn on ${action.conversationId}: ${history.join('; ')}; lane state: ${state}`
                : `typed refusal, not retried, for ${action.conversationId}: ${history.join('; ')}; lane state: ${state}`;
            const receipt = receiptFor(effective, planned, 'failed', startedAt, {
              try: tryNumber,
              tryCase,
              error: { code: error.code, message },
            });
            await ledger.append(receipt);
            return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
          }
        }
      }
      if (action.kind === 'start') {
        const result = await deps.bridge.start({
          ...(action.repository ? { repository: action.repository } : {}),
          message: action.message,
        });
        const receipt = receiptFor(effective, planned, 'started', startedAt, {
          conversationId: result.id,
          result,
        });
        await ledger.append(receipt);
        return { plan: planned, dryRun: false, committed: true, reused: false, receipt, result };
      }
      throw new UsageError('this action has no commit path');
    } catch (error) {
      if (!(error instanceof BridgeError)) throw error;
      const receipt = receiptFor(effective, planned, signal?.aborted ? 'cancelled' : 'failed', startedAt, {
        error: { code: error.code, message: error.message },
      });
      await ledger.append(receipt);
      return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
    }
  };

  return {
    plan,
    ledger,
    async run(action, options = {}) {
      const planned = plan(action);
      if (options.dryRun) {
        return { plan: planned, dryRun: true, committed: false, reused: false };
      }
      const rows = (await ledger.list()).filter(
        (row) => row.idempotencyKey === planned.idempotencyKey && row.action === action.kind,
      );
      const startedRow = rows.find(
        (row) => row.outcome === 'started' || (row.outcome === 'sent' && receiptStarted(row)),
      );
      if (startedRow && startedRow.replayable !== false) {
        return {
          plan: planned,
          dryRun: false,
          committed: false,
          reused: true,
          receipt: startedRow,
          ...(startedRow.result !== undefined ? { result: startedRow.result } : {}),
        };
      }
      const goodFaith = rows.filter(isGoodFaithReceipt);
      if (action.kind === 'send' && goodFaith.length >= MAX_GOOD_FAITH_TRIES) {
        const state = await laneReport(deps.bridge, action.conversationId);
        const message = `3 good-faith tries did not start a turn on ${action.conversationId}: ${goodFaith
          .map(summariseTry)
          .join('; ')}; lane state: ${state}`;
        const receipt = receiptFor(action, planned, 'refused', now(), {
          try: goodFaith.length + 1,
          tryCase: 'typed_refusal',
          error: { code: 'E_GOOD_FAITH', message },
        });
        await ledger.append(receipt);
        return { plan: planned, dryRun: false, committed: false, reused: false, receipt };
      }
      const pending = inflight.get(planned.idempotencyKey);
      if (pending) return pending;
      const running = execute(action, options.signal, goodFaith);
      inflight.set(planned.idempotencyKey, running);
      try {
        return await running;
      } finally {
        inflight.delete(planned.idempotencyKey);
      }
    },
  };
}

export function createMemoryLedger(): ReceiptLedger {
  const rows: Receipt[] = [];
  return {
    append(receipt) {
      rows.push(receipt);
    },
    find(key) {
      // Only a completed action that started is replayable; a failure and a
      // recorded send with no turn must stay retryable.
      return rows.find(
        (row) =>
          row.idempotencyKey === key &&
          (row.outcome === 'started' || (row.outcome === 'sent' && receiptStarted(row))),
      );
    },
    list() {
      return [...rows];
    },
  };
}

/**
 * A JSON-lines receipt log, one line per commit, appended and never rewritten.
 *
 * One instance per path, for the same reason the cursor store has one: two
 * writers over one file with two caches is the classic lost update.
 *
 * The append happens after the provider call. A crash between the call and the
 * append loses the row, so a retry can send twice: the ledger records what it
 * saw, and cannot invent what it did not.
 */
const fileLedgers = new Map<string, ReceiptLedger>();

export function createFileLedger(file: string): ReceiptLedger {
  const resolved = path.resolve(file);
  const existing = fileLedgers.get(resolved);
  if (existing) return existing;

  let cache: Receipt[] | undefined;
  const read = (): Receipt[] => {
    if (cache) return cache;
    cache = [];
    if (!fs.existsSync(resolved)) return cache;
    const text = fs.readFileSync(resolved, 'utf8');
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (
          parsed &&
          typeof parsed === 'object' &&
          typeof (parsed as { idempotencyKey?: unknown }).idempotencyKey === 'string'
        ) {
          cache.push(parsed as Receipt);
        }
      } catch {
        // A torn last line from a crash mid-append is skipped, not fatal.
      }
    }
    return cache;
  };

  const ledger: ReceiptLedger = {
    append(receipt) {
      const rows = read();
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.appendFileSync(resolved, `${JSON.stringify(receipt)}\n`);
      rows.push(receipt);
    },
    find(key) {
      return read().find(
        (entry) =>
          entry.idempotencyKey === key &&
          (entry.outcome === 'started' || (entry.outcome === 'sent' && receiptStarted(entry))),
      );
    },
    list() {
      return read();
    },
  };
  fileLedgers.set(resolved, ledger);
  return ledger;
}
