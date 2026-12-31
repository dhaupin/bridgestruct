/**
 * The capability gate. A bridge declares what it can do, and its key is only
 * released for a call it declared. An empty adapter slot declares nothing, so
 * its key is never read, let alone sent.
 *
 * This is the seam pipestruct plugs into: `keyFor` is the one place a key is
 * handed out, so a broker-backed gate can hold the credential, run the policy
 * and return a key (or a refusal) without any adapter changing.
 */
import { configFilePath, envVarFor, lookupKey } from './keys.ts';
import { CapabilityError, MissingKeyError } from './types.ts';
import type { AdapterContext, CapabilityGate } from './types.ts';

export type KeyGateOptions = Pick<
  AdapterContext,
  'env' | 'homedir' | 'platform' | 'appData' | 'configDir' | 'warn' | 'key'
>;

export function createKeyGate(options: KeyGateOptions): CapabilityGate {
  const lookup = {
    env: options.env,
    homedir: options.homedir,
    platform: options.platform,
    appData: options.appData,
    configDir: options.configDir,
    warn: options.warn,
  };

  return {
    keyFor(service, capability, declared) {
      if (!declared[capability]) {
        throw new CapabilityError(
          `${service} does not declare the "${capability}" capability, so its key is not released for it`,
        );
      }
      if (typeof options.key === 'string' && options.key.trim() !== '') return options.key.trim();
      const found = lookupKey(service, lookup);
      if (!found) {
        throw new MissingKeyError(
          `no key for ${service}: set ${envVarFor(service)} or add "${service}" to ${configFilePath(lookup)}`,
        );
      }
      return found.key;
    },
    hasKey(service) {
      if (typeof options.key === 'string' && options.key.trim() !== '') return true;
      try {
        return lookupKey(service, lookup) !== undefined;
      } catch {
        // A broken config file is reported when the bridge is used.
        return true;
      }
    },
    /**
     * The verdict a dry run reads. It names the source and the env var, never
     * the key, and a broken config file is a refusal here rather than a throw:
     * a plan reports, it does not crash.
     */
    planFor(service, capability, declared) {
      if (!declared[capability]) {
        return {
          ok: false,
          reason: `${service} does not declare the "${capability}" capability, so its key is not released for it`,
        };
      }
      if (typeof options.key === 'string' && options.key.trim() !== '') {
        return { ok: true, source: 'override' };
      }
      try {
        const found = lookupKey(service, lookup);
        if (found) return { ok: true, source: found.source };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : `the key config for ${service} could not be read`,
        };
      }
      return {
        ok: false,
        envVar: envVarFor(service),
        reason: `no key for ${service}: set ${envVarFor(service)} or add "${service}" to ${configFilePath(lookup)}`,
      };
    },
  };
}
