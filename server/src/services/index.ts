import { createAgentRunner } from '../agent/runner.ts';
import type { LlmClient } from '../agent/llm.ts';
import type { AgentSettings } from '../agent/settings.ts';
import type { PrismaClient } from '../db.ts';
import type { EventBus } from '../events/bus.ts';
import type { Logger } from '../lib/logger.ts';
import type { PlaceProvider } from '../providers/places.ts';
import type { RoutingProvider } from '../providers/routing.ts';
import type { WeatherProvider } from '../providers/weather.ts';
import { createAuthService } from './authService.ts';
import { createBudgetService } from './budgetService.ts';
import { createForecastService } from './forecastService.ts';
import { createInviteService } from './inviteService.ts';
import { createMemberService } from './memberService.ts';
import { createMessageService } from './messageService.ts';
import { createPlaceService } from './placeService.ts';
import { createPlanService } from './planService.ts';
import { createProposalService } from './proposalService.ts';
import { createTripService } from './tripService.ts';

/*
 * Builds every service from its dependencies. The app's routes use them, and main.ts keeps
 * the agent runner to close interrupted runs at startup and stop running ones at shutdown.
 */
export function createServices(deps: {
  appOrigin: string;
  prisma: PrismaClient;
  placeProvider: PlaceProvider;
  routingProvider: RoutingProvider;
  weatherProvider: WeatherProvider;
  /** Null when no language model is configured; the assistant is then off. */
  llm: LlmClient | null;
  events: EventBus;
  logger: Logger;
  agentSettings?: AgentSettings;
}) {
  const { prisma, placeProvider, routingProvider, weatherProvider, events, logger } = deps;

  const placeService = createPlaceService({ prisma, placeProvider });
  const planService = createPlanService({
    prisma,
    routing: routingProvider,
    weather: weatherProvider,
    events,
  });
  const proposalService = createProposalService({ prisma, events });
  return {
    events,
    // Changing a fact the validator uses re-checks the trip's plans (D78).
    authService: createAuthService({ prisma, plans: planService }),
    tripService: createTripService({ prisma, placeProvider, plans: planService }),
    memberService: createMemberService({ prisma, plans: planService }),
    inviteService: createInviteService({
      prisma,
      appOrigin: deps.appOrigin,
      events,
      plans: planService,
    }),
    budgetService: createBudgetService({ prisma, plans: planService }),
    placeService,
    planService,
    proposalService,
    forecastService: createForecastService({ prisma, weather: weatherProvider }),
    messageService: createMessageService({ prisma }),
    agentRunner: createAgentRunner({
      prisma,
      llm: deps.llm,
      placeService,
      planService,
      proposalService,
      routing: routingProvider,
      weather: weatherProvider,
      events,
      logger,
      ...(deps.agentSettings ? { settings: deps.agentSettings } : {}),
    }),
  };
}

export type Services = ReturnType<typeof createServices>;
