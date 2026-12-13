import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createPrismaClient } from './db.ts';
import { createLogger } from './lib/logger.ts';
import { createRecordedPlaceProvider } from './providers/places.recorded.ts';

// Starts the server. Loaded by index.ts only after the runtime check has passed.

const config = loadConfig();
const logger = createLogger();
const prisma = createPrismaClient(config.DATABASE_URL);

const app = createApp({
  config,
  prisma,
  // Phase 1 stand-in: answers from recorded Nominatim data for the three test
  // destinations only. The live Nominatim client replaces it in Phase 2.
  placeProvider: createRecordedPlaceProvider(),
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
