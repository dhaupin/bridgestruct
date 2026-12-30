/**
 * The inbound seam: where a service that pushes would be plugged in.
 *
 * No service pushes today. OpenHands is read by polling (`Bridge.inbound` is
 * `poll`), so the only receiver that exists is the poller in `subscribe.ts`.
 * This module defines the shape a webhook receiver would take and a registry to
 * hold one, and it invents no endpoint: `createWebhookReceiver` takes the
 * caller's `verify` and `parse`, because a receiver is a decision about a
 * service's signature scheme, not something this library can guess.
 */
import { UnsupportedError } from '../types.ts';

export type InboundTransport = 'poll' | 'webhook';

export interface InboundRequest {
  readonly headers: Record<string, string>;
  readonly body: string;
}

export interface InboundDelivery {
  readonly service: string;
  readonly conversationId: string;
  readonly deliveryId?: string;
  readonly payload: unknown;
}

export interface InboundReceiver {
  readonly service: string;
  readonly transport: InboundTransport;
  /** Does the request come from the service? A signature check belongs here. */
  verify(request: InboundRequest): boolean;
  parse(request: InboundRequest): readonly InboundDelivery[];
}

export interface InboundRegistry {
  register(receiver: InboundReceiver): void;
  get(service: string): InboundReceiver | undefined;
  /** Which services have a receiver, and how it receives. */
  describe(): readonly { service: string; transport: InboundTransport }[];
  handle(service: string, request: InboundRequest): readonly InboundDelivery[];
}

export function createInboundRegistry(): InboundRegistry {
  const receivers = new Map<string, InboundReceiver>();

  return {
    register(receiver) {
      receivers.set(receiver.service.toLowerCase(), receiver);
    },
    get(service) {
      return receivers.get(service.toLowerCase());
    },
    describe() {
      return [...receivers.values()].map(({ service, transport }) => ({ service, transport }));
    },
    handle(service, request) {
      const receiver = receivers.get(service.toLowerCase());
      if (!receiver) {
        throw new UnsupportedError(
          `${service} has no inbound receiver. Only OpenHands receives today, by polling (see Bridge.subscribe).`,
        );
      }
      if (!receiver.verify(request)) {
        throw new UnsupportedError(`${service} rejected the delivery: verification failed`);
      }
      return receiver.parse(request);
    },
  };
}

export interface WebhookReceiverSpec {
  readonly service: string;
  readonly verify: (request: InboundRequest) => boolean;
  readonly parse: (request: InboundRequest) => readonly InboundDelivery[];
}

/** A webhook receiver over a caller-supplied verifier and parser. */
export function createWebhookReceiver(spec: WebhookReceiverSpec): InboundReceiver {
  return {
    service: spec.service,
    transport: 'webhook',
    verify: spec.verify,
    parse: spec.parse,
  };
}
