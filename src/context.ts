import os from 'node:os';
import type { AdapterContext } from './types.ts';

export function defaultWarn(message: string): void {
  process.stderr.write(`bridgestruct: warning: ${message}\n`);
}

export function defaultContext(partial: Partial<AdapterContext> = {}): AdapterContext {
  return {
    env: partial.env ?? process.env,
    fetch: partial.fetch ?? globalThis.fetch,
    homedir: partial.homedir ?? os.homedir(),
    platform: partial.platform ?? os.platform(),
    appData: partial.appData,
    configDir: partial.configDir,
    warn: partial.warn ?? defaultWarn,
    key: partial.key,
  };
}
