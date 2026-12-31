/**
 * What a sandbox status string means.
 *
 * The adapter reports the service's own word in `ConversationState.sandbox`, so
 * anything that has to decide "can this conversation still run" reads it here
 * rather than keeping a second copy of the list.
 */

/** The box is still there, so a send can wake the agent. */
const LIVE = new Set(['running', 'alive', 'ready', 'active', 'starting', 'paused', 'resuming']);

/** The box is gone: nothing can be resumed, and a new conversation is the only way. */
const DEAD = new Set(['stopped', 'terminated', 'missing', 'dead', 'shutdown', 'error', 'failed']);

/** `true` alive, `false` gone, `undefined` when the service said neither. */
export function sandboxAlive(status: string | undefined): boolean | undefined {
  if (!status) return undefined;
  const value = status.toLowerCase();
  if (LIVE.has(value)) return true;
  if (DEAD.has(value)) return false;
  return undefined;
}

/** The sandbox is gone, which is a refusal rather than a "try again later". */
export function sandboxGone(status: string | undefined): boolean {
  return sandboxAlive(status) === false;
}
