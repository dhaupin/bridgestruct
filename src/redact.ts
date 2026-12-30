/**
 * Redaction. Every string that leaves the process (stdout, stderr, an error
 * message) passes through here.
 *
 * Two passes. The first removes the secrets this call already knows by value:
 * the service key and any session key seen on the call. The second removes
 * token shapes: headers, query parameters, JSON secret fields, known token
 * prefixes, JWTs and long mixed-case random strings. The shape pass is
 * `@creadev.org/log`'s `redactString`, extended here with the shapes agent
 * service payloads carry (`X-Session-API-Key`, `session_api_key`, `sk-`,
 * `AIza`, long mixed-case strings) that the component does not cover.
 *
 * A plain 32-character lowercase hex id (a conversation id) is not a token and
 * stays readable.
 */
import { REDACTED as LOG_REDACTED, redactString as redactShapes } from '@creadev.org/log';

export const REDACTED = LOG_REDACTED;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PATTERNS: readonly { readonly pattern: RegExp; readonly replace: string }[] = [
  { pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, replace: `$1 ${REDACTED}` },
  {
    pattern:
      /\b(Authorization|X-Session-API-Key|X-API-Key|Api-Key)(\s*[:=]\s*)(?!["']?(?:Bearer|Basic)\b)["']?[^\s"',;}]+/gi,
    replace: `$1$2${REDACTED}`,
  },
  {
    pattern: /([?&](?:token|api_key|apikey|key|access_token|session_api_key|secret|password)=)[^&\s"']+/gi,
    replace: `$1${REDACTED}`,
  },
  {
    pattern: /((?:session_api_key|api_key|apikey|access_token|authorization|password|secret|key)"\s*:\s*")[^"]*/gi,
    replace: `$1${REDACTED}`,
  },
  {
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{8,}|sk_oh_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]{10,}|glpat-[A-Za-z0-9_-]{10,}|npm_[A-Za-z0-9]{20,})\b/g,
    replace: REDACTED,
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: REDACTED,
  },
  {
    pattern:
      /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-]))(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}/g,
    replace: REDACTED,
  },
];

export function redactString(input: string, secrets: readonly string[] = []): string {
  let output = input;
  for (const secret of secrets) {
    if (secret.length < 4) continue;
    output = output.replace(new RegExp(escapeRegExp(secret), 'g'), REDACTED);
  }
  for (const { pattern, replace } of PATTERNS) {
    output = output.replace(pattern, replace);
  }
  return redactShapes(output, { maxString: 1_000_000 });
}

export function redactError(error: unknown, secrets: readonly string[] = []): Error {
  if (error instanceof Error) {
    const clean = new Error(redactString(error.message, secrets));
    clean.name = error.name;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') (clean as Error & { code?: string }).code = code;
    return clean;
  }
  return new Error(redactString(String(error), secrets));
}
