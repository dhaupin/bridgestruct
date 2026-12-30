/**
 * Cursor stores for subscriptions. A poller persists the last message id it
 * delivered, so a restart resumes where it stopped instead of replaying a
 * conversation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BridgeError } from '../types.ts';
import type { MessageStore } from '../types.ts';

export function createMemoryCursorStore(initial: Record<string, string> = {}): MessageStore {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    get(key) {
      return values.get(key);
    },
    set(key, value) {
      values.set(key, value);
    },
  };
}

/**
 * A JSON file of `{ "<service>:<conversation id>": "<message id>" }`.
 *
 * One instance per path, because two bridges in one process over one file with
 * two caches is the classic lost update: the second writer rewrites a stale
 * copy. The write itself is a temporary file plus a rename, and it re-reads the
 * file first, so a second process that wrote in between is not clobbered either.
 */
const fileStores = new Map<string, MessageStore>();

export function createFileCursorStore(file: string): MessageStore {
  const resolved = path.resolve(file);
  const existing = fileStores.get(resolved);
  if (existing) return existing;

  const readFile = (): Record<string, string> => {
    if (!fs.existsSync(resolved)) return {};
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      throw new BridgeError(`${resolved} is not valid JSON; delete it or fix it`, 'config');
    }
  };

  let cache: Record<string, string> | undefined;

  const read = (): Record<string, string> => {
    cache ??= readFile();
    return cache;
  };

  const store: MessageStore = {
    get(key) {
      return read()[key];
    },
    set(key, value) {
      const values = { ...readFile(), ...read(), [key]: value };
      cache = values;
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      const temporary = `${resolved}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, resolved);
    },
  };
  fileStores.set(resolved, store);
  return store;
}
