/**
 * Settings, over `@creadev.org/config`.
 *
 * The component reads `BRIDGESTRUCT_<NAME>` from the process environment. The
 * injected `env` is checked first so a test or an embedder never has to touch
 * `process.env`, and so a bridge built with an explicit context reads that
 * context.
 */
import { createConfig } from '@creadev.org/config';
import type { AdapterContext } from './types.ts';

const PREFIX = 'BRIDGESTRUCT';

export interface Settings {
  text(name: string, fallback: string): string;
  int(name: string, fallback: number, min: number, max: number): number;
  bool(name: string, fallback: boolean): boolean;
  list(name: string): string[];
}

export function createSettings(ctx: Pick<AdapterContext, 'env'>): Settings {
  const config = createConfig({ prefix: PREFIX });

  const raw = (name: string): string | undefined => {
    const injected = ctx.env[`${PREFIX}_${name}`];
    if (typeof injected === 'string' && injected.trim() !== '') return injected.trim();
    const fromConfig = config.get<string>(name);
    return typeof fromConfig === 'string' && fromConfig.trim() !== '' ? fromConfig.trim() : undefined;
  };

  return {
    text(name, fallback) {
      return raw(name) ?? fallback;
    },
    int(name, fallback, min, max) {
      const value = raw(name);
      const parsed = value === undefined ? Number.NaN : Number(value);
      if (!Number.isFinite(parsed)) return fallback;
      return Math.min(max, Math.max(min, Math.trunc(parsed)));
    },
    bool(name, fallback) {
      const value = raw(name)?.toLowerCase();
      if (value === undefined) return fallback;
      if (['1', 'true', 'yes', 'on'].includes(value)) return true;
      if (['0', 'false', 'no', 'off'].includes(value)) return false;
      return fallback;
    },
    list(name) {
      const value = raw(name);
      if (value === undefined) return [];
      return value
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry !== '');
    },
  };
}
