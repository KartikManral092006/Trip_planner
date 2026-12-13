import { readFileSync } from 'node:fs';
import { buildUserAgent, loadConfig } from '../../src/config.ts';
import { createPrismaClient } from '../../src/db.ts';
import { AppError } from '../../src/http/errors.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { appVersion } from '../../src/lib/version.ts';
import { createLiveProviders } from '../../src/providers/live.ts';
import { createPlanService } from '../../src/services/planService.ts';
import { describeReport, listTripPlaces, printable, readDraftFile } from './planTool.ts';

/*
 * Development only: build a plan by hand (PLAN.md section 14, Phase 3), before the agent
 * exists. Run from server/:
 *
 *   npm run plan:places -- <tripId>
 *       Lists places already stored near the trip, with their IDs. No requests are sent:
 *       search for more places through GET /api/trips/:tripId/places/search first.
 *
 *   npm run plan:create -- <tripId> <plan.json>
 *       Saves the file as a new draft version and prints the validator's report. Travel
 *       times and forecasts come from the live services (cached and rate limited).
 *
 * A plan file looks like this (day 1 is the trip's start date; times are local):
 *
 *   { "days": [ { "dayNo": 1, "items": [
 *       { "placeId": "<id>", "start": "09:00", "end": "10:30", "outdoor": false },
 *       { "placeId": "<id>", "start": "11:00", "end": "12:00", "outdoor": true,
 *         "travelFromPrevious": "walking", "notes": "optional" } ] } ] }
 *
 * Costs are not part of the file: members enter them with PATCH /api/plan-items/:id.
 */

const USAGE = `Usage:
  npm run plan:places -- <tripId>
  npm run plan:create -- <tripId> <plan.json>`;

const config = loadConfig();
if (config.NODE_ENV === 'production') {
  console.error('This script is for development only and does not run in production.');
  process.exit(1);
}

const [command, tripId, file] = process.argv.slice(2);
if (!tripId || (command !== 'places' && command !== 'create') || (command === 'create' && !file)) {
  console.error(USAGE);
  process.exit(2);
}

const prisma = createPrismaClient(config.DATABASE_URL);
try {
  const trip = await prisma.trip.findUnique({ where: { id: tripId } });
  if (!trip) throw new Error(`No trip has the ID ${tripId}.`);

  if (command === 'places') {
    const places = await listTripPlaces(prisma, tripId);
    console.log(`${places.length} stored places near ${printable(trip.destinationName)}:`);
    for (const place of places) {
      console.log(
        `${place.id}  ${String(place.km).padStart(5)} km  ${printable(place.name)} (${place.category})`,
      );
    }
  } else {
    const read = readDraftFile(readFileSync(String(file), 'utf8'));
    if ('problems' in read) {
      console.error(
        ['The plan file has problems:', ...read.problems.map((p) => `  - ${p}`)].join('\n'),
      );
      process.exitCode = 1;
    } else {
      const logger = createLogger();
      const providers = createLiveProviders({
        prisma,
        logger,
        userAgent: buildUserAgent(config, appVersion()),
        orsApiKey: config.ORS_API_KEY,
      });
      const plans = createPlanService({
        prisma,
        routing: providers.routing,
        weather: providers.weather,
      });
      const plan = await plans.createDraftPlan(tripId, read.draft);
      console.log(
        [
          `Saved version ${plan.versionNo} of the plan for "${printable(trip.title)}" (${plan.status}).`,
          ...describeReport(plan.validation),
          `Read it back: GET /api/plans/${plan.id}`,
        ].join('\n'),
      );
    }
  }
} catch (error) {
  if (error instanceof AppError) {
    console.error(
      `${error.message} ${error.details === undefined ? '' : JSON.stringify(error.details)}`,
    );
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
