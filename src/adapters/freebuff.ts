/**
 * Freebuff adapter slot.
 *
 * Not implemented yet: no verified public API contract is recorded here. Key
 * lookup already uses `BRIDGESTRUCT_FREEBUFF_KEY` or `"freebuff"` in keys.json.
 * To implement: replace the body with real endpoints and add tests, like
 * `src/adapters/openhands.ts`. This is the only file that should change.
 */
import { createUnimplementedBridge } from '../unimplemented.ts';
import type { AdapterContext, Bridge } from '../types.ts';

export const FREEBUFF_NAME = 'freebuff';

export function createFreebuffBridge(ctx: AdapterContext): Bridge {
  return createUnimplementedBridge(
    {
      name: FREEBUFF_NAME,
      note: 'No verified Freebuff API contract is recorded in Bridgestruct yet.',
    },
    ctx,
  );
}
