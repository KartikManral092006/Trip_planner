import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client.ts';

/**
 * Retry a failed read only when trying again can help: the connection dropped (status 0)
 * or the server failed (5xx). A 4xx answer, such as "not a member of this trip", will be
 * the same next time. Changes (mutations) are never retried, which is TanStack's default.
 */
export function shouldRetry(failureCount: number, error: Error): boolean {
  if (failureCount >= 2) return false;
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

/**
 * An answer counts as fresh for 30 seconds, so opening a page right after the data was
 * read or saved (a trip just created, say) does not fetch it again at once.
 */
export const STALE_TIME_MS = 30_000;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: shouldRetry, staleTime: STALE_TIME_MS } },
  });
}
