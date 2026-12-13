import { SignJWT, UnsecuredJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { createSessionService, SESSION_TTL_SECONDS } from '../../src/auth/sessions.ts';

const SECRET = 'unit-test-secret-that-is-long-enough!!';
const sessions = createSessionService({ secret: SECRET, secureCookies: false });
const key = new TextEncoder().encode(SECRET);

describe('session tokens', () => {
  it('round-trips the user ID', async () => {
    expect(await sessions.verify(await sessions.issue('user-1'))).toBe('user-1');
  });

  it('expires after seven days', async () => {
    const token = await sessions.issue('user-1');
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      iat: number;
      exp: number;
    };

    expect(payload.exp - payload.iat).toBe(SESSION_TTL_SECONDS);
  });

  it.each([
    [
      'an expired token',
      () =>
        new SignJWT({})
          .setProtectedHeader({ alg: 'HS256' })
          .setSubject('u')
          .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
          .sign(key),
    ],
    [
      'a token signed with another secret',
      () => createSessionService({ secret: 'x'.repeat(40), secureCookies: false }).issue('u'),
    ],
    [
      'an unsigned token (alg: none)',
      () => Promise.resolve(new UnsecuredJWT({ sub: 'u' }).encode()),
    ],
    [
      'a token signed with HS512',
      () =>
        new SignJWT({})
          .setProtectedHeader({ alg: 'HS512' })
          .setSubject('u')
          .sign(new TextEncoder().encode('y'.repeat(64))),
    ],
    [
      'a token without a subject',
      () => new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(key),
    ],
    ['garbage', () => Promise.resolve('not.a.jwt')],
  ])('rejects %s', async (_label, makeToken) => {
    expect(await sessions.verify(await makeToken())).toBeNull();
  });

  it('uses a __Host- cookie with Secure in production, and a plain one locally', () => {
    const production = createSessionService({ secret: SECRET, secureCookies: true });

    expect(production.cookieName).toBe('__Host-tripwise_session');
    expect(production.cookieOptions).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(sessions.cookieName).toBe('tripwise_session');
    expect(sessions.cookieOptions.secure).toBe(false);
  });
});
