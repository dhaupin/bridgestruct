#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { defaultContext } from './context.ts';
import { lookupKey } from './keys.ts';
import { redactError, redactString } from './redact.ts';
import { getBridge, isBridgeConfigured, listBridgeNames } from './registry.ts';
import { BridgeError, UsageError } from './types.ts';
import type { AdapterContext, Bridge, ConversationState } from './types.ts';

export interface CliIO {
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly homedir?: string;
  readonly platform?: NodeJS.Platform;
  readonly appData?: string;
  readonly configDir?: string;
  readonly warn?: (message: string) => void;
  readonly key?: string;
}

const USAGE = [
  'Usage:',
  '  bridgestruct services',
  '  bridgestruct <service> list [limit]',
  '  bridgestruct <service> last <id> [count]',
  '  bridgestruct <service> send <id> <message...>',
  '  bridgestruct <service> start <repo|-> <message...>',
  '  bridgestruct <service> status <id>',
  '  bridgestruct --version',
  '',
  'Services: openhands, freebuff, vant, kilo-cloud',
].join('\n');

function packageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8');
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

function stateLine(state: ConversationState): string {
  const label = state.running === true ? 'running' : state.running === false ? 'finished' : 'unknown';
  const parts = [`status: ${state.status} (${label})`, `sandbox: ${state.sandbox ?? 'unknown'}`];
  if (state.title) parts.push(`title: ${state.title}`);
  return parts.join(' | ');
}

function capabilitiesLine(bridge: Bridge): string {
  const caps = Object.entries(bridge.capabilities)
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);
  return caps.length === 0 ? 'none' : caps.join(', ');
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

  const ctx: AdapterContext = defaultContext({
    env: io.env ?? process.env,
    fetch: io.fetch ?? globalThis.fetch,
    homedir: io.homedir,
    platform: io.platform,
    appData: io.appData,
    configDir: io.configDir,
    warn: io.warn ?? warnOnce,
    key: io.key,
  });

  const keyOptions = {
    env: ctx.env,
    homedir: ctx.homedir,
    platform: ctx.platform,
    appData: ctx.appData,
    configDir: ctx.configDir,
  };

  const secretsFor = (service: string): string[] => {
    const secrets: string[] = [];
    if (typeof ctx.key === 'string' && ctx.key.trim() !== '') secrets.push(ctx.key.trim());
    try {
      const found = lookupKey(service, { ...keyOptions, warn: ctx.warn });
      if (found) secrets.push(found.key);
    } catch {
      // The bridge call reports config errors with the same redaction.
    }
    return secrets;
  };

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
      for (const name of names) secrets.push(...secretsFor(name));
      for (const name of names) {
        const bridge = getBridge(name, ctx);
        const configured = isBridgeConfigured(name, ctx) ? 'yes' : 'no';
        const status = bridge.implemented ? 'implemented' : 'not implemented yet';
        out(`${name} | ${status} | configured: ${configured} | capabilities: ${capabilitiesLine(bridge)}`);
      }
      return 0;
    }

    const service = first;
    const command = rest[0];
    const args = rest.slice(1);
    secrets = secretsFor(service);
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
      if (result.messages.length === 0) {
        out('no messages');
      }
      for (const message of result.messages) {
        const suffix = message.kind === 'final' ? ' (final)' : message.kind === 'action' ? ' (action)' : '';
        out(`--- ${message.role}${suffix}`);
        out(message.text);
      }
      out(stateLine(result.state));
      return 0;
    }

    if (command === 'send') {
      const [id, ...words] = args;
      if (!id) throw new UsageError('send needs a conversation id');
      const message = words.join(' ');
      if (message.trim() === '') throw new UsageError('send needs a message');
      const result = await bridge.send(id, message);
      out(`sent to ${result.id}`);
      return 0;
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

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
