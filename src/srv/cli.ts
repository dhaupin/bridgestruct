#!/usr/bin/env node
/**
 * The process assembly: argument parsing, wiring, and the two long-running
 * commands (`follow`, `route`). Domain logic stays out of this file.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultContext } from '../context.ts';
import { lookupKey } from '../keys.ts';
import { redactError, redactString } from '../redact.ts';
import { getBridge, isBridgeConfigured, listBridgeNames } from '../registry.ts';
import { cursorFilePath, queueDirPath, receiptFilePath } from '../paths.ts';
import { createFileCursorStore } from '../services/cursor-store.ts';
import { createFileQueue } from '../services/queue-store.ts';
import type { DeliveryQueue } from '../services/queue-store.ts';
import { createActions, createFileLedger } from '../services/plan.ts';
import type { Action, Actions, Budget, Plan, Receipt } from '../services/plan.ts';
import { createRouter } from '../services/router.ts';
import type { RouteIntent } from '../services/router.ts';
import { BridgeError, UsageError } from '../types.ts';
import type {
  AdapterContext,
  Bridge,
  EnvMap,
  Platform,
  BusyPolicy,
  Clock,
  DeliveryOutcome,
  ConversationState,
  MessageStore,
  SendResult,
  DelegateHandle,
  StartedConversation,
  Subscription,
} from '../types.ts';

export interface CliIO {
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly env?: EnvMap;
  readonly fetch?: typeof fetch;
  readonly homedir?: string;
  readonly platform?: Platform;
  readonly appData?: string;
  readonly configDir?: string;
  readonly warn?: (message: string) => void;
  readonly key?: string;
  readonly store?: MessageStore;
  /** Where a route parks a message it cannot deliver yet. Default: the state folder. */
  readonly queue?: DeliveryQueue;
  /** Time. Default: the system clock; a test injects one so a resume wait is instant. */
  readonly clock?: Clock;
}

const USAGE = [
  'Usage:',
  '  bridgestruct services',
  '  bridgestruct <service> list [limit]',
  '  bridgestruct <service> last <id> [count]',
  '  bridgestruct <service> send <id> <message...> [--when=queue|inject|error|wait]',
  '  bridgestruct <service> start <repo|-> <message...>',
  '  bridgestruct <service> delegate <task...> [--title=x] [--repo=owner/name] [--isolation=worktree|shared] [--policy=native|pool|auto]',
  '  bridgestruct <service> status <id>',
  '  bridgestruct <service> follow <id> [--interval=ms] [--from=cursor] [--max=n]',
  '  bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms] [--intent=task|amendment]',
  '  bridgestruct --version',
  '',
  'Every command takes --dry-run: it prints the plan as JSON and changes nothing.',
  'send and start also take --budget=<steps> and --spent=<steps>.',
  '',
  'Exit codes: 0 done or planned clean, 1 failed, 2 usage, 3 refused (nothing was sent).',
  '',
  'Services: openhands, freebuff, vant, kilo-cloud',
].join('\n');

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_REFUSED = 3;

/** The flags each command accepts, so a typo in a safety flag is not silent. */
const COMMAND_FLAGS: Readonly<Record<string, readonly string[]>> = {
  services: [],
  list: [],
  last: [],
  send: ['when', 'budget', 'spent'],
  start: ['budget', 'spent'],
  delegate: ['title', 'repo', 'isolation', 'policy', 'budget', 'spent'],
  status: [],
  follow: ['interval', 'from', 'max'],
  route: ['once', 'interval', 'intent'],
};

function packageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof (parsed as { version?: unknown }).version === 'string') {
      return (parsed as { version: string }).version;
    }
  } catch {
    // fall through
  }
  return '0.0.0';
}

function positiveIntArg(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError(`${name} must be a positive integer`);
  }
  return parsed;
}

