/**
 * The busy policy, in one place. An adapter translates payloads; it should not
 * each decide what `inject` means when the service cannot inject.
 *
 * The caller chooses the policy, and the refusal is loud. A service that queues
 * mid-turn messages never silently queues an `inject`: it names itself and says
 * what to use instead. That is the whole point of the split, because a silent
 * queue is indistinguishable from a delivered message to a caller that asked
 * for one and got the other.
 */
import { BridgeError, CapabilityError, RateLimitError } from '../types.ts';
import type { BusyPolicy, DeliveryMode, DeliveryOutcome } from '../types.ts';

export const DEFAULT_BUSY_POLICY: BusyPolicy = 'queue';

/** The four words a refusal can use, so the message reads the same everywhere. */
const MODE_WORDS: Record<DeliveryMode, string> = {
  midstream: 'delivers mid-turn messages into the running turn',
  queued: 'queues mid-turn messages until the turn ends',
  none: 'has no verified delivery contract',
};

/**
 * Refuse an `inject` the service cannot honour, before any network call. The
 * message names the service and the alternative, because the caller's next move
 * depends on both.
 */
export function assertInjectable(service: string, mode: DeliveryMode): void {
  if (mode === 'midstream') return;
  throw new CapabilityError(
    `${service} cannot inject into a running turn: it ${MODE_WORDS[mode]}. Use whenBusy: 'queue' (the default), which waits for the turn to end.`,
  );
}

/**
 * What a post right now means. `busy` is the agent mid-turn, read from the
 * service's own state before the post.
 */
export function outcomeFor(
  policy: BusyPolicy,
  busy: boolean,
  mode: DeliveryMode = 'midstream',
): DeliveryOutcome {
  if (!busy) return 'delivered';
  if (policy === 'inject') return mode === 'midstream' ? 'injected' : 'refused';
  if (policy === 'queue') return 'queued';
  return 'refused';
}

/** Why a send was refused without posting, phrased for the caller. */
export function refusalReason(service: string, mode: DeliveryMode): string {
  return `${service} is mid-turn and whenBusy is 'error', so nothing was sent; it ${MODE_WORDS[mode]}`;
}

/** What a caller is told when it sends into a running turn. */
export const MIDSTREAM_WARNING =
  'the lane is running, so this midstream delivery may be recorded without starting a turn; check the lane state and send again if it stays idle';

/**
 * A failure worth parking instead of dropping. A rate limit, a dropped
 * connection and a 5xx may all succeed later; a capability or usage error never
 * will, so retrying it forever would only hide the mistake.
 */
export function isRetryableDeliveryError(error: unknown): boolean {
  if (error instanceof RateLimitError) return true;
  if (error instanceof BridgeError) {
    if (error.code === 'network') return true;
    if (error.code === 'http') return error.status === undefined || error.status === 429 || error.status >= 500;
  }
  return false;
}
