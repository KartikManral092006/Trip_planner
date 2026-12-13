import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryCache } from '../../src/providers/cache.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import {
  CATEGORY_PHRASES,
  createNominatimProvider,
  NOMINATIM_RULE,
} from '../../src/providers/places.nominatim.ts';
import { PLACE_CATEGORIES } from '../../src/providers/places.ts';
import { createLimiter, createMemorySlotStore } from '../../src/providers/rateLimiter.ts';
import { fakeFetch, fixtureBody, jsonResponse, type Scripted } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';

/*
 * The live Nominatim client against real recorded answers (tests/fixtures/nominatim),
 * with fetch replaced: no request leaves the machine.
 */

const KYOTO_BOX = { south: 34.874916, north: 35.3212207, west: 135.559006, east: 135.878442 };
const USER_AGENT = 'Tripwise/0.1.0 (contact@example.test)';

function setup(
  script: Scripted[],
  options: { gapMs?: number; cache?: ReturnType<typeof createMemoryCache> } = {},
) {
  const fake = fakeFetch(...script);
  const { logger, lines } = recordingLogger();
  const store = createMemorySlotStore();
  const cache = options.cache ?? createMemoryCache();
  const provider = createNominatimProvider({
    http: { fetch: fake.fetch, logger, sleep: () => Promise.resolve() },
    cache,
    userAgent: USER_AGENT,
    limiter: createLimiter({
      provider: 'nominatim',
      rule: { gapMs: options.gapMs ?? 0 },
      store,
      maxWaitMs: 60_000,
    }),
  });
  return { provider, fake, lines, store, cache };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('search request', () => {
  it('asks for a bounded jsonv2 search with English names and namedetails, identifying the app', async () => {
    const { provider, fake } = setup([
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
    ]);

    await provider.search({ box: KYOTO_BOX, name: '  Kinkaku-JI ' });

    const call = fake.calls[0];
    expect(call?.url.origin + (call?.url.pathname ?? '')).toBe(
      'https://nominatim.openstreetmap.org/search',
    );
    expect(Object.fromEntries(call?.url.searchParams ?? [])).toEqual({
      q: 'kinkaku-ji',
      format: 'jsonv2',
      // x (longitude) first: west,north,east,south.
      viewbox: '135.559006,35.3212207,135.878442,34.874916',
      bounded: '1',
      limit: '20',
      namedetails: '1',
      'accept-language': 'en',
    });
    expect(new Headers(call?.init?.headers).get('User-Agent')).toBe(USER_AGENT);
  });

  it('searches a category with its bracketed special phrase', async () => {
    const { provider, fake } = setup([
      jsonResponse(fixtureBody('nominatim/search-kyoto-museum.json')),
    ]);

    await provider.search({ box: KYOTO_BOX, category: 'museum' });

    expect(fake.calls[0]?.url.searchParams.get('q')).toBe('[museum]');
  });

  it('has a bracketed phrase for every category', () => {
    expect(Object.keys(CATEGORY_PHRASES).sort()).toEqual([...PLACE_CATEGORIES].sort());
    for (const phrase of Object.values(CATEGORY_PHRASES)) expect(phrase).toMatch(/^\[[a-z ]+\]$/);
  });
});

describe('search results (recorded answers)', () => {
  it('parses a place with an English name and its local name', async () => {
    const { provider } = setup([
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
    ]);

    const [place, ...rest] = await provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' });

    expect(rest).toEqual([]);
    expect(place).toMatchObject({
      provider: 'nominatim',
      name: 'Kinkaku-ji',
      localName: '金閣寺',
      category: 'amenity:place_of_worship',
    });
    expect(place?.providerRef).toMatch(/^[NWR]\d+$/);
    expect(place?.lat).toBeCloseTo(35.0395, 3);
    expect(place?.lon).toBeCloseTo(135.7295, 3);
  });

  it('gives no local name when the place has no separate English name', async () => {
    const { provider } = setup([jsonResponse(fixtureBody('nominatim/search-kyoto-museum.json'))]);

    const places = await provider.search({ box: KYOTO_BOX, category: 'museum' });

    const japaneseOnly = places.find((place) => place.name === '泉屋博古館');
    expect(japaneseOnly?.localName).toBeNull();
    expect(places.every((place) => place.category === 'tourism:museum')).toBe(true);
  });

  it('drops roads and neighbourhoods named after a landmark', async () => {
    const raw = fixtureBody('nominatim/search-rishikesh-laxman-jhula.json') as {
      category: string;
    }[];
    expect(raw.map((r) => r.category).sort()).toEqual([
      'highway',
      'highway',
      'highway',
      'highway',
      'place',
    ]);
    const { provider } = setup([jsonResponse(raw)]);

    await expect(provider.search({ box: KYOTO_BOX, name: 'Laxman Jhula' })).resolves.toEqual([]);
  });

  it('returns [] for no match', async () => {
    const { provider } = setup([
      jsonResponse(fixtureBody('nominatim/search-rishikesh-no-match.json')),
    ]);

    await expect(provider.search({ box: KYOTO_BOX, name: 'Nowhere' })).resolves.toEqual([]);
  });

  it('fails loudly when the answer changes shape, and does not cache it', async () => {
    const changed = [{ osm_type: 'node', osm_id: '123', name: 'X' }];
    const { provider, lines, cache, fake } = setup([
      jsonResponse(changed),
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
    ]);

    await expect(provider.search({ box: KYOTO_BOX, name: 'x' })).rejects.toMatchObject({
      kind: 'bad_response',
    });
    expect(
      lines.some((line) => line.level === 'error' && line.message.includes('unexpected shape')),
    ).toBe(true);
    expect(cache.size()).toBe(0);

    // The next identical search asks the service again.
    await expect(provider.search({ box: KYOTO_BOX, name: 'x' })).resolves.toHaveLength(1);
    expect(fake.calls).toHaveLength(2);
  });
});

describe('cache', () => {
  it('answers a repeated search from the cache without a request', async () => {
    const { provider, fake } = setup([
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
    ]);

    const first = await provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' });
    const second = await provider.search({ box: KYOTO_BOX, name: ' kinkaku-ji' });

    expect(fake.calls).toHaveLength(1);
    expect(second.map((p) => p.providerRef)).toEqual(first.map((p) => p.providerRef));
  });

  it('shares entries between clients: the key covers the request, not the headers', async () => {
    const cache = createMemoryCache();
    const a = setup([jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json'))], {
      cache,
    });
    const b = setup([], { cache });

    await a.provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' });
    await b.provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' });

    expect(a.fake.calls).toHaveLength(1);
    expect(b.fake.calls).toHaveLength(0);
  });
});

describe('when Nominatim refuses us', () => {
  it.each([403, 429])(
    'stops calling it after HTTP %i, and logs an error for a human',
    async (status) => {
      const { provider, fake, store, lines } = setup([jsonResponse({ error: 'blocked' }, status)]);

      const error = await provider
        .search({ box: KYOTO_BOX, name: 'a' })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ kind: 'blocked', status });
      expect(store.blocked.get('nominatim')).toContain(`HTTP ${status}`);
      expect(lines.some((line) => line.level === 'error')).toBe(true);

      // A different search is refused without sending anything.
      await expect(provider.search({ box: KYOTO_BOX, name: 'b' })).rejects.toMatchObject({
        kind: 'blocked',
      });
      await expect(provider.geocode('Kyoto')).rejects.toMatchObject({ kind: 'blocked' });
      expect(fake.calls).toHaveLength(1);
    },
  );

  it('still retries a server error (5xx), which is not a refusal', async () => {
    const { provider, fake, store } = setup([
      jsonResponse({}, 503),
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
    ]);

    await expect(provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' })).resolves.toHaveLength(1);
    expect(fake.calls).toHaveLength(2);
    expect(store.blocked.size).toBe(0);
  });
});