interface ParsedArgs {
  readonly positional: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (const arg of args) {
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const equals = body.indexOf('=');
      if (equals === -1) flags.set(body, 'true');
      else flags.set(body.slice(0, equals), body.slice(equals + 1));
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function flagInt(flags: ReadonlyMap<string, string>, name: string, fallback: number, min: number, max: number): number {
  const raw = flags.get(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new UsageError(`--${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function stateLine(state: ConversationState): string {
  const label = state.running === true ? 'running' : state.running === false ? 'finished' : 'unknown';
  const parts = [`status: ${state.status} (${label})`, `sandbox: ${state.sandbox ?? 'unknown'}`];
  // "Stopped but the box is alive" is the state worth naming: a send resumes it.
  if (state.idle === true) parts.push('idle: yes, resumable: yes');
  else if (state.idle === false) parts.push('idle: no');
  if (state.lastActivityAt) parts.push(`last activity: ${state.lastActivityAt}`);
  if (state.title) parts.push(`title: ${state.title}`);
  return parts.join(' | ');
}

function seconds(ms: number): string {
  const value = ms / 1000;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}s`;
}

const OUTCOME_WORDS: Record<Exclude<DeliveryOutcome, 'refused'>, string> = {
  delivered: 'delivered',
  queued: 'queued for the end of the turn',
  injected: 'injected into the running turn',
};

function sendLine(id: string, result: SendResult): string {
  if (result.delivery === 'refused') {
    return `refused by ${result.message.service} for ${id}: ${result.reason ?? 'no reason given'}`;
  }
  const parts = [OUTCOME_WORDS[result.delivery]];
  if (result.waitedMs !== undefined) {
    parts.push('agent was idle');
    parts.push(
      result.resumed === true
        ? `resumed after ${seconds(result.waitedMs)}`
        : `not resumed within ${seconds(result.waitedMs)}: the text is recorded but no turn started`,
    );
  }
  if (result.warning) parts.push(result.warning);
  return `sent to ${id} (${parts.join(', ')})`;
}

const BUSY_POLICIES: readonly BusyPolicy[] = ['inject', 'queue', 'error', 'wait'];

function busyPolicy(flags: ReadonlyMap<string, string>): BusyPolicy {
  const value = flags.get('when');
  if (value === undefined) return 'queue';
  if (!BUSY_POLICIES.includes(value as BusyPolicy)) {
    throw new UsageError(`--when must be one of ${BUSY_POLICIES.join(', ')} (got ${value})`);
  }
  return value as BusyPolicy;
}

/** Any flag a command does not declare is a usage error, so a typo cannot commit. */
function assertFlags(command: string, flags: ReadonlyMap<string, string>): void {
  const allowed = ['dry-run', ...(COMMAND_FLAGS[command] ?? [])];
  const known = new Set(allowed);
  for (const name of flags.keys()) {
    if (!known.has(name)) {
      throw new UsageError(
        `--${name} is not a flag ${command} takes (it takes ${allowed.map((flag) => `--${flag}`).join(', ')})`,
      );
    }
  }
}

/** `--dry-run` and `--once` are switches: a value on one is a typo, not a setting. */
function booleanFlag(flags: ReadonlyMap<string, string>, name: string): boolean {
  const raw = flags.get(name);
  if (raw === undefined) return false;
  if (raw !== 'true') throw new UsageError(`--${name} takes no value`);
  return true;
}

function budgetFrom(flags: ReadonlyMap<string, string>): Budget | undefined {
  const limit = flags.get('budget');
  const spent = flags.get('spent');
  if (limit === undefined && spent === undefined) return undefined;
  if (limit === undefined) throw new UsageError('--spent needs --budget');
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit)) {
    throw new UsageError(`--budget must be a whole number of steps (got ${limit})`);
  }
  const parsedSpent = spent === undefined ? 0 : Number(spent);
  if (!Number.isInteger(parsedSpent) || parsedSpent < 0) {
    throw new UsageError(`--spent must be a whole number of steps, 0 or more (got ${spent})`);
  }
  return { limit: parsedLimit, spent: parsedSpent };
}

/** The plan, as JSON, and the exit code its verdict earns. Nothing is touched. */
function printPlan(plan: Plan, out: (text: string) => void): number {
  out(JSON.stringify(plan, null, 2));
  return plan.verdict === 'pass' ? EXIT_OK : EXIT_REFUSED;
}

/** What a refused commit says: the registry code, the checkpoint, the words. */
function refusedLine(receipt: Receipt): string {
  const code = receipt.refusal?.code ?? receipt.error?.code ?? 'refused';
  const where = receipt.refusal?.checkpoint ?? 'delivery';
  const reason = receipt.refusal?.reason ?? receipt.error?.message ?? 'no reason given';
  return `refused (${code}) at ${where}: ${reason}`;
}

function capabilitiesLine(bridge: Bridge): string {
  const caps = Object.entries(bridge.capabilities)
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);
  return caps.length === 0 ? 'none' : caps.join(', ');
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

function messageLine(role: string, kind: string): string {
  const suffix = kind === 'final' ? ' (final)' : kind === 'action' ? ' (action)' : '';
  return `--- ${role}${suffix}`;
}

export async function main(argv: readonly string[], io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
  const rawStderr = io.stderr ?? ((text: string) => process.stderr.write(`${text}\n`));
  const stderr = (text: string) => rawStderr(text.endsWith('\n') ? text.slice(0, -1) : text);

  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    stderr(`bridgestruct: warning: ${message}`);
  };

  const keyOptions = {
    env: io.env ?? process.env,
    homedir: io.homedir,
    platform: io.platform,
    appData: io.appData,
    configDir: io.configDir,
  };

  const store = io.store ?? createFileCursorStore(cursorFilePath(keyOptions));
  const queue =
    io.queue ??
    createFileQueue(queueDirPath(keyOptions), {
      onBadEntry: (file, reason) => warnOnce(`${file} is not a readable queued message (${reason}); skipped`),
    });

  const ctx: AdapterContext = defaultContext({
    env: io.env ?? process.env,
    fetch: io.fetch ?? globalThis.fetch,
    homedir: io.homedir,
    platform: io.platform,
    appData: io.appData,
    configDir: io.configDir,
    warn: io.warn ?? warnOnce,
    key: io.key,
    store,
    clock: io.clock,
  });

  let secrets: string[] = [];
  const out = (text: string) => stdout(redactString(text, secrets));

  try {
    const [first, ...rest] = argv;
    if (!first || first === 'help' || first === '--help' || first === '-h') {
      for (const line of USAGE.split('\n')) out(line);
      return first ? EXIT_OK : EXIT_USAGE;
    }
    if (first === '--version' || first === '-v') {
      out(packageVersion());
      return EXIT_OK;
    }

    if (first === 'services') {
      const { flags } = parseArgs(rest);
      assertFlags('services', flags);
      const names = listBridgeNames();
      for (const name of names) secrets.push(...secretsFor(name, ctx));
      if (booleanFlag(flags, 'dry-run')) {
        out(
          JSON.stringify(
            {
              dryRun: true,
              action: 'services',
              changes: false,
              note: 'services reads the registry and the key config; it writes nothing',
              services: names,
            },
            null,
            2,
          ),
        );
        return EXIT_OK;
      }
      for (const name of names) {
        const bridge = getBridge(name, ctx);
        const configured = isBridgeConfigured(name, ctx) ? 'yes' : 'no';
        const status = bridge.implemented ? 'implemented' : 'not implemented yet';
        out(
          `${name} | ${status} | configured: ${configured} | capabilities: ${capabilitiesLine(bridge)} | inbound: ${bridge.inbound} | delivery: ${bridge.delivery} | subagents: ${bridge.subagents}`,
        );
      }
      return EXIT_OK;
    }

    if (first === 'route') {
      const { positional, flags } = parseArgs(rest);
      assertFlags('route', flags);
      const [fromService, fromId, toService, toId] = positional;
      if (!fromService || !fromId || !toService || !toId) {
        throw new UsageError('route needs <from-service> <from-id> <to-service> <to-id>');
      }
      secrets = [...secretsFor(fromService, ctx), ...secretsFor(toService, ctx)];
      const bridges: Record<string, Bridge> = {
        [fromService]: getBridge(fromService, ctx),
        [toService]: getBridge(toService, ctx),
      };
      const intentFlag = flags.get('intent');
      if (intentFlag !== undefined && intentFlag !== 'task' && intentFlag !== 'amendment') {
        throw new UsageError(`--intent must be task or amendment (got ${intentFlag})`);
      }
      const route = {
        from: { service: fromService, conversationId: fromId },
        to: { service: toService, conversationId: toId },
        intent: (intentFlag ?? 'task') as RouteIntent,
      };
      const intervalMs = flagInt(flags, 'interval', 5000, 50, 600_000);

      if (booleanFlag(flags, 'dry-run')) {
        // A route has no payload of its own: it forwards whatever arrives. The
        // plan therefore checks both endpoints - can this side read, can that
        // side send, and does each hold a key - and says what it cannot know.
        const actions = (name: string): Actions =>
          createActions({
            bridge: bridges[name] as Bridge,
            gate: ctx.gate,
            now: () => ctx.clock?.now() ?? Date.now(),
          });
        const fromPlan = actions(fromService).plan({
          kind: 'read',
          service: fromService,
          verb: 'last',
          conversationId: fromId,
        });
        const toPlan = actions(toService).plan({
          kind: 'read',
          service: toService,
          verb: 'last',
          capability: 'send',
        });
        out(
          JSON.stringify(
            {
              dryRun: true,
              action: 'route',
              from: fromPlan,
              to: toPlan,
              forward: {
                intent: route.intent,
                intervalMs,
                once: booleanFlag(flags, 'once'),
                changes: true,
                count: 'unknown until polled',
                note: 'each forwarded message is one send, planned by the send checkpoints',
              },
              verdict: fromPlan.verdict === 'pass' && toPlan.verdict === 'pass' ? 'pass' : 'refuse',
            },
            null,
            2,
          ),
        );
        return fromPlan.verdict === 'pass' && toPlan.verdict === 'pass' ? EXIT_OK : EXIT_REFUSED;
      }

      const router = createRouter({ bridges, store, outbox: ctx.outbox, intervalMs, queue });

      if (booleanFlag(flags, 'once')) {
        const sent = await router.forwardOnce(route);
        if (sent.length === 0) out('nothing new');
        for (const message of sent) out(`forwarded to ${toService} ${toId}: ${message.text}`);
        const waiting = router.pending(route);
        const first = waiting[0];
        if (first) {
          out(`waiting to deliver: ${waiting.length} (${first.lastError ?? 'no reason given'})`);
          return EXIT_FAILED;
        }
        return EXIT_OK;
      }

      const controller = new AbortController();
      const onSigint = () => controller.abort();
      process.once('SIGINT', onSigint);
      try {
        await router.start(route, {
          intervalMs,
          signal: controller.signal,
          onError: (error) => stderr(`forward failed: ${redactString(error.message, secrets)}`),
        });
        const waiting = router.pending(route).length;
        out(
          `routing ${fromService}:${fromId} -> ${toService}:${toId} every ${intervalMs}ms` +
            (waiting > 0 ? ` | waiting to deliver: ${waiting}` : ''),
        );
        await waitForAbort(controller.signal);
      } finally {
        process.off('SIGINT', onSigint);
        await router.close();
      }
      return EXIT_OK;
    }

    const service = first;
    const command = rest[0];
    const args = rest.slice(1);
    secrets = secretsFor(service, ctx);
    const bridge = getBridge(service, ctx);

    if (!command || command === 'help' || command === '--help' || command === '-h') {
      for (const line of USAGE.split('\n')) out(line);
      return command ? EXIT_OK : EXIT_USAGE;
    }

    const actions: Actions = createActions({
      bridge,
      gate: ctx.gate,
      ledger: createFileLedger(receiptFilePath(keyOptions)),
      now: () => ctx.clock?.now() ?? Date.now(),
    });

    if (command === 'list') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const limit = positiveIntArg(positional[0], 20, 'limit');
      if (booleanFlag(flags, 'dry-run')) {
        return printPlan(actions.plan({ kind: 'read', service, verb: 'list' }), out);
      }
      const items = await bridge.list({ limit });
      if (items.length === 0) {
        out('no conversations');
        return EXIT_OK;
      }
      for (const item of items) {
        out([item.id, item.status, item.title, item.repository, item.updatedAt].filter(Boolean).join(' | '));
      }
      return EXIT_OK;
    }

    if (command === 'last') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const id = positional[0];
      if (!id) throw new UsageError('last needs a conversation id');
      const count = positiveIntArg(positional[1], 3, 'count');
      if (booleanFlag(flags, 'dry-run')) {
        return printPlan(actions.plan({ kind: 'read', service, verb: 'last', conversationId: id }), out);
      }
      const result = await bridge.read(id, { limit: count });
      if (result.messages.length === 0) out('no messages');
      for (const message of result.messages) {
        out(messageLine(message.role, message.kind));
        out(message.text);
      }
      out(stateLine(result.state));
      return EXIT_OK;
    }

