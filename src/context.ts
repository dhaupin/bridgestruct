import os from 'node:os';
import { systemClock } from './clock.ts';
import { createKeyGate } from './gate.ts';
import { cursorFilePath } from './paths.ts';
import { createFileCursorStore } from './services/cursor-store.ts';
import { createOutbox } from './services/outbox.ts';
import type { AdapterContext, CapabilityGate, Clock, MessageStore, Outbox } from './types.ts';

export { systemClock };

export function defaultWarn(message: string): void {
  process.stderr.write(`bridgestruct: warning: ${message}\n`);
}

/**
 * The composition root for one context: the injected pieces are taken as
 * given, and the rest is built here so no adapter has to reach for a file or a
 * timer to get what it needs.
 */
export function defaultContext(partial: Partial<AdapterContext> = {}): AdapterContext {
  const base = {
    env: partial.env ?? process.env,
    fetch: partial.fetch ?? globalThis.fetch,
    homedir: partial.homedir ?? os.homedir(),
    platform: partial.platform ?? os.platform(),
    appData: partial.appData,
    configDir: partial.configDir,
    warn: partial.warn ?? defaultWarn,
    key: partial.key,
  };
  // A cursor that only lives in memory re-delivers the last page after a
  // restart, which is the one thing a poller must not do.
  const store: MessageStore = partial.store ?? createFileCursorStore(cursorFilePath(base));
  const outbox: Outbox = partial.outbox ?? createOutbox();
  const gate: CapabilityGate = partial.gate ?? createKeyGate(base);
  const clock: Clock = partial.clock ?? systemClock;
  return { ...base, store, outbox, gate, clock };
}
