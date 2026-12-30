/**
 * The polling loop. It lives in `services/` because it holds state across
 * events and schedules: an adapter may not own a timer.
 *
 * Four rules it keeps:
 *
 * 1. **No timer outlives `close()`.** The pending sleep is cleared, the loop
 *    checks the flag before every poll, and `close()` waits for the in-flight
 *    poll to settle.
 * 2. **A failure backs off, it does not stop the loop.** The interval grows by
 *    the factor up to the ceiling and resets after a good poll.
 * 3. **A message is delivered once.** Ids are remembered in a bounded set, so a
 *    page that overlaps the last one cannot repeat a message.
 * 4. **A quiet conversation is still watched.** Once nothing has arrived for
 *    `idleAfterMs`, the loop probes the state every `heartbeatMs`, so an agent
 *    that stops between messages is visible without a message to prove it.
 */
import type { BridgeMessage, Clock, MessageStore, SubscribeOptions, Subscription } from '../types.ts';

export interface PollResult {
  readonly messages: readonly BridgeMessage[];
  /** The cursor to resume from. Persisted only when it changes. */
  readonly cursor?: string;
}

/** The timers the loop uses. A test injects its own and counts what is left. */
export interface PollerTimers {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemTimers: PollerTimers = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * The poller's timers over an injected clock: time comes from the clock, the
 * timer itself is the real one. A test passes its own `PollerTimers` instead
 * and can then prove nothing is left pending after `close()`.
 */
export function timersFromClock(clock: Clock): PollerTimers {
  return {
    now: () => clock.now(),
    setTimeout: systemTimers.setTimeout,
    clearTimeout: systemTimers.clearTimeout,
  };
}

export interface PollerOptions extends SubscribeOptions {
  readonly storeKey: string;
  readonly store: MessageStore;
  readonly poll: (cursor: string | undefined) => Promise<PollResult>;
  readonly emit: (message: BridgeMessage) => void;
  /** How many delivered ids to remember. Default 1000. */
  readonly seenLimit?: number;
  /** The state probe. Runs once the conversation has been quiet for `idleAfterMs`. */
  readonly heartbeat?: () => Promise<void>;
  readonly timers?: PollerTimers;
}

export function startPoller(options: PollerOptions): Subscription {
  const intervalMs = options.intervalMs ?? 5000;
  const maxIntervalMs = options.maxIntervalMs ?? 60_000;
  const backoffFactor = options.backoffFactor ?? 2;
  const seenLimit = options.seenLimit ?? 1000;
  const heartbeatMs = options.heartbeatMs ?? 0;
  const idleAfterMs = options.idleAfterMs ?? 0;
  const timers = options.timers ?? systemTimers;
  const seen = new Set<string>();

  let closed = false;
  let timer: unknown;
  let wake: (() => void) | undefined;

  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = timers.setTimeout(() => {
        timer = undefined;
        wake = undefined;
        resolve();
      }, ms);
    });

  const stop = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) {
      timers.clearTimeout(timer);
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
    let lastActivity = timers.now();
    let lastHeartbeatAt: number | undefined;

    while (!closed) {
      try {
        const result = await options.poll(cursor);
        let delivered = 0;
        for (const message of result.messages) {
          if (seen.has(message.id)) continue;
          remember(message.id);
          options.emit(message);
          delivered += 1;
        }
        if (result.cursor && result.cursor !== cursor) {
          cursor = result.cursor;
          await options.store.set(options.storeKey, cursor);
        }
        if (delivered > 0) lastActivity = timers.now();
        interval = intervalMs;
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        interval = Math.min(maxIntervalMs, Math.max(1, interval) * backoffFactor);
      }
      if (closed) break;
      await sleep(interval);
      if (closed) break;
      if (heartbeatMs > 0 && options.heartbeat) {
        const now = timers.now();
        // The first probe waits for the conversation to go quiet; after that the
        // heartbeat's own cadence carries it.
        const due =
          lastHeartbeatAt === undefined
            ? now - lastActivity >= Math.max(idleAfterMs, heartbeatMs)
            : now - lastHeartbeatAt >= heartbeatMs;
        if (due) {
          try {
            await options.heartbeat();
          } catch (err) {
            options.onError?.(err instanceof Error ? err : new Error(String(err)));
          }
          lastHeartbeatAt = timers.now();
        }
      }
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
