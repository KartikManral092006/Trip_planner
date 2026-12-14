import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.ts';
import { shouldRetry } from './queryClient.ts';
import { safeNext } from './safeNext.ts';

describe('safeNext', () => {
  it.each([
    ['/', '/'],
    ['/trips/abc', '/trips/abc'],
    ['/trips/abc?tab=plan#day-2', '/trips/abc?tab=plan#day-2'],
    ['/invite/token-123', '/invite/token-123'],
  ])('keeps the path on this site %s', (next, expected) => {
    expect(safeNext(next)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['trips'],
    ['https://evil.example/'],
    ['//evil.example/'],
    ['/\\evil.example/'],
    ['/\t/evil.example/'],
    ['/\n/evil.example/'],
    ['javascript:alert(1)'],
    ['/login'],
    ['/login?next=/trips'],
    ['/register'],
    ['/register#top'],
  ])('sends %j to the home page', (next) => {
    expect(safeNext(next)).toBe('/');
  });
});

describe('shouldRetry', () => {
  it('retries a dropped connection or a server failure, at most twice', () => {
    expect(shouldRetry(0, new ApiError(0, 'NETWORK', 'x'))).toBe(true);
    expect(shouldRetry(1, new ApiError(503, 'HTTP_ERROR', 'x'))).toBe(true);
    expect(shouldRetry(2, new ApiError(503, 'HTTP_ERROR', 'x'))).toBe(false);
    expect(shouldRetry(0, new Error('a bug or an unexpected failure'))).toBe(true);
  });

  it('does not retry an answer that will be the same next time', () => {
    expect(shouldRetry(0, new ApiError(403, 'FORBIDDEN', 'x'))).toBe(false);
    expect(shouldRetry(0, new ApiError(404, 'TRIP_NOT_FOUND', 'x'))).toBe(false);
    expect(shouldRetry(0, new ApiError(429, 'RATE_LIMITED', 'x'))).toBe(false);
  });
});
