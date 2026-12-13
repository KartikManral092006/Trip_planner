import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { boxSizeKm, type BoundingBox } from '../../src/domain/geo.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import type { PlaceProvider, PlaceSearch } from '../../src/providers/places.ts';
import {
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  testPrisma,
  type Client,
} from '../helpers/testApp.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';

/*
 * GET /api/trips/:tripId/places/search, with real recorded Nominatim answers.
 * Membership and roles for this route are covered in tripAccess.test.ts.
 */

const search = (agent: Client, tripId: string, query: Record<string, string>) =>
  agent.get(`/api/trips/${tripId}/places/search`).query(query);

/** The recorded provider, also noting each search it receives. */
function spyingProvider() {
  const recorded = createRecordedPlaceProvider();
  const searches: PlaceSearch[] = [];
  const provider: PlaceProvider = {
    geocode: (query) => recorded.geocode(query),
    search: (params) => {
      searches.push(params);
      return recorded.search(params);
    },
  };
  return { provider, searches };
}

let agent: Client;
let tripId: string;

beforeEach(async () => {
  await resetDatabase();
  agent = (await signUp(buildApp(), 'Asha')).agent;
  tripId = await createTrip(agent);
});
afterAll(disconnect);

describe('search by name', () => {
  it('returns the place with a database ID, its local name and category', async () => {
    const res = await search(agent, tripId, { q: 'Kinkaku-ji' });

    expect(res.status).toBe(200);
    expect(res.body.places).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        name: 'Kinkaku-ji',
        localName: '金閣寺',
        category: 'amenity:place_of_worship',
        lat: expect.closeTo(35.0395, 3) as unknown,
        lon: expect.closeTo(135.7295, 3) as unknown,
        address: expect.stringContaining('Kyoto') as unknown,
      },
    ]);
  });

  it('stores each place once: a repeated search returns the same ID', async () => {
    const first = await search(agent, tripId, { q: 'Kinkaku-ji' });
    const second = await search(agent, tripId, { q: 'kinkaku-ji' });

    expect(second.body.places[0].id).toBe(first.body.places[0].id);
    await expect(testPrisma().place.count()).resolves.toBe(1);
    const stored = await testPrisma().place.findFirstOrThrow();
    expect(stored).toMatchObject({
      provider: 'nominatim',
      providerRef: expect.stringMatching(/^[NWR]\d+$/) as unknown,
    });
  });

  it('returns nothing for a name that only matches roads and neighbourhoods', async () => {
    const res = await search(agent, tripId, { q: 'Laxman Jhula' });

    expect(res.status).toBe(200);
    expect(res.body.places).toEqual([]);
    await expect(testPrisma().place.count()).resolves.toBe(0);
  });
});

describe('search by category', () => {
  it('returns at most 8 places of that category', async () => {
    const res = await search(agent, tripId, { category: 'museum' });

    expect(res.status).toBe(200);
    expect(res.body.places).toHaveLength(8); // 19 recorded matches, capped at 8
    for (const place of res.body.places as { category: string }[]) {
      expect(place.category).toBe('tourism:museum');
    }
    await expect(testPrisma().place.count()).resolves.toBe(8);
  });
});

