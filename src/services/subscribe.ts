/**
 * The polling loop. It lives in `services/` because it holds state across
 * events and schedules: an adapter may not own a timer.
 *
 * Three rules it keeps:
 *
 * 1. **No timer outlives `close()`.** The pending sleep is cleared, the loop
 *    checks the flag before every poll, and `close()` waits for the in-flight
 *    poll to settle.
 * 2. **A failure backs off, it does not stop the loop.** The interval grows by
 *    the factor up to the ceiling and resets after a good poll.
 * 3. **A message is delivered once.** Ids are remembered in a bounded set, so a
 *    page that overlaps the last one cannot repeat a message.
 */
import type { BridgeMessage, MessageStore, SubscribeOptions, Subscription } from '../types.ts';

export interface PollResult {
  readonly messages: readonly BridgeMessage[];
  /** The cursor to resume from. Persisted only when it changes. */
  readonly cursor?: string;
}

export interface PollerOptions extends SubscribeOptions {
  readonly storeKey: string;
  readonly store: MessageStore;
  readonly poll: (cursor: string | undefined) => Promise<PollResult>;
  readonly emit: (message: BridgeMessage) => void;
  /** How many delivered ids to remember. Default 1000. */
  readonly seenLimit?: number;
}

export function startPoller(options: PollerOptions): Subscription {
  const intervalMs = options.intervalMs ?? 5000;
  const maxIntervalMs = options.maxIntervalMs ?? 60_000;
  const backoffFactor = options.backoffFactor ?? 2;
  const seenLimit = options.seenLimit ?? 1000;
  const seen = new Set<string>();

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;

  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(() => {
        timer = undefined;
        wake = undefined;
        resolve();
      }, ms);
      timer.unref?.();
    });

  const stop = (): void => {
    if (closed) return;
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    const resume = wake;
    wake = undefined;
    resume?.();
  };

  options.signal?.addEventListener('abort', stop, { once: true });

  const remember = (id: string): void => {
    seen.add(id);
    if (seen.size > seenLimit) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
  };

  const loop = async (): Promise<void> => {
    let cursor = options.cursor ?? (await options.store.get(options.storeKey));
    let interval = intervalMs;

    while (!closed) {
      try {
        const result = await options.poll(cursor);
        for (const message of result.messages) {
          if (seen.has(message.id)) continue;
          remember(message.id);
          options.emit(message);
        }
        if (result.cursor && result.cursor !== cursor) {
          cursor = result.cursor;
          await options.store.set(options.storeKey, cursor);
        }
        interval = intervalMs;
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        interval = Math.min(maxIntervalMs, Math.max(1, interval) * backoffFactor);
      }
      if (closed) break;
      await sleep(interval);
    }
  };

  const running = loop();

  return {
    get closed() {
      return closed;
    },
    async close() {
      stop();
      await running.catch(() => {});
    },
  };
}
