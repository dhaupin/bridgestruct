import { envVarFor } from '../keys.ts';
import { UnsupportedError } from '../types.ts';
import type { AdapterContext, Bridge, BridgeCapabilities } from '../types.ts';

const NONE: BridgeCapabilities = {
  list: false,
  read: false,
  send: false,
  start: false,
  status: false,
};

export interface UnimplementedSpec {
  readonly name: string;
  /** Why the slot is empty, in one sentence. */
  readonly note: string;
}

/**
 * A declared but empty adapter slot. It keeps the config shape (key name,
 * registry entry) visible without inventing any endpoint, and because it
 * declares no capability the gate never releases its key.
 */
export function createUnimplementedBridge(
  spec: UnimplementedSpec,
  _ctx: AdapterContext,
): Bridge {
  const message = `${spec.name} is not implemented yet. ${spec.note} Key name: ${envVarFor(spec.name)}.`;
  const fail = (): never => {
    throw new UnsupportedError(message);
  };
  return {
    name: spec.name,
    implemented: false,
    capabilities: NONE,
    inbound: 'none',
    // No contract is verified, so the slot claims no delivery behaviour.
    delivery: 'none',
    subagents: 'none',
    list: async () => fail(),
    read: async () => fail(),
    send: async () => fail(),
    start: async () => fail(),
    status: async () => fail(),
    subscribe: async () => fail(),
  };
}
