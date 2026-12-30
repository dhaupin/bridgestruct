/**
 * The outbox: what this process sent, in the normal message shape.
 *
 * `send` stores its message here before the call returns, so a router can ask
 * "did I already deliver this?" without a round trip. Bounded, because an
 * outbox in a long-running process is a leak with a friendly name.
 */
import type { BridgeMessage, Outbox } from '../types.ts';

function normalise(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function createOutbox(limit = 500): Outbox {
  const entries: BridgeMessage[] = [];
  const ids = new Set<string>();
  const texts = new Set<string>();

  return {
    append(message) {
      entries.push(message);
      ids.add(message.id);
      texts.add(`${message.service}|${normalise(message.text)}`);
      while (entries.length > limit) {
        const dropped = entries.shift();
        if (!dropped) break;
        ids.delete(dropped.id);
        texts.delete(`${dropped.service}|${normalise(dropped.text)}`);
      }
    },
    has(messageId) {
      return ids.has(messageId);
    },
    hasText(service, text) {
      return texts.has(`${service}|${normalise(text)}`);
    },
    list(service) {
      return service ? entries.filter((entry) => entry.service === service) : [...entries];
    },
    clear() {
      entries.length = 0;
      ids.clear();
      texts.clear();
    },
    get size() {
      return entries.length;
    },
  };
}
