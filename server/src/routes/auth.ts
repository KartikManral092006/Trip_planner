import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import {
  characterCount,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../auth/passwordPolicy.ts';
import type { SessionService } from '../auth/sessions.ts';
import { parseInput } from '../http/validate.ts';
import { plainText } from '../http/schemas.ts';
import { currentUser, requireAuth } from '../middleware/auth.ts';
import type { AgentRunner } from '../agent/runner.ts';
import type { AuthService } from '../services/authService.ts';

const emailSchema = z.email().max(254);

const newPasswordSchema = z
  .string()
  .refine(
    (value) => characterCount(value) >= PASSWORD_MIN_LENGTH,
    `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
  )
  .refine(
    (value) => characterCount(value) <= PASSWORD_MAX_LENGTH,
    `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`,
  );

// For checking an existing password, only bound the size; the length rules apply when
// a password is chosen.
const existingPasswordSchema = z
  .string()
  .min(1)
  .max(PASSWORD_MAX_LENGTH * 4);

const registerSchema = z.strictObject({
  email: emailSchema,
  password: newPasswordSchema,
  displayName: plainText(60),
});

const loginSchema = z.strictObject({
  email: emailSchema,
  password: existingPasswordSchema,
});

const deleteAccountSchema = z.strictObject({ password: existingPasswordSchema });

export function authRoutes(deps: {
  authService: AuthService;
  sessions: SessionService;
  authLimiter: RequestHandler;
  agentRunner: Pick<AgentRunner, 'stopDeletedTripRuns'>;
}): Router {
  const { authService, sessions, authLimiter, agentRunner } = deps;
  const router = Router();

  const startSession = async (res: Response, userId: string) => {
    res.cookie(sessions.cookieName, await sessions.issue(userId), sessions.cookieOptions);
  };

  router.post('/register', authLimiter, async (req, res) => {
    const input = parseInput(registerSchema, req.body);
    const user = await authService.register(input);
    await startSession(res, user.id);
    res.status(201).json({ user });
  });

  router.post('/login', authLimiter, async (req, res) => {
    const input = parseInput(loginSchema, req.body);
    const user = await authService.login(input);
    await startSession(res, user.id);
    res.json({ user });
  });

  router.post('/logout', requireAuth, (_req, res) => {
    res.clearCookie(sessions.cookieName, sessions.clearCookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // Behind the sign-in limit: it checks a password, so it must not allow guessing (D72).
  router.delete('/me', authLimiter, requireAuth, async (req, res) => {
    const { password } = parseInput(deleteAccountSchema, req.body);
    const deletedTripIds = await authService.deleteAccount(currentUser(req).id, password);
    await agentRunner.stopDeletedTripRuns(deletedTripIds);
    res.clearCookie(sessions.cookieName, sessions.clearCookieOptions);
    res.status(204).end();
  });

  return router;
}
