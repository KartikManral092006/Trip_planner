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

export function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } });
}
