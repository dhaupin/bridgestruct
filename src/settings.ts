/**
 * Settings, over `@creadev.org/config`.
 *
 * The component reads `BRIDGESTRUCT_<NAME>` from the process environment. The
 * injected `env` is checked first so a test or an embedder never has to touch
 * `process.env`, and so a bridge built with an explicit context reads that
 * context.
 */
import { createConfig } from '@creadev.org/config';
import { BridgeError } from './types.ts';
import type { AdapterContext } from './types.ts';

const PREFIX = 'BRIDGESTRUCT';

export interface Settings {
  text(name: string, fallback: string): string;
  int(name: string, fallback: number, min: number, max: number): number;
  bool(name: string, fallback: boolean): boolean;
  list(name: string): string[];
}

/**
 * The per-endpoint timing block, one set per service.
 *
 * `BRIDGESTRUCT_<SERVICE>_<NAME>` wins; the process-wide `BRIDGESTRUCT_<NAME>`
 * is the fallback; the constant is the default. The defaults are what the code
 * did before the block existed, so nothing changes for an existing install.
 */
export interface EndpointSettings {
  /** Event poll interval, `_POLL_MS`. Default 5000. */
  readonly pollMs: number;
  /** Backoff ceiling, `_POLL_MAX_MS`. Default 60000. */
  readonly pollMaxMs: number;
  /** State probe while idle, `_HEARTBEAT_MS`. Default 300000; 0 turns it off. */
  readonly heartbeatMs: number;
  /** How long a quiet conversation stays live before it is idle, `_IDLE_AFTER_MS`. Default 600000. */
  readonly idleAfterMs: number;
  /** How long `send` waits for a resume, `_RESUME_TIMEOUT_MS`. Default 180000; 0 turns the wait off. */
  readonly resumeTimeoutMs: number;
  /** How often `send` probes while it waits, `_RESUME_POLL_MS`. Default 5000. */
  readonly resumePollMs: number;
}

export const ENDPOINT_DEFAULTS: EndpointSettings = {
  pollMs: 5_000,
  pollMaxMs: 60_000,
  heartbeatMs: 300_000,
  idleAfterMs: 600_000,
  resumeTimeoutMs: 180_000,
  resumePollMs: 5_000,
};

/** `kilo-cloud` reads `BRIDGESTRUCT_KILO_CLOUD_*`. */
export function servicePrefix(service: string): string {
  return service.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

export function endpointSettings(settings: Settings, service: string): EndpointSettings {
  const prefix = servicePrefix(service);
  const read = (
    name: string,
    fallback: number,
    min: number,
    max: number,
    globalNames: readonly string[] = [name],
  ): number => {
    const own = settings.int(`${prefix}_${name}`, Number.NaN, min, max);
    if (Number.isFinite(own)) return own;
    for (const globalName of globalNames) {
      const value = settings.int(globalName, Number.NaN, min, max);
      if (Number.isFinite(value)) return value;
    }
    return fallback;
  };
  return {
    // The two shipped globals keep their names: a tree that already sets
    // BRIDGESTRUCT_POLL_INTERVAL_MS does not have to change.
    pollMs: read('POLL_MS', ENDPOINT_DEFAULTS.pollMs, 50, 600_000, ['POLL_INTERVAL_MS', 'POLL_MS']),
    pollMaxMs: read(
      'POLL_MAX_MS',
      ENDPOINT_DEFAULTS.pollMaxMs,
      100,
      3_600_000,
      ['POLL_MAX_INTERVAL_MS', 'POLL_MAX_MS'],
    ),
    heartbeatMs: read('HEARTBEAT_MS', ENDPOINT_DEFAULTS.heartbeatMs, 0, 3_600_000),
    idleAfterMs: read('IDLE_AFTER_MS', ENDPOINT_DEFAULTS.idleAfterMs, 0, 86_400_000),
    resumeTimeoutMs: read('RESUME_TIMEOUT_MS', ENDPOINT_DEFAULTS.resumeTimeoutMs, 0, 3_600_000),
    resumePollMs: read('RESUME_POLL_MS', ENDPOINT_DEFAULTS.resumePollMs, 50, 600_000),
  };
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
      if (value === undefined) return fallback;
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) {
        throw new BridgeError(
          `${PREFIX}_${name} must be a number between ${min} and ${max} (got "${value}")`,
          'config',
        );
      }
      const whole = Math.trunc(parsed);
      if (whole < min || whole > max) {
        throw new BridgeError(
          `${PREFIX}_${name} must be between ${min} and ${max} (got ${whole})`,
          'config',
        );
      }
      return whole;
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
