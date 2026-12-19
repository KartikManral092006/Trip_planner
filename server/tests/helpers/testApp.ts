import type { Express } from 'express';
import request from 'supertest';
import { expect, inject } from 'vitest';
import type { LlmClient } from '../../src/agent/llm.ts';
import { AGENT_SETTINGS, type AgentSettings } from '../../src/agent/settings.ts';
import { createApp } from '../../src/app.ts';
import { createPrismaClient, type PrismaClient } from '../../src/db.ts';
import { createEventBus } from '../../src/events/bus.ts';
import { createLogger, type Logger } from '../../src/lib/logger.ts';
import { CSRF_HEADER } from '../../src/middleware/csrf.ts';
import type { RateLimitSettings } from '../../src/middleware/rateLimit.ts';
import type { PlaceProvider } from '../../src/providers/places.ts';
import { estimateOnlyRouting, type RoutingProvider } from '../../src/providers/routing.ts';
import type { WeatherProvider } from '../../src/providers/weather.ts';
import { createServices, type Services } from '../../src/services/index.ts';
import { createPlanService } from '../../src/services/planService.ts';
import { scriptedWeather } from './fakeWeather.ts';
import { createRecordedPlaceProvider } from './recordedPlaces.ts';

/*
 * Shared setup for API tests: a real Express app on the test database, offline providers
 * (recorded places, estimated travel times, scripted weather) and a silent logger.
 * Nothing here calls an external service.
 */

export const TEST_ORIGIN = 'http://localhost:5173';
export const TEST_PASSWORD = 'correct horse battery staple';

// Generous limits so ordinary tests never hit them; rate-limit tests pass their own.
const RELAXED_LIMITS: RateLimitSettings = {
  general: { windowMs: 60_000, limit: 10_000 },
  auth: { windowMs: 60_000, limit: 10_000 },
  placeSearch: { windowMs: 60_000, limit: 10_000 },
  agentRuns: { windowMs: 60_000, limit: 10_000 },
};

let prisma: PrismaClient | undefined;

export function testPrisma(): PrismaClient {
  return (prisma ??= createPrismaClient(inject('databaseUrl')));
}

/** Empties every table. Test files run one at a time (see vitest.config.ts). */
export async function resetDatabase(): Promise<void> {
  await testPrisma().$executeRaw`
    TRUNCATE "votes", "proposal_options", "proposals", "weather_alerts",
             "agent_steps", "trip_messages", "agent_runs",
             "plan_legs", "plan_items", "plans", "category_budgets", "invites",
             "trip_members", "trips", "users", "places", "api_cache", "provider_slots" CASCADE`;
}

export async function disconnect(): Promise<void> {
  await prisma?.$disconnect();
  prisma = undefined;
}

export interface TestProviders {
  placeProvider?: PlaceProvider;
  routingProvider?: RoutingProvider;
  weatherProvider?: WeatherProvider;
}

export interface BuildOptions extends TestProviders {
  /** Rate limits: only the ones a test sets; the rest stay relaxed. */
  rateLimits?: Partial<RateLimitSettings>;
  /** A scripted language model (tests/agent/mockLlm.ts); none: the assistant is off. */
  llm?: LlmClient | null;
  agentSettings?: Partial<AgentSettings>;
  heartbeatMs?: number;
  /** Where log lines go (tests/helpers/logs.ts records them); silent by default. */
  logger?: Logger;
  /** A built web app's folder to serve, as in production (D95); none by default. */
  webDist?: string;
}

/** The app and its services, for tests that also drive the agent runner or event bus. */
export function buildAppWithServices(options: BuildOptions = {}): {
  app: Express;
  services: Services;
} {
  const prisma = testPrisma();
  const logger = options.logger ?? createLogger({ silent: true });
  const providers = {
    placeProvider: options.placeProvider ?? createRecordedPlaceProvider(),
    routingProvider: options.routingProvider ?? estimateOnlyRouting,
    weatherProvider: options.weatherProvider ?? scriptedWeather(),
  };
  const services = createServices({
    appOrigin: TEST_ORIGIN,
    prisma,
    ...providers,
    llm: options.llm ?? null,
    events: createEventBus(),
    logger,
    agentSettings: { ...AGENT_SETTINGS, ...options.agentSettings },
  });
  const app = createApp({
    config: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
      APP_ORIGIN: TEST_ORIGIN,
      TRUST_PROXY: 0,
    },
    prisma,
    ...providers,
    logger,
    rateLimits: { ...RELAXED_LIMITS, ...options.rateLimits },
    services,
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.webDist === undefined ? {} : { webDist: options.webDist }),
  });
  return { app, services };
}

export function buildApp(options: BuildOptions = {}): Express {
  return buildAppWithServices(options).app;
}

/** A client that keeps cookies between requests and sends the CSRF header, like the web app. */
export function client(app: Express) {
  return request.agent(app).set(CSRF_HEADER, '1');
}
export type Client = ReturnType<typeof client>;

export interface TestUser {
  id: string;
  email: string;
  displayName: string;
}

let userCounter = 0;

/** Registers a new user and returns a signed-in client for them. */
export async function signUp(
  app: Express,
  displayName = 'Asha',
): Promise<{ agent: Client; user: TestUser }> {
  userCounter += 1;
  const agent = client(app);
  const res = await agent.post('/api/auth/register').send({
    email: `${displayName.toLowerCase()}.${userCounter}@example.test`,
    password: TEST_PASSWORD,
    displayName,
  });
  expect(res.status).toBe(201);
  return { agent, user: res.body.user as TestUser };
}

export const KYOTO_TRIP = {
  title: 'Kyoto in spring',
  destination: 'Kyoto', // exactly one recorded match
  startDate: '2027-04-02',
  endDate: '2027-04-05',
};

/** Creates a Kyoto trip owned by the client's user and returns its ID. */
export async function createTrip(agent: Client, overrides: Partial<typeof KYOTO_TRIP> = {}) {
  const res = await agent.post('/api/trips').send({ ...KYOTO_TRIP, ...overrides });
  expect(res.status).toBe(201);
  return res.body.trip.id as string;
}

/** The owner creates an invite with the given role and the member accepts it. */
export async function addMember(
  owner: Client,
  tripId: string,
  member: Client,
  role: 'editor' | 'viewer',
): Promise<void> {
  const invite = await owner.post(`/api/trips/${tripId}/invites`).send({ role });
  expect(invite.status).toBe(201);
  const accepted = await member.post(`/api/invites/${invite.body.invite.token}/accept`);
  expect(accepted.status).toBe(201);
}

/**
 * The plan service on the test database. No route creates a plan (the agent does), so
 * tests create drafts through the service, as the development script does.
 */
export function testPlanService(options: Omit<TestProviders, 'placeProvider'> = {}) {
  return createPlanService({
    prisma: testPrisma(),
    routing: options.routingProvider ?? estimateOnlyRouting,
    weather: options.weatherProvider ?? scriptedWeather(),
  });
}

/** Real places from the recorded Kyoto museum search, stored through the search route. */
export async function searchMuseums(agent: Client, tripId: string) {
  const res = await agent.get(`/api/trips/${tripId}/places/search?category=museum`);
  expect(res.status).toBe(200);
  return res.body.places as {
    id: string;
    name: string;
    category: string;
    lat: number;
    lon: number;
  }[];
}
