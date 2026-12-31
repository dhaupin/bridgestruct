/**
 * Delegation: run one task in a child conversation.
 *
 * Two paths, one surface. `native` asks the service to launch the child, which
 * it can only do when it offers that to the key it gave us. `pool` runs the
 * child as an ordinary conversation through `findByTitle`, `send` and `start`,
 * so it works on any adapter that can do those. `auto` tries native first and
 * falls back to pool, keeping the same brief either way: a fallback that
 * rewrote the task would be a different task.
 */
import { systemClock } from '../clock.ts';
import type {
  Bridge,
  Clock,
  DelegateHandle,
  DelegateInput,
  DelegatePath,
  DelegatePolicy,
  DelegateResult,
  DelegateState,
  NativeLaunch,
} from '../types.ts';
import { BridgeError, CapabilityError, RateLimitError, UnsupportedError } from '../types.ts';
import { sandboxGone } from './sandbox.ts';

export interface DelegatorOptions {
  /** How often `result` re-reads the child. Default 5000 ms. */
  readonly pollMs?: number;
  /** How long `result` waits by default. Default 30 minutes. */
  readonly timeoutMs?: number;
  readonly clock?: Clock;
}

export interface Delegator {
  delegate(input: DelegateInput): Promise<DelegateHandle>;
}

const DEFAULT_POLL_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;

/**
 * A native attempt is worth retrying as a pooled child when the service said
 * "not for you" (no capability, a plan limit, a rate limit) rather than "your
 * request is wrong" (a 401, a bad id). Falling back on an auth error would hide
 * a broken key behind a second failure.
 */
export function isNativeFallback(error: unknown): boolean {
  if (error instanceof CapabilityError || error instanceof UnsupportedError) return true;
  if (error instanceof RateLimitError) return true;
  // Read the status off the shape as well as the class: an error that crossed a
  // package boundary is still the service's answer.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status === 402 || status === 403 || status === 429;
  return false;
}

function policyOf(input: DelegateInput): DelegatePolicy {
  return input.policy ?? 'auto';
}

function titleOf(input: DelegateInput): string | undefined {
  const title = input.title?.trim();
  return title ? title : undefined;
}

/** The state of a child, from one status read and one message read. */
function stateOf(running: boolean | null, answer: string | undefined): DelegateState {
  if (answer) return 'done';
  if (running === true) return 'running';
  if (running === false) return 'failed';
  return 'running';
}

