/**
 * A bridge over a JSON file, for the receipts that need two real processes.
 *
 * The "service" is a file: `busy` says whether a turn is running, `delivered`
 * is what it received. Nothing here touches a network, so a spawned process can
 * run the real router against it.
 */
import fs from 'node:fs';
import { RateLimitError } from '../../src/types.ts';
import type { Bridge, BridgeCapabilities, BridgeMessage, SendResult } from '../../src/types.ts';

export interface FakeState {
  readonly busy: boolean;
  readonly delivered: readonly string[];
}

export interface FakeMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
}

const ALL: BridgeCapabilities = { list: true, read: true, send: true, start: true, status: true };

export function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function writeJson(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

export function createFakeBridge(options: {
  readonly name: string;
  /** The source side: what this "service" has said. */
  readonly messagesFile?: string;
  /** The destination side: whether it is busy, and what it received. */
  readonly stateFile?: string;
}): Bridge {
  const messages = (): FakeMessage[] =>
    options.messagesFile ? readJson<FakeMessage[]>(options.messagesFile, []) : [];
  const state = (): FakeState =>
    options.stateFile
      ? readJson<FakeState>(options.stateFile, { busy: false, delivered: [] })
      : { busy: false, delivered: [] };

  const toMessage = (message: FakeMessage): BridgeMessage => ({
    service: options.name,
    conversationId: 'conv',
    id: message.id,
    role: message.role,
    text: message.text,
    kind: 'message',
    timestamp: '2026-12-30T00:00:00Z',
    raw: message,
  });

  return {
    name: options.name,
    implemented: true,
    capabilities: ALL,
    inbound: 'poll',
    delivery: 'midstream',
    subagents: 'none',
    async list() {
      return [];
    },
    async read(_id, readOptions) {
      const all = messages();
      const cursor = readOptions?.cursor;
      const start = cursor ? all.findIndex((message) => message.id === cursor) + 1 : 0;
      const page = all.slice(start, readOptions?.limit ? start + readOptions.limit : undefined);
      const last = page.at(-1);
      return {
        id: 'conv',
        state: { id: 'conv', running: false, status: 'finished' },
        messages: page.map(toMessage),
        ...(last ? { cursor: last.id } : {}),
      };
    },
    async send(_id, text): Promise<SendResult> {
      const current = state();
      if (current.busy) {
        // What a service says while a turn is running: not a refusal, a "later".
        throw new RateLimitError(`${options.name} is busy: retry after the turn`);
      }
      writeJson(options.stateFile as string, { busy: false, delivered: [...current.delivered, text] });
      return {
        id: 'conv',
        ok: true,
        delivery: 'delivered',
        message: {
          service: options.name,
          conversationId: 'conv',
          id: `sent-${current.delivered.length + 1}`,
          role: 'user',
          text,
          kind: 'message',
          timestamp: '2026-12-30T00:00:00Z',
          raw: {},
        },
      };
    },
    async start() {
      return { id: 'conv' };
    },
    async status() {
      return { id: 'conv', running: false, status: 'finished' };
    },
    async subscribe() {
      throw new Error('not used in this receipt');
    },
  };
}
