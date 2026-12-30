import fs from 'node:fs';
import path from 'node:path';
import { BridgeError } from './types.ts';
import type { EnvMap, Platform } from './types.ts';

/** `openhands` -> `BRIDGESTRUCT_OPENHANDS_KEY`, `kilo-cloud` -> `BRIDGESTRUCT_KILO_CLOUD_KEY`. */
export function envVarFor(service: string): string {
  return `BRIDGESTRUCT_${service.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_KEY`;
}

export interface KeyLookupOptions {
  readonly env?: EnvMap;
  readonly homedir?: string;
  readonly platform?: Platform;
  readonly appData?: string;
  /** Override the config folder itself. The file is always `keys.json` inside it. */
  readonly configDir?: string;
  readonly warn?: (message: string) => void;
}

export interface KeyResult {
  readonly key: string;
  readonly source: 'env' | 'file';
  readonly file?: string;
}

function homeOf(options: KeyLookupOptions): string {
  return options.homedir ?? process.env.HOME ?? process.env.USERPROFILE ?? '';
}

/**
 * Config file path. `~/.config/bridgestruct/keys.json` on Linux and macOS;
 * `%APPDATA%\bridgestruct\keys.json` on Windows.
 */
export function configFilePath(options: KeyLookupOptions = {}): string {
  if (options.configDir) return path.join(options.configDir, 'keys.json');
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    const appData =
      options.appData ??
      options.env?.APPDATA ??
      path.join(homeOf(options), 'AppData', 'Roaming');
    return path.join(appData, 'bridgestruct', 'keys.json');
  }
  return path.join(homeOf(options), '.config', 'bridgestruct', 'keys.json');
}

function warnOpenPermissions(file: string, options: KeyLookupOptions): void {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return;
  let mode: number;
  try {
    mode = fs.statSync(file).mode;
  } catch {
    return;
  }
  if ((mode & 0o077) !== 0) {
    const octal = (mode & 0o777).toString(8).padStart(3, '0');
    const warn = options.warn ?? ((message: string) => process.stderr.write(`bridgestruct: warning: ${message}\n`));
    warn(`${file} has mode ${octal} and other users can read it. Run chmod 600 ${file}`);
  }
}

/**
 * Look up a service key. Environment variable first, then the config file.
 * A missing key returns `undefined`; the value is never included in an error.
 */
export function lookupKey(service: string, options: KeyLookupOptions = {}): KeyResult | undefined {
  const env = options.env ?? process.env;
  const envName = envVarFor(service);
  const fromEnv = env[envName];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return { key: fromEnv.trim(), source: 'env' };
  }

  const file = configFilePath(options);
  if (!fs.existsSync(file)) return undefined;
  warnOpenPermissions(file, options);

  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'read failed';
    throw new BridgeError(`cannot read ${file}: ${reason}`, 'config');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Do not echo the parser message: it can quote the file content, which holds keys.
    throw new BridgeError(`${file} is not valid JSON`, 'config');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeError(`${file} must contain a JSON object`, 'config');
  }

  const entry = (parsed as Record<string, unknown>)[service];
  const value =
    typeof entry === 'string'
      ? entry
      : entry !== null && typeof entry === 'object' && typeof (entry as Record<string, unknown>).key === 'string'
        ? ((entry as Record<string, unknown>).key as string)
        : undefined;
  if (value === undefined || value.trim() === '') return undefined;
  return { key: value.trim(), source: 'file', file };
}
