import type { CookieOptions } from 'express';
import { jwtVerify, SignJWT } from 'jose';

/*
 * Sessions are a signed JWT (HS256) in an httpOnly cookie.
 *
 * Trade-off: a JWT cannot be revoked before it expires. Logging out deletes the cookie
 * in the browser, and every request re-loads the user, so a deleted account loses access
 * at once. A copied token would stay valid until expiry; see docs/DECISIONS.md.
 */

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface SessionService {
  readonly cookieName: string;
  readonly cookieOptions: CookieOptions;
  /** Options for clearing the cookie; Express 5 requires them to match the original. */
  readonly clearCookieOptions: CookieOptions;
  issue(userId: string): Promise<string>;
  /** Returns the user ID, or null for a missing, expired, tampered or foreign token. */
  verify(token: string): Promise<string | null>;
}

export function createSessionService(options: {
  secret: string;
  secureCookies: boolean;
}): SessionService {
  const key = new TextEncoder().encode(options.secret);
  const clearCookieOptions: CookieOptions = {
    httpOnly: true, // JavaScript in the page cannot read the token
    secure: options.secureCookies, // sent over HTTPS only (production)
    sameSite: 'lax', // not sent on cross-site POSTs; defence in depth for CSRF
    path: '/',
  };

  return {
    // The __Host- prefix makes browsers insist on Secure, Path=/ and no Domain, so a
    // sibling subdomain cannot plant or overwrite the cookie. It requires HTTPS, so it
    // is used in production only.
    cookieName: options.secureCookies ? '__Host-tripwise_session' : 'tripwise_session',
    cookieOptions: { ...clearCookieOptions, maxAge: SESSION_TTL_SECONDS * 1000 },
    clearCookieOptions,

    issue(userId) {
      return new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(userId)
        .setIssuedAt()
        .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
        .sign(key);
    },

    async verify(token) {
      try {
        // Pinning the algorithm stops a token from choosing a weaker one ("alg: none").
        const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
        return typeof payload.sub === 'string' ? payload.sub : null;
      } catch {
        return null;
      }
    },
  };
}
