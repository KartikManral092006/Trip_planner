import { buildUserAgent, loadJobConfig } from '../../src/config.ts';
import { createPrismaClient } from '../../src/db.ts';
import { runForecastCheck } from '../../src/jobs/forecastCheck.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { appVersion } from '../../src/lib/version.ts';
import { createLiveWeather } from '../../src/providers/live.ts';
import { estimateOnlyRouting } from '../../src/providers/routing.ts';
import { createPlanService } from '../../src/services/planService.ts';

/*
 * The forecast re-check, run by .github/workflows/forecast-check.yml (D79), or by hand
 * from server/:
 *
 *   npm run job:forecast
 *
 * Needs DATABASE_URL, APP_NAME and CONTACT_EMAIL. Exits with 1 when the weather service
 * failed for a trip, so the failed run shows in GitHub Actions.
 */

const config = loadJobConfig();
const logger = createLogger();
const prisma = createPrismaClient(config.DATABASE_URL);
const weather = createLiveWeather({
  prisma,
  logger,
  userAgent: buildUserAgent(config, appVersion()),
});
// The job only re-checks plans, it never saves one, so it asks no routing service.
const plans = createPlanService({ prisma, routing: estimateOnlyRouting, weather });

try {
  const result = await runForecastCheck({ prisma, weather, plans, logger });
  logger.info('forecast check finished', { ...result });
  if (result.tripsSkipped > 0) process.exitCode = 1;
} catch (error) {
  logger.error('forecast check failed', {
    error: error instanceof Error ? { name: error.name, stack: error.stack } : String(error),
  });
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
