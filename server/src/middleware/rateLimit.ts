import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { AppError } from '../http/errors.ts';

/*
 * Per-IP rate limits (PLAN.md section 11). The in-memory store is per process, which is
 * enough for the single-instance deployment (docs/DECISIONS.md D5). Counts reset when
 * the process restarts.
 */

export interface LimitSetting {
  windowMs: number;
  limit: number;
}

export interface RateLimitSettings {
  /** Every /api request. */
  general: LimitSetting;
  /** Login and register: strict, to slow down password guessing. */
  auth: LimitSetting;
  /** Place search: each uncached search uses a Nominatim request (1 per second, app-wide). */
  placeSearch: LimitSetting;
  /** Starting agent runs: each one spends the free language model quota (D48). */
  agentRuns: LimitSetting;
}

export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  general: { windowMs: 15 * 60 * 1000, limit: 300 },
  auth: { windowMs: 15 * 60 * 1000, limit: 10 },
  placeSearch: { windowMs: 60 * 1000, limit: 10 },
  agentRuns: { windowMs: 60 * 1000, limit: 3 },
};

export function createRateLimiter(setting: LimitSetting): RequestHandler {
  return rateLimit({
    windowMs: setting.windowMs,
    limit: setting.limit,
    standardHeaders: 'draft-8', // one combined RateLimit header
    legacyHeaders: false,
    // Hand off to the error handler so the response has the usual error shape.
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'));
    },
  });
}
