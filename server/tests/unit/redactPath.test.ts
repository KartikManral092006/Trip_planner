import { describe, expect, it } from 'vitest';
import { redactPath } from '../../src/http/errorHandler.ts';

const TOKEN = 'a'.repeat(43); // the shape of a real token: 32 bytes in base64url

describe('redactPath', () => {
  it.each([
    [`/api/invites/${TOKEN}`, '/api/invites/:token'],
    [`/api/invites/${TOKEN}/accept`, '/api/invites/:token/accept'],
    [`/join/${TOKEN}`, '/join/:token'],
    [`/join/${TOKEN}?from=chat`, '/join/:token'],
  ])('hides the invite token in %s', (url, expected) => {
    expect(redactPath(url)).toBe(expected);
  });

  it.each([
    ['/api/trips/t1/invites', '/api/trips/t1/invites'],
    ['/api/trips?sort=start', '/api/trips'],
    ['/api/auth/login', '/api/auth/login'],
  ])('keeps other paths, without the query string: %s', (url, expected) => {
    expect(redactPath(url)).toBe(expected);
  });
});
