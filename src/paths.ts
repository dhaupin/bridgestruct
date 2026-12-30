/** Where bridgestruct keeps its own state: beside the key file, one folder. */
import path from 'node:path';
import { configFilePath } from './keys.ts';
import type { KeyLookupOptions } from './keys.ts';

/** `~/.config/bridgestruct` on Linux and macOS, `%APPDATA%\bridgestruct` on Windows. */
export function stateDir(options: KeyLookupOptions = {}): string {
  return path.dirname(configFilePath(options));
}

/** Cursors and the pending queue live beside `keys.json`, so one folder is the whole state. */
export function cursorFilePath(options: KeyLookupOptions = {}): string {
  return path.join(stateDir(options), 'cursors.json');
}

export function queueDirPath(options: KeyLookupOptions = {}): string {
  return path.join(stateDir(options), 'queue');
}
