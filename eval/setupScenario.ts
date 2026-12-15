import { randomBytes } from 'node:crypto';
import { addDays, formatDateOnly, parseDateOnly } from '../server/src/domain/dates.ts';
import { normaliseQuery, type PlaceProvider } from '../server/src/providers/places.ts';
import type { Services } from '../server/src/services/index.ts';
import { DESTINATIONS, type Scenario } from './scenarios.ts';

/*
 * Turns a scenario into a real trip through the app's own services, the path a group
 * takes in the app: sign up, create the trip, join by invite, set preferences and daily
 * spending (D81). The accounts exist only for the evaluation: each password is random and
 * thrown away, so no one can sign in to them.
 */

/**
 * The place provider for the evaluation: the three destinations come from the pinned
 * answers, so creating a trip sends Nominatim nothing. Place searches (the agent's, and
 * the baseline's name lookups) go to the real provider.
 */
export function withPinnedDestinations(provider: PlaceProvider): PlaceProvider {
  const byName = new Map(
    Object.values(DESTINATIONS).map((destination) => [
      normaliseQuery(destination.name),
      destination,
    ]),
  );
  return {
    geocode(query) {
      const destination = byName.get(normaliseQuery(query));
      if (destination === undefined)
        return Promise.reject(
          new Error('The evaluation only creates trips for its own destinations.'),
        );
      return Promise.resolve([destination]);
    },
    search: (search) => provider.search(search),
  };
}

export interface ScenarioTrip {
  tripId: string;
  /** The first member's account: the owner, who sends the request. */
  ownerId: string;
  /** Every member's account, the owner first, in the scenario's order. */
  memberIds: string[];
  startDate: string;
  endDate: string;
}

export type SetupServices = Pick<
  Services,
  'authService' | 'tripService' | 'inviteService' | 'memberService' | 'budgetService'
>;

const LETTERS = 'ABCDE';

export async function createScenarioTrip(
  services: SetupServices,
  scenario: Scenario,
  options: {
    /** The UTC day the run starts, "YYYY-MM-DD": the scenario's dates count from it. */
    today: string;
    /** Unique per trip created (for example the scenario, system and attempt): it names the accounts. */
    label: string;
  },
): Promise<ScenarioTrip> {
  const destination = DESTINATIONS[scenario.destination];
  const start = addDays(parseDateOnly(options.today), scenario.startsInDays);
  const startDate = formatDateOnly(start);
  const endDate = formatDateOnly(addDays(start, scenario.lengthDays - 1));

  const memberIds: string[] = [];
  for (const [index] of scenario.members.entries()) {
    const user = await services.authService.register({
      email: `eval-${options.label}-${index + 1}@example.invalid`,
      password: randomBytes(24).toString('base64url'),
      displayName: `Evaluation member ${LETTERS[index] ?? String(index + 1)}`,
    });
    memberIds.push(user.id);
  }
  const [ownerId, ...others] = memberIds;
  if (ownerId === undefined) throw new Error('A scenario has at least two members.');

  const trip = await services.tripService.createTrip(ownerId, {
    title: `Evaluation: ${scenario.id}`,
    destination: destination.name,
    destinationRef: destination.ref,
    startDate,
    endDate,
    currency: scenario.currency,
  });

  if (others.length > 0) {
    const invite = await services.inviteService.createInvite(trip.id, ownerId, {
      role: 'editor',
      expiresInHours: 1,
      maxUses: others.length,
    });
    for (const userId of others) await services.inviteService.acceptInvite(invite.token, userId);
  }

  for (const [index, member] of scenario.members.entries()) {
    const userId = memberIds[index];
    if (userId === undefined) continue;
    await services.memberService.updateMyMembership(trip.id, userId, {
      budgetPerPerson: member.budgetPerPerson,
      pace: member.pace,
      interests: member.interests,
    });
  }
  await services.budgetService.replaceBudgets(trip.id, scenario.categoryBudgets);

  return { tripId: trip.id, ownerId, memberIds, startDate, endDate };
}
