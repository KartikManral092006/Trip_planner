import type { RequestHandler } from 'express';
import { AppError } from '../http/errors.ts';

/*
 * CSRF protection for cookie-authenticated, state-changing requests, following the OWASP
 * CSRF Prevention Cheat Sheet. Three layers:
 *
 * 1. Custom request header (primary). Every POST/PUT/PATCH/DELETE must send
 *    `X-Tripwise-CSRF: 1`. A page on another site cannot add a custom header to a
 *    cross-origin request without a CORS preflight, and this server approves none.
 * 2. Fetch Metadata and Origin (defence in depth). If the browser says the request is
 *    cross-site (Sec-Fetch-Site), or sends an Origin other than ours, it is refused.
 * 3. SameSite=Lax on the session cookie (set in auth/sessions.ts).
 *
 * Non-browser clients (curl, API tools) send neither Origin nor Sec-Fetch-Site; they
 * only need the custom header. They cannot be used for CSRF, which relies on a browser
 * attaching a victim's cookie automatically.
 */

export const CSRF_HEADER = 'X-Tripwise-CSRF';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAME_ORIGIN_FETCH_SITES = new Set(['same-origin', 'none']);

const rejected = () =>
  new AppError(403, 'CSRF_REJECTED', 'Request refused by cross-site request protection.');

export function csrfProtection(appOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();

    if (req.get(CSRF_HEADER) !== '1') return next(rejected());

    const fetchSite = req.get('Sec-Fetch-Site');
    if (fetchSite !== undefined && !SAME_ORIGIN_FETCH_SITES.has(fetchSite)) {
      return next(rejected());
    }

    // "Origin: null" (sandboxed frames, some redirects) is not our origin either.
    const origin = req.get('Origin');
    if (origin !== undefined && origin !== appOrigin) return next(rejected());

    next();
  };
}
