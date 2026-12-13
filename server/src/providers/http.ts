import type { Logger } from '../lib/logger.ts';
import { ProviderError, type ProviderName } from './errors.ts';
import { sleep, type Limiter } from './rateLimiter.ts';

/*
 * The only place that sends HTTP requests to external services (PLAN.md rule 12).
 *
 * - Every attempt waits for the service's rate limiter first.
 * - Timeout per attempt (default 10 s).
 * - At most 2 retries, with exponential backoff, on network errors, timeouts and 5xx.
 *   Never on 4xx: the same request would fail the same way, and repeating refused
 *   requests is what gets clients blocked.
 * - One log line per attempt: service, method, path (no query string, which can carry
 *   user text), status and duration. This is how a human checks the request rate.
 */

export interface HttpRequest {
  provider: ProviderName;
  url: URL;
  method?: 'GET' | 'POST';
  headers: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
  limiter: Limiter;
}

export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface HttpDeps {
  fetch: typeof globalThis.fetch;
  logger: Logger;
  timeoutMs?: number;
  maxRetries?: number;
  /** Wait before retry n (0-based) is backoffMs * 2^n. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const HTTP_DEFAULTS = { timeoutMs: 10_000, maxRetries: 2, backoffMs: 500 } as const;

/** Sends the request once, turning every failure into a ProviderError. */
async function attempt(request: HttpRequest, deps: HttpDeps, timeoutMs: number) {
  const { provider, url } = request;
  let response: Response;
  try {
    response = await deps.fetch(url, {
      method: request.method ?? 'GET',
      headers:
        request.body === undefined
          ? request.headers
          : { ...request.headers, 'Content-Type': 'application/json' },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new ProviderError(
      provider,
      timedOut ? 'timeout' : 'network',
      timedOut
        ? `${provider} did not answer within ${timeoutMs} ms.`
        : `${provider} is unreachable.`,
      { cause: error },
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new ProviderError(
      provider,
      timedOut ? 'timeout' : 'bad_response',
      timedOut ? `${provider} did not finish answering in time.` : `${provider} did not send JSON.`,
      { status: response.status, cause: error },
    );
  }

  if (!response.ok) {
    throw new ProviderError(provider, 'http', `${provider} answered HTTP ${response.status}.`, {
      status: response.status,
      cause: body,
    });
  }
  return { status: response.status, body };
}

export async function requestJson(request: HttpRequest, deps: HttpDeps): Promise<HttpResponse> {
  const timeoutMs = deps.timeoutMs ?? HTTP_DEFAULTS.timeoutMs;
  const maxRetries = deps.maxRetries ?? HTTP_DEFAULTS.maxRetries;
  const backoffMs = deps.backoffMs ?? HTTP_DEFAULTS.backoffMs;
  const wait = deps.sleep ?? sleep;
  const logFields = {
    provider: request.provider,
    method: request.method ?? 'GET',
    path: request.url.pathname,
  };

  for (let retry = 0; ; retry += 1) {
    await request.limiter.acquire();
    // When the request left, so the gap between two requests can be read off the log.
    const startedAt = new Date().toISOString();
    const started = performance.now();
    try {
      const result = await attempt(request, deps, timeoutMs);
      deps.logger.info('provider request', {
        ...logFields,
        startedAt,
        status: result.status,
        ms: Math.round(performance.now() - started),
        attempt: retry + 1,
      });
      return result;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      deps.logger.warn('provider request failed', {
        ...logFields,
        startedAt,
        kind: error.kind,
        status: error.status,
        ms: Math.round(performance.now() - started),
        attempt: retry + 1,
      });
      if (!error.retryable || retry >= maxRetries) throw error;
      await wait(backoffMs * 2 ** retry);
    }
  }
}
