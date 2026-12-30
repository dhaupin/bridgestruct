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

/** A JSON file of `{ "<service>:<conversation id>": "<message id>" }`. */
export function createFileCursorStore(file: string): MessageStore {
  let cache: Record<string, string> | undefined;

  const read = (): Record<string, string> => {
    if (cache) return cache;
    if (!fs.existsSync(file)) {
      cache = {};
      return cache;
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      cache =
        parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, string>)
          : {};
    } catch {
      throw new BridgeError(`${file} is not valid JSON; delete it or fix it`, 'config');
    }
    return cache;
  };

  return {
    get(key) {
      return read()[key];
    },
    set(key, value) {
      const values = { ...read(), [key]: value };
      cache = values;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, file);
    },
  };
}