    if (command === 'follow') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const id = positional[0];
      if (!id) throw new UsageError('follow needs a conversation id');
      if (booleanFlag(flags, 'dry-run')) {
        return printPlan(actions.plan({ kind: 'read', service, verb: 'follow', conversationId: id }), out);
      }
      const intervalMs = flagInt(flags, 'interval', 5000, 50, 600_000);
      const max = flagInt(flags, 'max', 0, 0, 1_000_000);
      const from = flags.get('from');
      const controller = new AbortController();
      const onSigint = () => controller.abort();
      process.once('SIGINT', onSigint);
      let delivered = 0;
      let subscription: Subscription | undefined;
      try {
        subscription = await bridge.subscribe(
          id,
          (message) => {
            if (max > 0 && delivered >= max) return;
            delivered += 1;
            out(messageLine(message.role, message.kind));
            out(message.text);
            if (max > 0 && delivered >= max) controller.abort();
          },
          {
            intervalMs,
            signal: controller.signal,
            ...(from ? { cursor: from } : {}),
            onError: (error) => stderr(`poll failed: ${redactString(error.message, secrets)}`),
            onState: (state) => out(`state: ${stateLine(state)}`),
          },
        );
        await waitForAbort(controller.signal);
      } finally {
        process.off('SIGINT', onSigint);
        await subscription?.close();
      }
      return EXIT_OK;
    }

    if (command === 'send') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const [id, ...words] = positional;
      if (!id) throw new UsageError('send needs a conversation id');
      const message = words.join(' ');
      if (message.trim() === '') throw new UsageError('send needs a message');
      const budget = budgetFrom(flags);
      const action: Action = {
        kind: 'send',
        service,
        conversationId: id,
        message,
        whenBusy: busyPolicy(flags),
        ...(budget ? { context: { budget } } : {}),
      };
      if (booleanFlag(flags, 'dry-run')) return printPlan(actions.plan(action), out);
      const run = await actions.run(action);
      if (run.dryRun) return printPlan(run.plan, out);
      if (run.committed) {
        out(sendLine(run.receipt.conversationId ?? id, run.result as SendResult));
        return EXIT_OK;
      }
      if (run.reused) {
        out(`already ${run.receipt.outcome} as ${run.receipt.id}: nothing was sent again`);
        return EXIT_OK;
      }
      if (run.receipt.outcome === 'failed' || run.receipt.outcome === 'cancelled') {
        stderr(`error: ${run.receipt.error?.message ?? 'the commit failed'}`);
        return EXIT_FAILED;
      }
      if (run.receipt.delivery) {
        // The service refused the send itself, and the send line has its words.
        out(sendLine(id, run.result as SendResult));
        return EXIT_REFUSED;
      }
      stderr(`error: ${refusedLine(run.receipt)}`);
      return EXIT_REFUSED;
    }

    if (command === 'start') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const [repo, ...words] = positional;
      if (!repo) throw new UsageError('start needs a repository (use - for none)');
      const message = words.join(' ');
      if (message.trim() === '') throw new UsageError('start needs a message');
      const budget = budgetFrom(flags);
      const action: Action = {
        kind: 'start',
        service,
        ...(repo === '-' ? {} : { repository: repo }),
        message,
        ...(budget ? { context: { budget } } : {}),
      };
      if (booleanFlag(flags, 'dry-run')) return printPlan(actions.plan(action), out);
      const run = await actions.run(action);
      if (run.dryRun) return printPlan(run.plan, out);
      if (run.committed) {
        const started = run.result as StartedConversation;
        out(`started ${started.id}`);
        if (started.state) out(stateLine(started.state));
        return EXIT_OK;
      }
      if (run.reused) {
        const started = run.result as StartedConversation | undefined;
        out(`already started as ${started?.id ?? run.receipt.conversationId ?? 'unknown'}: nothing was started again`);
        return EXIT_OK;
      }
      if (run.receipt.outcome === 'failed' || run.receipt.outcome === 'cancelled') {
        stderr(`error: ${run.receipt.error?.message ?? 'the commit failed'}`);
        return EXIT_FAILED;
      }
      stderr(`error: ${refusedLine(run.receipt)}`);
      return EXIT_REFUSED;
    }

    if (command === 'delegate') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const task = positional.join(' ');
      if (task.trim() === '') throw new UsageError('delegate needs a task');
      const policy = flags.get('policy');
      if (policy !== undefined && policy !== 'native' && policy !== 'pool' && policy !== 'auto') {
        throw new UsageError(`--policy must be native, pool or auto (got ${policy})`);
      }
      const isolation = flags.get('isolation');
      if (isolation !== undefined && isolation !== 'worktree' && isolation !== 'shared') {
        throw new UsageError(`--isolation must be worktree or shared (got ${isolation})`);
      }
      const repo = flags.get('repo');
      if (repo !== undefined && !/^[^\s/]+\/[^\s/]+$/.test(repo)) {
        throw new UsageError(`--repo is owner/name (got ${repo})`);
      }
      const title = flags.get('title');
      const budget = budgetFrom(flags);
      const action: Action = {
        kind: 'delegate',
        service,
        task,
        ...(title ? { title } : {}),
        ...(repo ? { repository: repo } : {}),
        ...(isolation ? { isolation: isolation as 'worktree' | 'shared' } : {}),
        ...(policy ? { policy: policy as 'native' | 'pool' | 'auto' } : {}),
        ...(budget ? { context: { budget } } : {}),
      };
      if (booleanFlag(flags, 'dry-run')) return printPlan(actions.plan(action), out);
      const run = await actions.run(action);
      if (run.dryRun) return printPlan(run.plan, out);
      if (run.committed) {
        const handle = run.result as DelegateHandle;
        out(`delegated to ${handle.conversationId} (${handle.path})`);
        return EXIT_OK;
      }
      if (run.reused) {
        out(`already delegated as ${run.receipt.conversationId ?? 'unknown'}: nothing was started again`);
        return EXIT_OK;
      }
      if (run.receipt.outcome === 'failed' || run.receipt.outcome === 'cancelled') {
        stderr(`error: ${run.receipt.error?.message ?? 'the commit failed'}`);
        return EXIT_FAILED;
      }
      stderr(`error: ${refusedLine(run.receipt)}`);
      return EXIT_REFUSED;
    }

    if (command === 'status') {
      const { positional, flags } = parseArgs(args);
      assertFlags(command, flags);
      const id = positional[0];
      if (!id) throw new UsageError('status needs a conversation id');
      if (booleanFlag(flags, 'dry-run')) {
        return printPlan(actions.plan({ kind: 'read', service, verb: 'status', conversationId: id }), out);
      }
      const state = await bridge.status(id);
      out(`${state.id} | ${stateLine(state)}`);
      return EXIT_OK;
    }

    throw new UsageError(`unknown command "${command}" for ${bridge.name}`);
  } catch (err) {
    const clean = redactError(err, secrets);
    const message = clean.message;
    if (err instanceof UsageError || (err instanceof BridgeError && err.code === 'unknown_service')) {
      stderr(`error: ${message}`);
      for (const line of USAGE.split('\n')) stderr(line);
      return EXIT_USAGE;
    }
    stderr(`error: ${message}`);
    return EXIT_FAILED;
  }
}

function secretsFor(service: string, ctx: AdapterContext): string[] {
  const secrets: string[] = [];
  if (typeof ctx.key === 'string' && ctx.key.trim() !== '') secrets.push(ctx.key.trim());
  try {
    const found = lookupKey(service, {
      env: ctx.env,
      homedir: ctx.homedir,
      platform: ctx.platform,
      appData: ctx.appData,
      configDir: ctx.configDir,
    });
    if (found) secrets.push(found.key);
  } catch {
    // The bridge call reports config errors with the same redaction.
  }
  return secrets;
}

/**
 * True when this file is the process entry. An installed `bin` is a symlink
 * (`node_modules/.bin/bridgestruct`), so `argv[1]` is that link while
 * `import.meta.url` is the real file: comparing them directly makes the CLI a
 * silent no-op for every installed user, so both sides are resolved first.
 */
function isEntryPoint(invoked: string | undefined): boolean {
  if (!invoked) return false;
  try {
    return fs.realpathSync(invoked) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  // A closed pipe (`bridgestruct services | head`) is the reader's choice, not a crash.
  process.stdout.on('error', (err: Error & { code?: string }) => {
    if (err.code === 'EPIPE') process.exit(0);
    throw err;
  });
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
