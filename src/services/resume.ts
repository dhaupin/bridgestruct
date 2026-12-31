/**
 * The resume wait. A stopped agent with a live sandbox comes back when it gets a
 * message, but the service's status only flips after a probe or two, so a send
 * that returned immediately would look like a failure to a caller.
 *
 * The wait is bounded by `RESUME_TIMEOUT_MS` (180 s by default, because a resume
 * takes one to two minutes) and it reads through the injected clock, so a test
 * runs it without real time passing.
 */
import type { Clock, ConversationState } from '../types.ts';

export interface ResumeWaitOptions {
  /** Read the conversation state now. */
  readonly probe: () => Promise<ConversationState>;
  /** The ceiling. `0` returns at once with `waited: false`. */
  readonly timeoutMs: number;
  /** How long to wait between probes. */
  readonly pollMs: number;
  readonly clock: Clock;
}

export interface ResumeOutcome {
  /** `true` when the agent was running again inside the timeout. */
  readonly resumed: boolean;
  /** `true` when a probe was made at all. */
  readonly waited: boolean;
  readonly waitedMs: number;
  /** The last state read, when a probe succeeded. */
  readonly state?: ConversationState;
  /** The last probe error, when every probe failed. */
  readonly error?: Error;
}

function terminal(state: ConversationState): boolean {
  return state.running === false && state.resumable !== true;
}

export interface IdleWaitOptions {
  /** Read the conversation state now. */
  readonly probe: () => Promise<ConversationState>;
  /** The ceiling. `0` returns at once without waiting. */
  readonly timeoutMs: number;
  /** How long to wait between probes. */
  readonly pollMs: number;
  readonly clock: Clock;
}

export interface IdleWaitOutcome {
  /** `true` when the lane became idle and resumable inside the timeout. */
  readonly idle: boolean;
  readonly waited: boolean;
  readonly waitedMs: number;
  /** The last state read, when a probe succeeded. */
  readonly state?: ConversationState;
  /** The last probe error, when every probe failed. */
  readonly error?: Error;
}

/** Wait until a running lane ends its turn and becomes idle and resumable. */
export async function waitForIdle(options: IdleWaitOptions): Promise<IdleWaitOutcome> {
  const { clock } = options;
  if (options.timeoutMs <= 0) return { idle: false, waited: false, waitedMs: 0 };

  const started = clock.now();
  const deadline = started + options.timeoutMs;
  let last: ConversationState | undefined;
  let lastError: Error | undefined;

  while (clock.now() < deadline) {
    const remaining = deadline - clock.now();
    await clock.sleep(Math.min(Math.max(1, options.pollMs), remaining));
    if (clock.now() > deadline) break;
    try {
      const state = await options.probe();
      last = state;
      lastError = undefined;
      if (state.idle === true) {
        return { idle: true, waited: true, waitedMs: clock.now() - started, state };
      }
      // A gone or failed lane will not become idle; stop waiting at once.
      if (terminal(state)) break;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const outcome: {
    idle: boolean;
    waited: boolean;
    waitedMs: number;
    state?: ConversationState;
    error?: Error;
  } = { idle: false, waited: true, waitedMs: Math.max(0, clock.now() - started) };
  if (last) outcome.state = last;
  if (lastError) outcome.error = lastError;
  return outcome;
}

export async function waitForResume(options: ResumeWaitOptions): Promise<ResumeOutcome> {
  const { clock } = options;
  if (options.timeoutMs <= 0) return { resumed: false, waited: false, waitedMs: 0 };

  const started = clock.now();
  const deadline = started + options.timeoutMs;
  let last: ConversationState | undefined;
  let lastError: Error | undefined;

  while (clock.now() < deadline) {
    const remaining = deadline - clock.now();
    await clock.sleep(Math.min(Math.max(1, options.pollMs), remaining));
    if (clock.now() > deadline) break;
    try {
      const state = await options.probe();
      last = state;
      lastError = undefined;
      if (state.running === true) {
        return { resumed: true, waited: true, waitedMs: clock.now() - started, state };
      }
      // A finished or failed conversation is not coming back; waiting out the
      // clock would only delay the answer.
      if (terminal(state)) break;
    } catch (err) {
      // The message is already accepted, so a failed probe is not a failed
      // send: remember it and keep asking until the deadline.
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const outcome: {
    resumed: boolean;
    waited: boolean;
    waitedMs: number;
    state?: ConversationState;
    error?: Error;
  } = { resumed: false, waited: true, waitedMs: Math.max(0, clock.now() - started) };
  if (last) outcome.state = last;
  if (lastError) outcome.error = lastError;
  return outcome;
}
