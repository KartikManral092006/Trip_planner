import { createApp } from './app.ts';
import { buildUserAgent, loadConfig } from './config.ts';
import { createPrismaClient } from './db.ts';
import { createLogger } from './lib/logger.ts';
import { appVersion } from './lib/version.ts';
import { createLiveProviders } from './providers/live.ts';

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

const app = createApp({
  config,
  prisma,
  placeProvider: providers.places,
  routingProvider: providers.routing,
  weatherProvider: providers.weather,
  logger,
});

const server = app.listen(config.PORT, () => {
  logger.info('server started', { port: config.PORT, env: config.NODE_ENV });
});

function shutdown(signal: string) {
  logger.info('shutting down', { signal });
  server.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
  // Do not hang forever on open connections.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
