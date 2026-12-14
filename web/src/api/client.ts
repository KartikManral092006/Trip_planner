/*
 * The one place the web app talks to the API (server/src/routes). Every request:
 * - goes to /api on the same origin, so the session cookie is sent (Vite forwards it in
 *   development, Express serves both in production: D5);
 * - sends X-Tripwise-CSRF: 1 when it changes something, as the API requires (D18);
 * - turns failures into an ApiError whose message can be shown to the user.
 */

export const CSRF_HEADER = 'X-Tripwise-CSRF';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** The API's error answer: { error: { code, message, details? } } (errorHandler.ts). */
interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export class ApiError extends Error {
  /** HTTP status, or 0 when the server could not be reached at all. */
  readonly status: number;
  /** The API's error code, such as "EMAIL_TAKEN", or one of this file's own. */
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /**
   * The first problem reported for each field of a VALIDATION_ERROR answer, keyed by the
   * field's path ("password", "days.0.items.1.start").
   */
  fieldErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (this.code !== 'VALIDATION_ERROR' || !Array.isArray(this.details)) return errors;
    for (const issue of this.details as unknown[]) {
      if (isFieldIssue(issue) && !(issue.path in errors)) errors[issue.path] = issue.message;
    }
    return errors;
  }
}

const isFieldIssue = (value: unknown): value is { path: string; message: string } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { path?: unknown }).path === 'string' &&
  typeof (value as { message?: unknown }).message === 'string';

function isErrorBody(value: unknown): value is ErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = value.error;
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  );
}

function parseJson(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export const NETWORK_MESSAGE = "Can't reach Tripwise. Check your connection and try again.";
export const SERVER_DOWN_MESSAGE =
  'Tripwise is not answering properly right now. Try again in a minute.';
export const UNREADABLE_MESSAGE = 'Tripwise sent an answer this page could not read.';

/**
 * Calls the API and returns its JSON answer, typed by the caller (the API is in the same
 * repository, so its shapes are known). A 204 answer returns undefined.
 */
export async function apiFetch<T>(
  path: string,
  options: { method?: HttpMethod; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers[CSRF_HEADER] = '1';

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    // A cancelled request is not a connection problem: let the caller see the abort.
    if (options.signal?.aborted) throw error;
    throw new ApiError(0, 'NETWORK', NETWORK_MESSAGE);
  }

  if (response.status === 204) return undefined as T;
  const data = parseJson(await response.text());

  if (!response.ok) {
    if (isErrorBody(data)) {
      throw new ApiError(response.status, data.error.code, data.error.message, data.error.details);
    }
    // Not the API's own answer: a proxy or the host failing (an HTML error page, say).
    throw new ApiError(
      response.status,
      'HTTP_ERROR',
      response.status >= 500 ? SERVER_DOWN_MESSAGE : UNREADABLE_MESSAGE,
    );
  }
  if (data === undefined) throw new ApiError(response.status, 'BAD_RESPONSE', UNREADABLE_MESSAGE);
  return data as T;
}
