import path from 'node:path';
import { createGroqLlm, GROQ_RULE } from './agent/llm.groq.ts';
import { createApp } from './app.ts';
import { buildUserAgent, loadConfig } from './config.ts';
import { createPrismaClient } from './db.ts';
import { startAlertListener } from './events/alertListener.ts';
import { createEventBus } from './events/bus.ts';
import { createLogger } from './lib/logger.ts';
import { appVersion } from './lib/version.ts';
import { createLiveProviders } from './providers/live.ts';
import { createLimiter, createPostgresSlotStore } from './providers/rateLimiter.ts';
import { createServices } from './services/index.ts';

// Starts the server. Loaded by index.ts only after the runtime check has passed.

const config = loadConfig();
const logger = createLogger();
const prisma = createPrismaClient(config.DATABASE_URL);
const providers = createLiveProviders({
  prisma,
  logger,
  userAgent: buildUserAgent(config, appVersion()),
  orsApiKey: config.ORS_API_KEY,
});

const llm =
  config.GROQ_API_KEY !== undefined && config.LLM_MODEL !== undefined
    ? createGroqLlm({
        apiKey: config.GROQ_API_KEY,
        model: config.LLM_MODEL,
        logger,
        limiter: createLimiter({
          provider: 'groq',
          rule: GROQ_RULE,
          store: createPostgresSlotStore(prisma),
          maxWaitMs: 30_000,
        }),
      })
    : null;
if (llm === null) {
  logger.warn('GROQ_API_KEY or LLM_MODEL is not set: the planning assistant is off');
}

const events = createEventBus();
const services = createServices({
  appOrigin: config.APP_ORIGIN,
  prisma,
  placeProvider: providers.places,
  routingProvider: providers.routing,
  weatherProvider: providers.weather,
  llm,
  events,
  logger,
});

// Runs left "running" by the previous process were cut off (PLAN.md section 9).
await services.agentRunner.recoverStaleRuns();

// The forecast job runs elsewhere; its alerts arrive through Postgres NOTIFY (D79).
const alertListener = startAlertListener({
  connectionString: config.DATABASE_URL,
  events,
  logger,
});

// In production the server also serves the built web app (D5, D95); in development
// Vite's dev server does. Resolved from this file, so the working directory does not matter.
const webDist =
  config.NODE_ENV === 'production'
    ? path.resolve(import.meta.dirname, '..', '..', 'web', 'dist')
    : undefined;

const app = createApp({
  config,
  prisma,
  placeProvider: providers.places,
  routingProvider: providers.routing,
  weatherProvider: providers.weather,
  logger,
  services,
  ...(webDist === undefined ? {} : { webDist }),
});

const server = app.listen(config.PORT, () => {
  logger.info('server started', { port: config.PORT, env: config.NODE_ENV });
});

function shutdown(signal: string) {
  logger.info('shutting down', { signal });
  // Open event streams would keep server.close() waiting; end them first.
  events.closeAll();
  void Promise.all([alertListener.stop(), services.agentRunner.shutdown()]).finally(() => {
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  });
  // Do not hang forever on open connections.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
