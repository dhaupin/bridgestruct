/**
 * The router: one bridge's new messages forwarded into another bridge.
 *
 * A route is a pair of endpoints, so any two services wire together in either
 * direction through the one `Bridge` interface — including a slot that is not
 * implemented yet, which simply refuses the `send` it did not declare.
 *
 * The busy policy is the router's own rule, not the adapter's: a route that
 * carries a task (anything that starts or continues work) uses `queue`, because
 * a task must not be lost and must not land in the middle of the turn it is
 * about. Only a route that carries an amendment to work already running uses
 * `inject`, and only while the text is short enough to be one; a long text is a
 * new instruction, so it is queued.
 *
 * The loop guard has three parts:
 *
 * - **Roles.** Only agent output is forwarded by default. A forwarded message
 *   arrives as a user message, so it cannot bounce straight back.
 * - **Seen ids.** A source message is forwarded once per process.
 * - **Sent text.** Text this router already delivered is not delivered again
 *   (the memory is bounded), which stops an A -> B -> A echo even when both
 *   routes allow user messages.
 */
import { CapabilityError } from '../types.ts';
import type {
  Bridge,
  BridgeCapability,
  BridgeMessage,
  BusyPolicy,
  DeliveryMode,
  MessageKind,
  MessageStore,
  Outbox,
  Subscription,
} from '../types.ts';
import { createMemoryCursorStore } from './cursor-store.ts';
import { isRetryableDeliveryError } from './delivery.ts';
import { createMemoryQueue } from './queue-store.ts';
import type { DeliveryQueue, QueuedDelivery } from './queue-store.ts';

import { startPoller } from './subscribe.ts';

export interface RouteEndpoint {
  readonly service: string;
  readonly conversationId: string;
}

/**
 * What a route carries, which is what decides the busy policy.
 *
 * - `task`: something that starts or continues work. Forwarded with `queue`.
 * - `amendment`: a small correction to work already running. Forwarded with
 *   `inject` while the text is at most `maxAmendmentChars`, queued above it.
 */
export type RouteIntent = 'task' | 'amendment';

export interface Route {
  readonly name?: string;
  readonly from: RouteEndpoint;
  readonly to: RouteEndpoint;
  /** Roles to forward. Default `['assistant', 'agent']`. */
  readonly roles?: readonly string[];
  /** Kinds to forward. Default `['message', 'final']`. */
  readonly kinds?: readonly MessageKind[];
  /** What this route carries. Default `task`. */
  readonly intent?: RouteIntent;
}

export interface RouterOptions {
  readonly bridges: Record<string, Bridge>;
  readonly store?: MessageStore;
  readonly outbox?: Outbox;
  readonly intervalMs?: number;
  readonly onError?: (error: Error) => void;
  /** Messages read per pass. Default 100. */
  readonly limit?: number;
  /**
   * The longest text still treated as an amendment on an `amendment` route.
   * Default 280 characters: past that it is a new instruction, so it is queued
   * rather than injected into a turn it may not belong to.
   */
  readonly maxAmendmentChars?: number;
  /**
   * Where a message waits when the destination will not take it yet. Default:
   * in memory, which dies with the process; pass `createFileQueue(...)` to keep
   * it across a restart.
   */
  readonly queue?: DeliveryQueue;
}

export interface Router {
  /** One pass: retry what is parked, then forward what arrived since the stored cursor. */
  forwardOnce(route: Route): Promise<BridgeMessage[]>;
  /** What is still waiting for its destination, oldest first. */
  pending(route?: Route): readonly QueuedDelivery[];
  /** Poll and forward. The first pass only records a baseline, it sends nothing. */
  start(
    route: Route,
    options?: { intervalMs?: number; signal?: AbortSignal; onError?: (error: Error) => void },
  ): Promise<Subscription>;
  close(): Promise<void>;
}

const DEFAULT_ROLES: readonly string[] = ['assistant', 'agent'];
const DEFAULT_KINDS: readonly MessageKind[] = ['message', 'final'];
const DEFAULT_MAX_AMENDMENT_CHARS = 280;

/**
 * The router's rule, in one function so a test can hold it: a task queues, a
 * short amendment injects, and a long one on an amendment route falls back to
 * queue rather than pretending to be small.
 */
export function busyPolicyFor(
  intent: RouteIntent = 'task',
  text: string,
  maxAmendmentChars = DEFAULT_MAX_AMENDMENT_CHARS,
  mode: DeliveryMode = 'midstream',
): BusyPolicy {
  if (intent !== 'amendment') return 'queue';
  // A bridge that declared it cannot inject is never asked to: asking would
  // throw on every pass and the message would never land.
  if (mode !== 'midstream') return 'queue';
  return text.length <= maxAmendmentChars ? 'inject' : 'queue';
}

