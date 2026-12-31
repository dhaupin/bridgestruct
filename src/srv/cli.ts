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
import { cursorFilePath, queueDirPath } from '../paths.ts';
import { createFileCursorStore } from '../services/cursor-store.ts';
import { createFileQueue } from '../services/queue-store.ts';
import type { DeliveryQueue } from '../services/queue-store.ts';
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
  '  bridgestruct <service> send <id> <message...> [--when=queue|inject|error]',
  '  bridgestruct <service> start <repo|-> <message...>',
  '  bridgestruct <service> status <id>',
  '  bridgestruct <service> follow <id> [--interval=ms] [--from=cursor] [--max=n]',
  '  bridgestruct route <from> <from-id> <to> <to-id> [--once] [--interval=ms] [--intent=task|amendment]',
  '  bridgestruct --version',
  '',
  'Services: openhands, freebuff, vant, kilo-cloud',
].join('\n');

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
        : `not resumed within ${seconds(result.waitedMs)}, so it is queued on their side`,
    );
  }
  return `sent to ${id} (${parts.join(', ')})`;
}

const BUSY_POLICIES: readonly BusyPolicy[] = ['inject', 'queue', 'error'];

function busyPolicy(flags: ReadonlyMap<string, string>): BusyPolicy {
  const value = flags.get('when');
  if (value === undefined) return 'queue';
  if (!BUSY_POLICIES.includes(value as BusyPolicy)) {
    throw new UsageError(`--when must be one of ${BUSY_POLICIES.join(', ')} (got ${value})`);
  }
  return value as BusyPolicy;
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
      return first ? 0 : 2;
    }
    if (first === '--version' || first === '-v') {
      out(packageVersion());
      return 0;
    }

    if (first === 'services') {
      const names = listBridgeNames();
      for (const name of names) secrets.push(...secretsFor(name, ctx));
      for (const name of names) {
        const bridge = getBridge(name, ctx);
        const configured = isBridgeConfigured(name, ctx) ? 'yes' : 'no';
        const status = bridge.implemented ? 'implemented' : 'not implemented yet';
        out(
          `${name} | ${status} | configured: ${configured} | capabilities: ${capabilitiesLine(bridge)} | inbound: ${bridge.inbound} | delivery: ${bridge.delivery} | subagents: ${bridge.subagents}`,
        );
      }
      return 0;
    }

    if (first === 'route') {
      const { positional, flags } = parseArgs(rest);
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
      const router = createRouter({ bridges, store, outbox: ctx.outbox, intervalMs, queue });

      if (flags.has('once')) {
        const sent = await router.forwardOnce(route);
        if (sent.length === 0) out('nothing new');
        for (const message of sent) out(`forwarded to ${toService} ${toId}: ${message.text}`);
        const waiting = router.pending(route);
        const first = waiting[0];
        if (first) {
          out(`waiting to deliver: ${waiting.length} (${first.lastError ?? 'no reason given'})`);
          return 1;
        }
        return 0;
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
      return 0;
    }

    const service = first;
    const command = rest[0];
    const args = rest.slice(1);
    secrets = secretsFor(service, ctx);
    const bridge = getBridge(service, ctx);

    if (!command || command === 'help' || command === '--help' || command === '-h') {
      for (const line of USAGE.split('\n')) out(line);
      return command ? 0 : 2;
    }

    if (command === 'list') {
      const limit = positiveIntArg(args[0], 20, 'limit');
      const items = await bridge.list({ limit });
      if (items.length === 0) {
        out('no conversations');
        return 0;
      }
      for (const item of items) {
        out([item.id, item.status, item.title, item.repository, item.updatedAt].filter(Boolean).join(' | '));
      }
      return 0;
    }

    if (command === 'last') {
      const id = args[0];
      if (!id) throw new UsageError('last needs a conversation id');
      const count = positiveIntArg(args[1], 3, 'count');
      const result = await bridge.read(id, { limit: count });
      if (result.messages.length === 0) out('no messages');
      for (const message of result.messages) {
        out(messageLine(message.role, message.kind));
        out(message.text);
      }
      out(stateLine(result.state));
      return 0;
    }

    if (command === 'follow') {
      const { positional, flags } = parseArgs(args);
      const id = positional[0];
      if (!id) throw new UsageError('follow needs a conversation id');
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
      return 0;
    }

    if (command === 'send') {
      const { positional, flags } = parseArgs(args);
      const [id, ...words] = positional;
      if (!id) throw new UsageError('send needs a conversation id');
      const message = words.join(' ');
      if (message.trim() === '') throw new UsageError('send needs a message');
      const result = await bridge.send(id, message, { whenBusy: busyPolicy(flags) });
      out(sendLine(result.id, result));
      // A refusal is not a crash: nothing was sent, and the caller can retry
      // when the turn ends.
      return result.delivery === 'refused' ? 1 : 0;
    }

    if (command === 'start') {
      const [repo, ...words] = args;
      if (!repo) throw new UsageError('start needs a repository (use - for none)');
      const message = words.join(' ');
      if (message.trim() === '') throw new UsageError('start needs a message');
      const result = await bridge.start({
        repository: repo === '-' ? undefined : repo,
        message,
      });
      out(`started ${result.id}`);
      if (result.state) out(stateLine(result.state));
      return 0;
    }

    if (command === 'status') {
      const id = args[0];
      if (!id) throw new UsageError('status needs a conversation id');
      const state = await bridge.status(id);
      out(`${state.id} | ${stateLine(state)}`);
      return 0;
    }

    throw new UsageError(`unknown command "${command}" for ${bridge.name}`);
  } catch (err) {
    const clean = redactError(err, secrets);
    const message = clean.message;
    if (err instanceof UsageError || (err instanceof BridgeError && err.code === 'unknown_service')) {
      stderr(`error: ${message}`);
      for (const line of USAGE.split('\n')) stderr(line);
      return 2;
    }
    stderr(`error: ${message}`);
    return 1;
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
