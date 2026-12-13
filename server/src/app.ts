import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { createSessionService } from './auth/sessions.ts';
import type { Config } from './config.ts';
import type { PrismaClient } from './db.ts';
import { errorHandler, notFoundHandler, redactPath } from './http/errorHandler.ts';
import type { Logger } from './lib/logger.ts';
import { authenticate, requireAuth } from './middleware/auth.ts';
import { csrfProtection } from './middleware/csrf.ts';
import {
  createRateLimiter,
  DEFAULT_RATE_LIMITS,
  type RateLimitSettings,
} from './middleware/rateLimit.ts';
import { requestId } from './middleware/requestId.ts';
import type { PlaceProvider } from './providers/places.ts';
import type { RoutingProvider } from './providers/routing.ts';
import type { WeatherProvider } from './providers/weather.ts';
import { authRoutes } from './routes/auth.ts';
import { budgetRoutes } from './routes/budgets.ts';
import { healthRoutes } from './routes/health.ts';
import { inviteRoutes, tripInviteRoutes } from './routes/invites.ts';
import { memberRoutes } from './routes/members.ts';
import { placeRoutes } from './routes/places.ts';
import { planItemRoutes, planRoutes, tripPlanRoutes } from './routes/plans.ts';
import { tripRoutes } from './routes/trips.ts';
import { createAuthService } from './services/authService.ts';
import { createBudgetService } from './services/budgetService.ts';
import { createInviteService } from './services/inviteService.ts';
import { createMemberService } from './services/memberService.ts';
import { createPlaceService } from './services/placeService.ts';
import { createPlanService } from './services/planService.ts';
import { createTripService } from './services/tripService.ts';

export interface AppDeps {
  config: Pick<Config, 'NODE_ENV' | 'JWT_SECRET' | 'APP_ORIGIN' | 'TRUST_PROXY'>;
  prisma: PrismaClient;
  placeProvider: PlaceProvider;
  routingProvider: RoutingProvider;
  weatherProvider: WeatherProvider;
  logger: Logger;
  rateLimits?: RateLimitSettings;
}

/**
 * Builds the Express app from its dependencies. Tests call this with a test database,
 * offline providers and a silent logger; src/main.ts calls it for real.
 */
export function createApp(deps: AppDeps): Express {
  const { config, prisma, placeProvider, routingProvider, weatherProvider, logger } = deps;
  const rateLimits = deps.rateLimits ?? DEFAULT_RATE_LIMITS;

  const sessions = createSessionService({
    secret: config.JWT_SECRET,
    secureCookies: config.NODE_ENV === 'production',
  });
  const authService = createAuthService({ prisma });
  const tripService = createTripService({ prisma, placeProvider });
  const memberService = createMemberService({ prisma });
  const inviteService = createInviteService({ prisma, appOrigin: config.APP_ORIGIN });
  const budgetService = createBudgetService({ prisma });
  const placeService = createPlaceService({ prisma, placeProvider });
  const planService = createPlanService({
    prisma,
    routing: routingProvider,
    weather: weatherProvider,
  });

  const app = express();
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(requestId());
  app.use((req, res, next) => {
    const started = performance.now();
    res.on('finish', () => {
      logger.info('request', {
        requestId: req.requestId,
        method: req.method,
        path: redactPath(req.originalUrl),
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
      });
    });
    next();
  });
  app.use(helmet());

  // Before the rate limiter, so uptime checks are never throttled.
  app.use('/api', healthRoutes({ prisma }));

  const api = express.Router();
  api.use(createRateLimiter(rateLimits.general));
  api.use((_req, res, next) => {
    // Responses are per user; no browser or proxy should cache them.
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(csrfProtection(config.APP_ORIGIN));
  api.use(express.json({ limit: '100kb' }));
  api.use(cookieParser());
  api.use(authenticate({ prisma, sessions }));

  api.use(
    '/auth',
    authRoutes({ authService, sessions, authLimiter: createRateLimiter(rateLimits.auth) }),
  );
  api.use('/invites', inviteRoutes({ inviteService }));
  api.use('/trips', requireAuth, tripRoutes({ prisma, tripService }));
  api.use('/trips/:tripId/members', requireAuth, memberRoutes({ prisma, memberService }));
  api.use('/trips/:tripId/invites', requireAuth, tripInviteRoutes({ prisma, inviteService }));
  api.use('/trips/:tripId/category-budgets', requireAuth, budgetRoutes({ prisma, budgetService }));
  api.use(
    '/trips/:tripId/places',
    requireAuth,
    placeRoutes({
      prisma,
      placeService,
      searchLimiter: createRateLimiter(rateLimits.placeSearch),
    }),
  );

  api.use('/trips/:tripId/plans', requireAuth, tripPlanRoutes({ prisma, planService }));
  api.use('/plans', requireAuth, planRoutes({ prisma, planService }));
  api.use('/plan-items', requireAuth, planItemRoutes({ prisma, planService }));

  app.use('/api', api);
  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
