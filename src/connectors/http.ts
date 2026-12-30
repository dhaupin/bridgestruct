/**
 * The dialer. The only module in bridgestruct that reaches the network.
 *
 * The transport is injected, so a test passes a function and no socket is
 * opened. `@creadev.org/api`'s `ApiClient` is not used here: it dials through
 * the global `fetch` with no injection point, and an injectable transport is
 * the one thing this layer cannot give up. Its `parseRetryAfter` is reused for
 * the same retry policy, and `@creadev.org/qos`'s `withRetry` runs the loop.
 * `@creadev.org/network` supplies the host allowlist and the private-address
 * check, which is why a misconfigured base URL cannot be pointed at metadata.
 *
 * Mutations are never retried by default: a 5xx on `send-message` may mean the
 * message was stored, and a retry would send it twice.
 */
import { parseRetryAfter } from '@creadev.org/api';
import { withRetry } from '@creadev.org/qos/retry';
import { isDomainAllowed, isPrivateAddress, setAllowedDomains } from '@creadev.org/network';
import { redactString } from '../redact.ts';
import { BridgeError, RateLimitError } from '../types.ts';

export interface HttpClientOptions {
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly retryDelayMs?: number;
  /** Hosts a request may reach. Empty means "any public host". */
  readonly allowedHosts?: readonly string[];
  /** Opt in to loopback and private addresses (a local test server). */
  readonly allowPrivateHosts?: boolean;
}

export interface HttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  /** Default: retry a GET, never retry a POST. */
  readonly retry?: boolean;
  readonly secrets?: readonly string[];
}

export interface HttpClient {
  send(request: HttpRequest): Promise<unknown>;
}

class RetryableStatus extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly snippet: string;

  constructor(status: number, snippet: string, retryAfterMs: number | null) {
    super(`HTTP ${status}`);
    this.name = 'RetryableStatus';
    this.status = status;
    this.snippet = snippet;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseBody(text: string): unknown {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createHttpClient(options: HttpClientOptions): HttpClient {
  const fetchImpl = options.fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const retries = options.retries ?? 0;
  const retryDelayMs = options.retryDelayMs ?? 500;
  const allowPrivate = options.allowPrivateHosts ?? false;
  const allowedHosts = [...(options.allowedHosts ?? [])];
  if (allowedHosts.length > 0) setAllowedDomains(allowedHosts);

  function guard(url: string, secrets: readonly string[]): void {
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      throw new BridgeError(`not a valid URL: ${redactString(url, secrets)}`, 'bad_url');
    }
    if (!allowPrivate && isPrivateAddress(url)) {
      throw new BridgeError(
        `refusing to dial the private address ${host}; set BRIDGESTRUCT_ALLOW_PRIVATE_HOSTS=1 to allow it`,
        'host_not_allowed',
      );
    }
    if (allowedHosts.length > 0 && !isDomainAllowed(url)) {
      throw new BridgeError(
        `host ${host} is not in BRIDGESTRUCT_ALLOWED_HOSTS (${allowedHosts.join(', ')})`,
        'host_not_allowed',
      );
    }
  }

  async function send(request: HttpRequest): Promise<unknown> {
    const secrets = request.secrets ?? [];
    guard(request.url, secrets);

    const attempt = async (): Promise<unknown> => {
      let response: Response;
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new BridgeError(
          redactString(`${request.method} ${request.url} failed (${reason})`, secrets),
          'network',
        );
      }

      const text = await response.text();
      const data = parseBody(text);
      const raw =
        typeof data === 'string' ? data : data === null ? '' : JSON.stringify(data);
      const snippet = raw === '' ? '' : redactString(raw.slice(0, 300), secrets);

      if (response.status === 429 || response.status >= 500) {
        throw new RetryableStatus(response.status, snippet, parseRetryAfter(response.headers.get('retry-after')));
      }
      if (!response.ok) {
        throw new BridgeError(
          `${request.method} ${redactString(request.url, secrets)} returned ${response.status}${snippet ? `: ${snippet}` : ''}`,
          'http',
          response.status,
        );
      }
      return data;
    };

    const useRetries = request.retry ?? request.method === 'GET';
    try {
      return await withRetry(attempt, {
        retries: useRetries ? retries : 0,
        baseDelayMs: retryDelayMs,
        jitter: false,
        retryableErrors: (err) =>
          err instanceof RetryableStatus || (err instanceof BridgeError && err.code === 'network'),
        delayFor: (err, _attempt, computed) =>
          err instanceof RetryableStatus && err.retryAfterMs !== null ? err.retryAfterMs : computed,
      });
    } catch (err) {
      if (err instanceof RetryableStatus) {
        const message = `${request.method} ${redactString(request.url, secrets)} returned ${err.status}${err.snippet ? `: ${err.snippet}` : ''}`;
        // A rate limit is its own outcome: a caller can park the message and
        // wait, which it cannot do with a bare "http" failure.
        if (err.status === 429) throw new RateLimitError(message, err.retryAfterMs ?? undefined);
        throw new BridgeError(message, 'http', err.status);
      }
      throw err;
    }
  }

  return { send };
}
