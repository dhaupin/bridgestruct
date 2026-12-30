/**
 * The real clock. Everything that waits (`send`'s resume, the poller's sleep)
 * reads time through an injected `Clock`, so a test drives the wait instead of
 * sleeping through it.
 */
import type { Clock } from './types.ts';

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
};
