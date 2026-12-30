/**
 * The pending queue: a message the router accepted but could not deliver yet.
 *
 * A refusal or a retryable failure (a rate limit, a dropped connection) used to
 * mean the message was dropped, because the router had already moved its cursor
 * past it. This queue is where such a message waits instead, and it is on disk
 * so a process that exits does not take the message with it.
 *
 * One file per entry, written to a temporary name and renamed into place, so a
 * reader never sees half an entry and two writers never share a handle. No
 * database, no lock file, no index: the directory listing is the index, which
 * is enough for a queue that holds messages a turn is waiting on.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BridgeError } from '../types.ts';

export interface QueuedDelivery {
  /** Stable across restarts: the route plus the source message, so a re-read cannot double-park. */
  readonly id: string;
  /** `routeKey(route)`, so a pass only touches its own entries. */
  readonly route: string;
  readonly to: { readonly service: string; readonly conversationId: string };
  readonly text: string;
  readonly sourceMessageId: string;
  /** ISO 8601, when the message first failed to deliver. */
  readonly queuedAt: string;
  /** How many delivery attempts have failed. */
  readonly attempts: number;
  /** The last failure, already redacted by the caller. */
  readonly lastError?: string;
}

export interface DeliveryQueue {
  /** Park one message. Writing the same `id` twice replaces the entry, so a retry cannot duplicate it. */
  add(entry: QueuedDelivery): void;
  /** Oldest first, by `queuedAt` then `id`. */
  entries(): QueuedDelivery[];
  /** Forget one message, after it was delivered. */
  remove(id: string): void;
  /** Drop everything. For a caller that knows the queue is stale. */
  clear(): void;
  readonly size: number;
}

export function createMemoryQueue(initial: readonly QueuedDelivery[] = []): DeliveryQueue {
  const entries = new Map<string, QueuedDelivery>(initial.map((entry) => [entry.id, entry]));
  const sorted = (): QueuedDelivery[] =>
    [...entries.values()].sort(
      (left, right) => left.queuedAt.localeCompare(right.queuedAt) || left.id.localeCompare(right.id),
    );
  return {
    add(entry) {
      entries.set(entry.id, entry);
    },
    entries: sorted,
    remove(id) {
      entries.delete(id);
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

function fileNameFor(id: string): string {
  return `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`;
}

function isQueuedDelivery(value: unknown): value is QueuedDelivery {
  if (value === null || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  const to = entry.to as Record<string, unknown> | undefined;
  return (
    typeof entry.id === 'string' &&
    typeof entry.route === 'string' &&
    typeof entry.text === 'string' &&
    typeof entry.sourceMessageId === 'string' &&
    typeof entry.queuedAt === 'string' &&
    typeof entry.attempts === 'number' &&
    to !== undefined &&
    typeof to === 'object' &&
    typeof to.service === 'string' &&
    typeof to.conversationId === 'string'
  );
}

/**
 * A directory of `*.json` entries. A file that cannot be read is reported once
 * through `onBadEntry` and skipped, because one damaged entry must not stop the
 * rest of the queue from being delivered.
 */
export function createFileQueue(
  directory: string,
  options: { readonly onBadEntry?: (file: string, reason: string) => void } = {},
): DeliveryQueue {
  const report = options.onBadEntry;

  const readEntry = (file: string): QueuedDelivery | undefined => {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (isQueuedDelivery(parsed)) return parsed;
      report?.(file, 'not a queued delivery');
      return undefined;
    } catch (err) {
      report?.(file, err instanceof Error ? err.message : 'unreadable');
      return undefined;
    }
  };

  const list = (): QueuedDelivery[] => {
    let names: string[];
    try {
      names = fs.readdirSync(directory).filter((name) => name.endsWith('.json'));
    } catch {
      return [];
    }
    const entries: QueuedDelivery[] = [];
    for (const name of names) {
      const entry = readEntry(path.join(directory, name));
      if (entry) entries.push(entry);
    }
    return entries.sort(
      (left, right) => left.queuedAt.localeCompare(right.queuedAt) || left.id.localeCompare(right.id),
    );
  };

  const fileFor = (id: string): string => path.join(directory, fileNameFor(id));

  return {
    add(entry) {
      fs.mkdirSync(directory, { recursive: true });
      const target = fileFor(entry.id);
      const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
      try {
        fs.writeFileSync(temporary, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
        fs.renameSync(temporary, target);
      } catch (err) {
        fs.rmSync(temporary, { force: true });
        const reason = err instanceof Error ? err.message : 'write failed';
        throw new BridgeError(`cannot queue a message in ${directory}: ${reason}`, 'config');
      }
    },
    entries: list,
    remove(id) {
      fs.rmSync(fileFor(id), { force: true });
    },
    clear() {
      for (const entry of list()) fs.rmSync(fileFor(entry.id), { force: true });
    },
    get size() {
      return list().length;
    },
  };
}
