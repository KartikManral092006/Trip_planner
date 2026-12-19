import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createScenarioTrip, withPinnedDestinations } from '../../../eval/setupScenario.ts';
import { DESTINATIONS, type Scenario } from '../../../eval/scenarios.ts';
import type { PlaceProvider } from '../../src/providers/places.ts';
import { buildAppWithServices, disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/* A scenario becomes a real trip through the app's services, with no map request (D81). */

/** The real provider stands in here: any request reaching it is recorded and refused. */
function recordingProvider() {
  const calls: string[] = [];
  const provider: PlaceProvider = {
    geocode: (query) => {
      calls.push(`geocode ${query}`);
      return Promise.reject(new Error('no map requests in this test'));
    },
    search: (search) => {
      calls.push(`search ${search.name ?? search.category}`);
      return Promise.reject(new Error('no map requests in this test'));
    },
  };
  return { calls, provider };
}

const SCENARIO: Scenario = {
  id: 'kyoto-three',
  destination: 'kyoto',
  startsInDays: 5,
  lengthDays: 3,
  currency: 'JPY',
  members: [
    { budgetPerPerson: '60000', pace: 'packed', interests: ['spiritual', 'museums_art'] },
    { budgetPerPerson: '45000.50', pace: 'relaxed', interests: ['nature'] },
    { budgetPerPerson: null, pace: 'normal', interests: [] },
  ],
  categoryBudgets: { stay: '9000', food: '4000', local_transport: null, other: null },
  request: 'Two days of temples and gardens.',
  impossible: false,
};

function setup() {
  const inner = recordingProvider();
  const { services } = buildAppWithServices({
    placeProvider: withPinnedDestinations(inner.provider),
  });
  return { services, calls: inner.calls };
}

beforeEach(resetDatabase);
afterAll(disconnect);

describe('creating a scenario trip', () => {
  it('makes the trip with the pinned destination and dates counted from the given day', async () => {
    const { services, calls } = setup();
    const trip = await createScenarioTrip(services, SCENARIO, { today: '2027-01-10', label: 'k1' });

    expect(trip).toMatchObject({ startDate: '2027-01-15', endDate: '2027-01-17' });
    const stored = await testPrisma().trip.findUniqueOrThrow({ where: { id: trip.tripId } });
    expect(stored).toMatchObject({
      ownerId: trip.ownerId,
      title: 'Evaluation: kyoto-three',
      destinationRef: DESTINATIONS.kyoto.ref,
      destLat: DESTINATIONS.kyoto.lat,
      destBboxNorth: DESTINATIONS.kyoto.bbox.north,
      currency: 'JPY',
    });
    expect(calls).toEqual([]);
  });

  it('gives every member their budget, pace and interests, the first as owner', async () => {
    const { services } = setup();
    const trip = await createScenarioTrip(services, SCENARIO, { today: '2027-01-10', label: 'k1' });

    // Each member sees only their own budget amount (D92), so read each row as its member.
    const ownRows = await Promise.all(
      trip.memberIds.map(async (id) =>
        (await services.memberService.listMembers(trip.tripId, id)).find((m) => m.userId === id),
      ),
    );
    expect(trip.memberIds).toHaveLength(3);
    expect(ownRows).toMatchObject([
      {
        role: 'owner',
        budgetPerPerson: '60000.00',
        pace: 'packed',
        interests: ['spiritual', 'museums_art'],
      },
      { role: 'editor', budgetPerPerson: '45000.50', pace: 'relaxed', interests: ['nature'] },
      { role: 'editor', budgetPerPerson: null, pace: 'normal', interests: [] },
    ]);
    expect(await services.budgetService.getBudgets(trip.tripId)).toEqual({
      stay: '9000.00',
      food: '4000.00',
      local_transport: null,
      other: null,
    });
  });

  it('names accounts by the label, so the same scenario can be set up again', async () => {
    const { services } = setup();
    const first = await createScenarioTrip(services, SCENARIO, {
      today: '2027-01-10',
      label: 'k1',
    });
    const second = await createScenarioTrip(services, SCENARIO, {
      today: '2027-01-10',
      label: 'k2',
    });

    expect(second.tripId).not.toBe(first.tripId);
    const emails = (await testPrisma().user.findMany({ select: { email: true } })).map(
      (u) => u.email,
    );
    expect(emails.sort()).toEqual(
      ['k1-1', 'k1-2', 'k1-3', 'k2-1', 'k2-2', 'k2-3'].map((n) => `eval-${n}@example.invalid`),
    );
    await expect(
      createScenarioTrip(services, SCENARIO, { today: '2027-01-10', label: 'k1' }),
    ).rejects.toThrow();
  });

  it('never looks up another destination, and passes place searches through', async () => {
    const inner = recordingProvider();
    const pinned = withPinnedDestinations(inner.provider);

    expect(await pinned.geocode('  jaipur ')).toEqual([DESTINATIONS.jaipur]);
    await expect(pinned.geocode('Goa')).rejects.toThrow(
      'only creates trips for its own destinations',
    );
    await expect(pinned.search({ name: 'museum', box: DESTINATIONS.jaipur.bbox })).rejects.toThrow(
      'no map requests',
    );
    expect(inner.calls).toEqual(['search museum']);
  });
});
