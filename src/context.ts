import os from 'node:os';
import { createKeyGate } from './gate.ts';
import { createMemoryCursorStore } from './services/cursor-store.ts';
import { createOutbox } from './services/outbox.ts';
import type { AdapterContext, CapabilityGate, MessageStore, Outbox } from './types.ts';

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
  const store: MessageStore = partial.store ?? createMemoryCursorStore();
  const outbox: Outbox = partial.outbox ?? createOutbox();
  const gate: CapabilityGate = partial.gate ?? createKeyGate(base);
  return { ...base, store, outbox, gate };
}
