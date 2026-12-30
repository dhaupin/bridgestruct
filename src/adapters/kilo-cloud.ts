/**
 * Kilo Cloud adapter slot.
 *
 * Not implemented yet: no verified public API contract is recorded here. Key
 * lookup already uses `BRIDGESTRUCT_KILO_CLOUD_KEY` or `"kilo-cloud"` in
 * keys.json. To implement: replace the body with real endpoints and add tests,
 * like `src/adapters/openhands.ts`. This is the only file that should change.
 */
import { createUnimplementedBridge } from '../unimplemented.ts';
import type { AdapterContext, Bridge } from '../types.ts';

export const KILO_CLOUD_NAME = 'kilo-cloud';

export function createKiloCloudBridge(ctx: AdapterContext): Bridge {
  return createUnimplementedBridge(
    {
      name: KILO_CLOUD_NAME,
      note: 'No verified Kilo Cloud API contract is recorded in Bridgestruct yet.',
    },
    ctx,
  );
}
