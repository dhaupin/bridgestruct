/**
 * The router: one bridge's new messages forwarded into another bridge.
 *
 * A route is a pair of endpoints, so any two services wire together in either
 * direction through the one `Bridge` interface — including a slot that is not
 * implemented yet, which simply refuses the `send` it did not declare.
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
  MessageKind,
  MessageStore,
  Outbox,
  Subscription,
} from '../types.ts';
import { createMemoryCursorStore } from './cursor-store.ts';

import { startPoller } from './subscribe.ts';

export interface RouteEndpoint {
  readonly service: string;
  readonly conversationId: string;
}

export interface Route {
  readonly name?: string;
  readonly from: RouteEndpoint;
  readonly to: RouteEndpoint;
  /** Roles to forward. Default `['assistant', 'agent']`. */
  readonly roles?: readonly string[];
  /** Kinds to forward. Default `['message', 'final']`. */
  readonly kinds?: readonly MessageKind[];
}

export interface RouterOptions {
  readonly bridges: Record<string, Bridge>;
  readonly store?: MessageStore;
  readonly outbox?: Outbox;
  readonly intervalMs?: number;
  readonly onError?: (error: Error) => void;
  /** Messages read per pass. Default 100. */
  readonly limit?: number;
}

export interface Router {
  /** One pass: forward what arrived since the stored cursor. */
  forwardOnce(route: Route): Promise<BridgeMessage[]>;
  /** Poll and forward. The first pass only records a baseline, it sends nothing. */
  start(
    route: Route,
    options?: { intervalMs?: number; signal?: AbortSignal; onError?: (error: Error) => void },
  ): Promise<Subscription>;
  close(): Promise<void>;
}

const DEFAULT_ROLES: readonly string[] = ['assistant', 'agent'];
const DEFAULT_KINDS: readonly MessageKind[] = ['message', 'final'];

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
  const limit = options.limit ?? 100;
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
    const cursor = await store.get(key);
    const read = await from.read(route.from.conversationId, { cursor, limit });

    const sent: BridgeMessage[] = [];
    for (const message of read.messages) {
      if (!forwardable(message, route)) continue;
      const sourceKey = `${message.service}:${message.conversationId}:${message.id}`;
      if (seen.has(sourceKey)) continue;

      const textKey = normalise(message.text);
      if (sentTexts.has(textKey) || options.outbox?.hasText(to.name, message.text)) {
        seen.add(sourceKey);
        continue;
      }

      const result = await to.send(route.to.conversationId, message.text);
      seen.add(sourceKey);
      rememberText(message.text);
      sent.push(result.message);
    }

    if (read.cursor) await store.set(key, read.cursor);
    return sent;
  }

  return {
    forwardOnce,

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