function normalise(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function routeKey(route: Route): string {
  return `route:${route.from.service}:${route.from.conversationId}->${route.to.service}:${route.to.conversationId}`;
}

function requireCapability(bridge: Bridge, capability: BridgeCapability): void {
  if (!bridge.capabilities[capability]) {
    throw new CapabilityError(
      `${bridge.name} does not declare the "${capability}" capability, so the route cannot use it`,
    );
  }
}

export function createRouter(options: RouterOptions): Router {
  const store = options.store ?? createMemoryCursorStore();
  const queue = options.queue ?? createMemoryQueue();
  const limit = options.limit ?? 100;
  const maxAmendmentChars = options.maxAmendmentChars ?? DEFAULT_MAX_AMENDMENT_CHARS;
  const seen = new Set<string>();
  const sentTexts = new Set<string>();
  const textLimit = 1000;

  const rememberText = (text: string): void => {
    const key = normalise(text);
    sentTexts.add(key);
    if (sentTexts.size > textLimit) {
      const oldest = sentTexts.values().next().value;
      if (oldest !== undefined) sentTexts.delete(oldest);
    }
  };
  const subscriptions: Subscription[] = [];

  /**
   * Park one message that could not be delivered. The id is the route plus the
   * source message, so a re-read after a crash replaces the entry instead of
   * adding a second copy of it.
   */
  const park = (key: string, route: Route, message: BridgeMessage, reason: string): void => {
    const id = `${key}|${message.id}`;
    const existing = queue.entries().find((entry) => entry.id === id);
    queue.add({
      id,
      route: key,
      to: { service: route.to.service, conversationId: route.to.conversationId },
      text: message.text,
      sourceMessageId: message.id,
      queuedAt: existing?.queuedAt ?? new Date().toISOString(),
      attempts: (existing?.attempts ?? 0) + 1,
      lastError: reason,
    });
  };

  const bridge = (service: string): Bridge => {
    const found = options.bridges[service];
    if (!found) {
      throw new CapabilityError(`no bridge named "${service}" in this router`);
    }
    return found;
  };

  const forwardable = (message: BridgeMessage, route: Route): boolean => {
    const roles = route.roles ?? DEFAULT_ROLES;
    const kinds = route.kinds ?? DEFAULT_KINDS;
    return roles.includes(message.role) && kinds.includes(message.kind) && message.text.trim() !== '';
  };

  async function forwardOnce(route: Route): Promise<BridgeMessage[]> {
    const from = bridge(route.from.service);
    const to = bridge(route.to.service);
    requireCapability(from, 'read');
    requireCapability(to, 'send');

    const key = routeKey(route);
    const sent: BridgeMessage[] = [];

    // Retry first, so a message that waited keeps its place ahead of anything
    // that arrived while it was waiting.
    for (const entry of queue.entries()) {
      if (entry.route !== key) continue;
      try {
        const result = await to.send(entry.to.conversationId, entry.text, { whenBusy: 'queue' });
        if (result.delivery === 'refused') {
          queue.add({ ...entry, attempts: entry.attempts + 1, lastError: result.reason ?? 'refused' });
          continue;
        }
        queue.remove(entry.id);
        rememberText(entry.text);
        sent.push(result.message);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        // Parked either way: a permanent failure still must not vanish, but a
        // human has to hear about it, because retrying will not fix it.
        queue.add({ ...entry, attempts: entry.attempts + 1, lastError: reason });
        if (!isRetryableDeliveryError(err)) {
          options.onError?.(err instanceof Error ? err : new Error(reason));
        }
      }
    }

    const cursor = await store.get(key);
    const read = await from.read(route.from.conversationId, { cursor, limit });

    for (const message of read.messages) {
      if (!forwardable(message, route)) continue;
      const sourceKey = `${message.service}:${message.conversationId}:${message.id}`;
      if (seen.has(sourceKey)) continue;

      const textKey = normalise(message.text);
      if (sentTexts.has(textKey) || options.outbox?.hasText(to.name, message.text)) {
        seen.add(sourceKey);
        continue;
      }

      const whenBusy = busyPolicyFor(route.intent, message.text, maxAmendmentChars, to.delivery);
      let result;
      try {
        result = await to.send(route.to.conversationId, message.text, { whenBusy });
      } catch (err) {
        if (!isRetryableDeliveryError(err)) throw err;
        seen.add(sourceKey);
        park(key, route, message, err instanceof Error ? err.message : String(err));
        continue;
      }
      seen.add(sourceKey);
      if (result.delivery === 'refused') {
        park(key, route, message, result.reason ?? 'refused');
        continue;
      }
      rememberText(message.text);
      sent.push(result.message);
    }

    if (read.cursor) await store.set(key, read.cursor);
    return sent;
  }

  return {
    forwardOnce,

    pending(route) {
      const entries = queue.entries();
      return route ? entries.filter((entry) => entry.route === routeKey(route)) : entries;
    },

    async start(route, startOptions) {
      const key = routeKey(route);
      // A first run establishes a baseline: history is not replayed into the
      // destination just because the router was started.
      if ((await store.get(key)) === undefined) {
        const from = bridge(route.from.service);
        requireCapability(from, 'read');
        const baseline = await from.read(route.from.conversationId, { limit: 1 });
        if (baseline.cursor) await store.set(key, baseline.cursor);
      }

      const subscription = startPoller({
        storeKey: key,
        store,
        intervalMs: startOptions?.intervalMs ?? options.intervalMs ?? 5000,
        signal: startOptions?.signal,
        onError: startOptions?.onError ?? options.onError,
        poll: async () => {
          await forwardOnce(route);
          return { messages: [] };
        },
        emit: () => {},
      });
      subscriptions.push(subscription);
      return subscription;
    },

    async close() {
      await Promise.all(subscriptions.map((subscription) => subscription.close()));
      subscriptions.length = 0;
    },
  };
}