describe('search box', () => {
  it("searches a large destination's own box, and grows a small town's box to 20 km", async () => {
    const { provider, searches } = spyingProvider();
    const app = buildApp({ placeProvider: provider });
    const user = (await signUp(app, 'Ravi')).agent;
    const kyoto = await createTrip(user);
    // Rishikesh has two recorded matches; choose the town (place:town, about 9 × 8 km).
    const created = await user.post('/api/trips').send({
      title: 'Rishikesh',
      destination: 'Rishikesh',
      destinationRef: 'nominatim:N3735821429',
      startDate: '2027-04-02',
      endDate: '2027-04-05',
    });
    expect(created.status).toBe(201);
    const rishikesh = created.body.trip.id as string;

    await search(user, kyoto, { q: 'Kinkaku-ji' });
    await search(user, rishikesh, { category: 'waterfall' });

    const [kyotoBox, rishikeshBox] = searches.map((s) => s.box) as [BoundingBox, BoundingBox];
    const kyotoTrip = await testPrisma().trip.findUniqueOrThrow({ where: { id: kyoto } });
    expect(kyotoBox).toEqual({
      south: kyotoTrip.destBboxSouth,
      west: kyotoTrip.destBboxWest,
      north: kyotoTrip.destBboxNorth,
      east: kyotoTrip.destBboxEast,
    });
    expect(boxSizeKm(rishikeshBox).heightKm).toBeCloseTo(20, 3);
    expect(boxSizeKm(rishikeshBox).widthKm).toBeCloseTo(20, 3);
  });
});

describe('validation', () => {
  it.each<{ name: string; query: Record<string, string> }>([
    { name: 'neither q nor category', query: {} },
    { name: 'both q and category', query: { q: 'Hawa Mahal', category: 'museum' } },
    { name: 'an unknown category', query: { category: 'temple' } },
    { name: 'a one-letter name', query: { q: 'a' } },
    { name: 'a name over 100 characters', query: { q: 'x'.repeat(101) } },
    { name: 'a control character', query: { q: 'Hawa\u0000Mahal' } },
    { name: 'an unknown parameter', query: { q: 'Hawa Mahal', limit: '40' } },
  ])('400 for $name', async ({ query }) => {
    const res = await search(agent, tripId, query);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('400 for a repeated parameter', async () => {
    const res = await agent.get(`/api/trips/${tripId}/places/search?q=Hawa&q=Mahal`);

    expect(res.status).toBe(400);
  });
});

describe('when the place service fails', () => {
  function failingProvider(kind: 'blocked' | 'timeout'): PlaceProvider {
    const recorded = createRecordedPlaceProvider();
    return {
      geocode: (query) => recorded.geocode(query),
      search: () =>
        Promise.reject(
          new ProviderError(
            'nominatim',
            kind,
            'internal detail: npm run providers:unblock -- nominatim',
          ),
        ),
    };
  }

  it.each(['blocked', 'timeout'] as const)(
    'answers 503 for a %s failure, without internal details',
    async (kind) => {
      const app = buildApp({ placeProvider: failingProvider(kind) });
      const user = (await signUp(app, 'Meera')).agent;
      const trip = await createTrip(user);

      const res = await search(user, trip, { q: 'Kinkaku-ji' });

      expect(res.status).toBe(503);
      expect(res.body.error).toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
        details: { provider: 'nominatim', kind },
      });
      expect(JSON.stringify(res.body)).not.toContain('npm run');
    },
  );

  it('answers 503 when geocoding a new trip fails', async () => {
    const app = buildApp({
      placeProvider: {
        geocode: () => Promise.reject(new ProviderError('nominatim', 'timeout', 'slow')),
        search: () => Promise.resolve([]),
      },
    });
    const user = (await signUp(app, 'Kabir')).agent;

    const res = await user.post('/api/trips').send({
      title: 'Kyoto',
      destination: 'Kyoto',
      startDate: '2027-04-02',
      endDate: '2027-04-05',
    });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    await expect(testPrisma().trip.count({ where: { title: 'Kyoto' } })).resolves.toBe(0);
  });
});

describe('rate limit', () => {
  it('429 once the per-IP place search limit is used up', async () => {
    const app = buildApp({ rateLimits: { placeSearch: { windowMs: 60_000, limit: 2 } } });
    const user = (await signUp(app, 'Zoya')).agent;
    const trip = await createTrip(user);

    const statuses = [];
    for (let i = 0; i < 3; i += 1)
      statuses.push((await search(user, trip, { q: 'Kinkaku-ji' })).status);

    expect(statuses).toEqual([200, 200, 429]);
  });
});
