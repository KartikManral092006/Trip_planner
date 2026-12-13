/*
 * One error type for every external service, so callers (the place search route now,
 * the agent's tools in Phase 4) can tell the user something useful instead of crashing.
 */

// The language model (groq) shares the request limiter with the data services.
export type ProviderName = 'nominatim' | 'openmeteo' | 'ors' | 'groq';

export type ProviderErrorKind =
  /** No answer within the timeout. */
  | 'timeout'
  /** The connection failed (DNS, refused, reset). */
  | 'network'
  /** The service answered with an HTTP error status. */
  | 'http'
  /** The answer was not JSON, or not the shape we expect: the API may have changed. */
  | 'bad_response'
  /** The service refused us earlier (Nominatim 403/429); we stopped calling it. */
  | 'blocked'
  /** Our own daily quota for the service is used up. */
  | 'quota'
  /** So many requests are queued that this one would wait too long. */
  | 'busy'
  /** The service refused our key a moment ago; we skip it for a few minutes. */
  | 'paused';

export class ProviderError extends Error {
  override name = 'ProviderError';
  readonly provider: ProviderName;
  readonly kind: ProviderErrorKind;
  readonly status: number | undefined;
  /** Rate-limit headers from the failed answer, if the service sent any. */
  readonly rateLimit: Record<string, string> | undefined;

  constructor(
    provider: ProviderName,
    kind: ProviderErrorKind,
    message: string,
    options: { status?: number; cause?: unknown; rateLimit?: Record<string, string> } = {},
  ) {
    super(message, { cause: options.cause });
    this.provider = provider;
    this.kind = kind;
    this.status = options.status;
    this.rateLimit =
      options.rateLimit && Object.keys(options.rateLimit).length > 0
        ? options.rateLimit
        : undefined;
  }

  /** Worth trying again: the failure may be temporary. */
  get retryable(): boolean {
    return (
      this.kind === 'timeout' ||
      this.kind === 'network' ||
      (this.kind === 'http' && this.status !== undefined && this.status >= 500)
    );
  }
}
