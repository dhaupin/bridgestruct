/**
 * Bridge registry. A service is selected by name. To add a service: write one
 * adapter file under `src/adapters/` and add its factory to REGISTRY below.
 */
import { createFreebuffBridge } from './adapters/freebuff.ts';
import { createKiloCloudBridge } from './adapters/kilo-cloud.ts';
import { createOpenHandsBridge } from './adapters/openhands.ts';
import { createVantBridge } from './adapters/vant.ts';
import { defaultContext } from './context.ts';
import { lookupKey } from './keys.ts';
import { BridgeError } from './types.ts';
import type { AdapterContext, Bridge, BridgeFactory } from './types.ts';

// The one line per service.
const REGISTRY: readonly BridgeFactory[] = [
  createOpenHandsBridge,
  createFreebuffBridge,
  createVantBridge,
  createKiloCloudBridge,
];

function contextOf(ctx?: Partial<AdapterContext>): AdapterContext {
  return defaultContext(ctx);
}

/** Names of every registered service. */
export function listBridgeNames(): string[] {
  return REGISTRY.map((factory) => factory(contextOf({ key: 'probe' })).name);
}

/** Select a bridge by service name, for example `openhands`. */
export function getBridge(name: string, ctx?: Partial<AdapterContext>): Bridge {
  const context = contextOf(ctx);
  const wanted = name.trim().toLowerCase();
  const bridges = REGISTRY.map((factory) => factory(context));
  const found = bridges.find((bridge) => bridge.name.toLowerCase() === wanted);
  if (!found) {
    throw new BridgeError(
      `unknown service "${name}". Known services: ${bridges.map((bridge) => bridge.name).join(', ')}`,
      'unknown_service',
    );
  }
  return found;
}

/** True when a key is available for this service (env var or keys.json). */
export function isBridgeConfigured(name: string, ctx?: Partial<AdapterContext>): boolean {
  const context = contextOf(ctx);
  if (typeof context.key === 'string' && context.key.trim() !== '') return true;
  try {
    return (
      lookupKey(name, {
        env: context.env,
        homedir: context.homedir,
        platform: context.platform,
        appData: context.appData,
        configDir: context.configDir,
        warn: context.warn,
      }) !== undefined
    );
  } catch {
    // A broken config file is reported when the bridge is used, not as "not configured".
    return true;
  }
}

/** Every registered service that has a key, so a caller can loop over them. */
export function configuredBridges(ctx?: Partial<AdapterContext>): Bridge[] {
  const context = contextOf(ctx);
  return REGISTRY.map((factory) => factory(context)).filter((bridge) =>
    isBridgeConfigured(bridge.name, context),
  );
}