export function createDelegator(bridge: Bridge, options: DelegatorOptions = {}): Delegator {
  const clock = options.clock ?? systemClock;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function handleFor(
    path: DelegatePath,
    conversationId: string,
    extra: {
      readonly fallbackReason?: string;
      readonly reused?: boolean;
      readonly title?: string;
      readonly url?: string;
    },
  ): DelegateHandle {
    const base = {
      path,
      service: bridge.name,
      conversationId,
      ...(extra.fallbackReason === undefined ? {} : { fallbackReason: extra.fallbackReason }),
      ...(extra.reused === undefined ? {} : { reused: extra.reused }),
      ...(extra.title === undefined ? {} : { title: extra.title }),
      ...(extra.url === undefined ? {} : { url: extra.url }),
    };

    async function status(): Promise<DelegateResult> {
      if (!bridge.capabilities.status) {
        throw new CapabilityError(
          `${bridge.name} cannot report a child's status: it declares no status capability`,
        );
      }
      const state = await bridge.status(conversationId);
      let answer: string | undefined;
      if (bridge.capabilities.read) {
        const read = await bridge.read(conversationId, { limit: 50 });
        answer = read.finalAnswer;
      }
      const resolved = stateOf(state.running, answer);
      return {
        ...base,
        state: resolved,
        ...(answer === undefined ? {} : { answer }),
        ...(resolved === 'failed'
          ? { reason: `the child finished without a final answer (status: ${state.status})` }
          : {}),
      };
    }

    return {
      path,
      service: bridge.name,
      conversationId,
      status,
      async result(waitOptions = {}) {
        const deadline = clock.now() + (waitOptions.waitMs ?? timeoutMs);
        for (;;) {
          const current = await status();
          if (current.state !== 'running') return current;
          if (clock.now() >= deadline) {
            return {
              ...current,
              reason: 'the child is still running; ask again or raise waitMs',
            };
          }
          await clock.sleep(pollMs);
        }
      },
      async cancel() {
        throw new UnsupportedError(
          `${bridge.name} has no verified stop for a conversation with this key, so the child cannot be cancelled from here. Stop it in the service's own UI, or let it finish.`,
        );
      },
    };
  }

  /** Run the child as its own conversation: reuse by title, else start one. */
  async function poolLaunch(input: DelegateInput, fallbackReason?: string): Promise<DelegateHandle> {
    const title = titleOf(input);
    const extra = fallbackReason === undefined ? {} : { fallbackReason };

    if (title !== undefined && bridge.findByTitle) {
      const found = await bridge.findByTitle(title);
      if (found) {
        if (!bridge.capabilities.status) {
          throw new CapabilityError(
            `${bridge.name} cannot check whether "${title}" can still run: it declares no status capability`,
          );
        }
        const state = await bridge.status(found.id);
        if (sandboxGone(state.sandbox)) {
          throw new BridgeError(
            `${bridge.name}: the conversation titled "${title}" (${found.id}) is archived (sandbox: ${state.sandbox}), so a task sent there would go nowhere. Pass a different title to start a new child.`,
            'sandbox_gone',
          );
        }
        if (!bridge.capabilities.send) {
          throw new CapabilityError(
            `${bridge.name} cannot send the brief to "${title}": it declares no send capability`,
          );
        }
        await bridge.send(found.id, input.task, { whenBusy: 'queue' });
        return handleFor('pool', found.id, {
          ...extra,
          reused: true,
          ...(found.title === undefined ? {} : { title: found.title }),
        });
      }
    }

    if (!bridge.capabilities.start) {
      throw new CapabilityError(
        `${bridge.name} cannot start a child conversation: it declares no start capability, and no conversation titled "${title ?? ''}" was found to reuse`,
      );
    }
    const started = await bridge.start({
      message: input.task,
      ...(input.repository === undefined ? {} : { repository: input.repository }),
    });
    return handleFor('pool', started.id, {
      ...extra,
      reused: false,
      ...(title === undefined ? {} : { title }),
    });
  }

  async function nativeLaunch(input: DelegateInput): Promise<DelegateHandle> {
    if (!bridge.launchChild) {
      throw new CapabilityError(
        `${bridge.name} declares no native child launch, so use policy 'pool' or 'auto'`,
      );
    }
    const launch: NativeLaunch = await bridge.launchChild(input);
    return handleFor('native', launch.conversationId, {
      ...(launch.title === undefined ? {} : { title: launch.title }),
      ...(launch.url === undefined ? {} : { url: launch.url }),
    });
  }

  return {
    async delegate(input: DelegateInput): Promise<DelegateHandle> {
      if (!input.task.trim()) {
        throw new UnsupportedError('a delegated task needs a task text; build one with buildBrief');
      }
      const policy = policyOf(input);
      const mode = bridge.subagents;

      if (policy === 'pool') return poolLaunch(input);

      if (policy === 'native') {
        if (mode !== 'native') {
          throw new CapabilityError(
            `${bridge.name} has no native child launch (subagents: "${mode}"); use policy 'pool' or 'auto'`,
          );
        }
        return nativeLaunch(input);
      }

      // auto: native when it is there, pool when it is not (`pool` and `none`
      // both mean "no native path" to this branch), and pool when the service
      // refuses or rate-limits the native path. The pool is tried even on a
      // `none` adapter because it needs only `send` or `start`, and it refuses
      // with the capability it is missing when the adapter has neither.
      if (mode === 'native' && bridge.launchChild) {
        try {
          return await nativeLaunch(input);
        } catch (error) {
          if (!isNativeFallback(error)) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          return poolLaunch(input, reason);
        }
      }
      return poolLaunch(input);
    },
  };
}

/** One call for the common case: delegate to this bridge with these options. */
export async function delegate(
  bridge: Bridge,
  input: DelegateInput,
  options?: DelegatorOptions,
): Promise<DelegateHandle> {
  return createDelegator(bridge, options).delegate(input);
}