describe('rate', () => {
  it('starts two uncached requests at least 1.1 s apart', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-13T10:00:00Z') });
    const fake = fakeFetch(
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
      jsonResponse(fixtureBody('nominatim/search-kyoto-museum.json')),
    );
    const sentAt: number[] = [];
    const timedFetch: typeof fetch = (input, init) => {
      sentAt.push(Date.now());
      return fake.fetch(input, init);
    };
    const provider = createNominatimProvider({
      http: { fetch: timedFetch, logger: recordingLogger().logger },
      cache: createMemoryCache(),
      userAgent: USER_AGENT,
      limiter: createLimiter({
        provider: 'nominatim',
        rule: NOMINATIM_RULE,
        store: createMemorySlotStore(),
        maxWaitMs: 60_000,
      }),
    });

    const both = Promise.all([
      provider.search({ box: KYOTO_BOX, name: 'Kinkaku-ji' }),
      provider.search({ box: KYOTO_BOX, category: 'museum' }),
    ]);
    await vi.advanceTimersByTimeAsync(2000);
    await both;

    expect(sentAt).toHaveLength(2);
    expect((sentAt[1] ?? 0) - (sentAt[0] ?? 0)).toBeGreaterThanOrEqual(1100);
  });
});

describe('geocode', () => {
  it('asks for at most 5 matches in English and returns them as candidates', async () => {
    const recorded = JSON.parse(
      readFileSync(new URL('../fixtures/nominatim/geocode.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const { provider, fake } = setup([jsonResponse(recorded.kyoto)]);

    const candidates = await provider.geocode(' Kyoto ');

    expect(Object.fromEntries(fake.calls[0]?.url.searchParams ?? [])).toEqual({
      q: 'kyoto',
      format: 'jsonv2',
      limit: '5',
      'accept-language': 'en',
    });
    expect(candidates.map((c) => c.ref)).toEqual(['nominatim:R357794']);
  });
});
