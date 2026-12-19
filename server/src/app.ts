import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { LlmClient } from './agent/llm.ts';
import type { AgentSettings } from './agent/settings.ts';
import { createSessionService } from './auth/sessions.ts';
import type { Config } from './config.ts';
import type { PrismaClient } from './db.ts';
import { createEventBus } from './events/bus.ts';
import { errorHandler, notFoundHandler, redactPath } from './http/errorHandler.ts';
import { webAppRoutes } from './http/webApp.ts';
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
import { agentRunRoutes, tripAgentRoutes } from './routes/agent.ts';
import { authRoutes } from './routes/auth.ts';
import { budgetRoutes } from './routes/budgets.ts';
import { healthRoutes } from './routes/health.ts';
import { eventRoutes } from './routes/events.ts';
import { forecastRoutes } from './routes/forecast.ts';
import { inviteRoutes, tripInviteRoutes } from './routes/invites.ts';
import { memberRoutes } from './routes/members.ts';
import { messageRoutes } from './routes/messages.ts';
import { placeRoutes } from './routes/places.ts';
import { planItemRoutes, planRoutes, tripPlanRoutes } from './routes/plans.ts';
import { proposalRoutes, tripProposalRoutes } from './routes/proposals.ts';
import { tripRoutes } from './routes/trips.ts';
import { createServices, type Services } from './services/index.ts';

export interface AppDeps {
  config: Pick<Config, 'NODE_ENV' | 'JWT_SECRET' | 'APP_ORIGIN' | 'TRUST_PROXY'>;
  prisma: PrismaClient;
  placeProvider: PlaceProvider;
  routingProvider: RoutingProvider;
  weatherProvider: WeatherProvider;
  logger: Logger;
  rateLimits?: RateLimitSettings;
  /** The language model; null or left out: the assistant is off. */
  llm?: LlmClient | null;
  agentSettings?: AgentSettings;
  /** Built by the caller when it needs them too (main.ts); otherwise built here. */
  services?: Services;
  /** Time between event-stream heartbeats, in ms (tests shorten it). */
  heartbeatMs?: number;
  /**
   * The built web app's folder, served from the same origin (D5, D95). Left out in
   * development, where Vite's dev server serves the app.
   */
  webDist?: string;
}

/**
 * Builds the Express app from its dependencies. Tests call this with a test database,
 * offline providers and a silent logger; src/main.ts calls it for real.
 */
export function createApp(deps: AppDeps): Express {
  const { config, prisma, logger } = deps;
  const rateLimits = deps.rateLimits ?? DEFAULT_RATE_LIMITS;

  const sessions = createSessionService({
    secret: config.JWT_SECRET,
    secureCookies: config.NODE_ENV === 'production',
  });
  const services =
    deps.services ??
    createServices({
      appOrigin: config.APP_ORIGIN,
      prisma,
      placeProvider: deps.placeProvider,
      routingProvider: deps.routingProvider,
      weatherProvider: deps.weatherProvider,
      llm: deps.llm ?? null,
      events: createEventBus(),
      logger,
      ...(deps.agentSettings ? { agentSettings: deps.agentSettings } : {}),
    });
  const {
    authService,
    tripService,
    memberService,
    inviteService,
    budgetService,
    placeService,
    planService,
    proposalService,
    forecastService,
    messageService,
    agentRunner,
    events,
  } = services;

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
    authRoutes({
      authService,
      sessions,
      authLimiter: createRateLimiter(rateLimits.auth),
      agentRunner,
    }),
  );
  api.use('/invites', inviteRoutes({ inviteService }));
  api.use('/trips', requireAuth, tripRoutes({ prisma, tripService, agentRunner }));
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
  api.use('/trips/:tripId/proposals', requireAuth, tripProposalRoutes({ prisma, proposalService }));
  api.use('/proposals', requireAuth, proposalRoutes({ prisma, proposalService }));
  api.use('/trips/:tripId/forecast', requireAuth, forecastRoutes({ prisma, forecastService }));

  api.use(
    '/trips/:tripId/agent',
    requireAuth,
    tripAgentRoutes({ prisma, agentRunner, runLimiter: createRateLimiter(rateLimits.agentRuns) }),
  );
  api.use('/agent/runs', requireAuth, agentRunRoutes({ prisma, agentRunner }));
  api.use('/trips/:tripId/messages', requireAuth, messageRoutes({ prisma, messageService }));
  api.use(
    '/trips/:tripId/events',
    requireAuth,
    eventRoutes({
      prisma,
      events,
      logger,
      ...(deps.heartbeatMs === undefined ? {} : { heartbeatMs: deps.heartbeatMs }),
    }),
  );

  app.use('/api', api);
  if (deps.webDist !== undefined) app.use(webAppRoutes(deps.webDist));
  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
