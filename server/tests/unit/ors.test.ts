import { describe, expect, it } from 'vitest';
import { cacheKey, createMemoryCache } from '../../src/providers/cache.ts';
import { createLimiter, createMemorySlotStore } from '../../src/providers/rateLimiter.ts';
import {
  createOrsRouting,
  REFUSAL_PAUSE_MS,
  routeRequest,
} from '../../src/providers/routing.ors.ts';
import { estimateLeg, withEstimateFallback, type RoutePoint } from '../../src/providers/routing.ts';
import { fakeFetch, fixtureBody, jsonResponse, type Scripted } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';

/*
 * The openrouteservice client with fetch replaced. Every answer used here was observed
 * from the real service (tests/fixtures/ors). A successful route and a "no route" answer
 * have not been recorded yet: the key is refused access (D36). Those tests are listed as
 * todo and are written once real answers are recorded; no answer is made up.
 */

const API_KEY = 'test-key-0123456789';
const kinkakuji: RoutePoint = { placeId: 'place-a', lat: 35.0394, lon: 135.7292 };
const koryoMuseum: RoutePoint = { placeId: 'place-b', lat: 35.0543, lon: 135.7508 };
const refused = () => jsonResponse(fixtureBody('ors/error-access-disallowed.json'), 403);

function setup(...script: Scripted[]) {
  const fake = fakeFetch(...script);
  const { logger, lines } = recordingLogger();
  const cache = createMemoryCache();
  const store = createMemorySlotStore();
  const clock = { ms: 1_000_000 };
  const routing = createOrsRouting({
    http: { fetch: fake.fetch, logger, sleep: () => Promise.resolve() },
    cache,
    apiKey: API_KEY,
    userAgent: 'Tripwise/0.1.0 (contact@example.test)',
    limiter: createLimiter({ provider: 'ors', rule: { gapMs: 0 }, store, maxWaitMs: 60_000 }),
    now: () => clock.ms,
  });
  return { routing, fake, lines, cache, store, logger, clock };
}

describe('request', () => {
  it('POSTs [lon, lat] pairs to the api.heigit.org Directions path, with the key in a header', async () => {
    const { routing, fake } = setup(refused());

    await routing.travel(kinkakuji, koryoMuseum, 'driving').catch(() => undefined);

    const call = fake.calls[0];
    expect(call?.url.href).toBe(
      'https://api.heigit.org/openrouteservice/v2/directions/driving-car',
    );
    expect(call?.init?.method).toBe('POST');
    expect(typeof call?.init?.body).toBe('string');
    expect(JSON.parse(call?.init?.body as string)).toEqual({
      coordinates: [
        [135.7292, 35.0394],
        [135.7508, 35.0543],
      ],
    });
    const headers = new Headers(call?.init?.headers);
    expect(headers.get('Authorization')).toBe(API_KEY);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(call?.url.href).not.toContain(API_KEY);
  });

  it('uses the foot-walking profile for walking', async () => {
    const { routing, fake } = setup(refused());

    await routing.travel(kinkakuji, koryoMuseum, 'walking').catch(() => undefined);

    expect(fake.calls[0]?.url.pathname).toBe('/openrouteservice/v2/directions/foot-walking');
  });

  it('answers a leg from a place to itself without a request', async () => {
    const { routing, fake } = setup();

    await expect(routing.travel(kinkakuji, kinkakuji, 'driving')).resolves.toEqual({
      durationS: 0,
      distanceM: 0,
      estimated: false,
    });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the API key stays secret', () => {
  it('is not in the cache key or in any log line', async () => {
    const { routing, lines } = setup(refused());

    await routing.travel(kinkakuji, koryoMuseum, 'driving').catch(() => undefined);

    const { cacheParams } = routeRequest(kinkakuji, koryoMuseum, 'driving');
    expect(JSON.stringify(cacheParams)).not.toContain(API_KEY);
    expect(cacheKey('ors', cacheParams)).toBe(
      cacheKey('ors', routeRequest(kinkakuji, koryoMuseum, 'driving').cacheParams),
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify(lines)).not.toContain(API_KEY);
  });
});

describe('when openrouteservice refuses the key (recorded 403)', () => {
  it('fails without retrying, caching or blocking: it is not a usage-policy refusal', async () => {
    const { routing, fake, cache, store } = setup(refused());

    await expect(routing.travel(kinkakuji, koryoMuseum, 'driving')).rejects.toMatchObject({
      provider: 'ors',
      kind: 'http',
      status: 403,
    });
    expect(fake.calls).toHaveLength(1);
    expect(cache.size()).toBe(0);
    expect(store.blocked.size).toBe(0);
  });

  it('becomes a marked estimate behind the fallback, with a warning', async () => {
    const { fake, logger, lines } = setup(refused());
    const routing = withEstimateFallback(
      createOrsRouting({
        http: { fetch: fake.fetch, logger, sleep: () => Promise.resolve() },
        cache: createMemoryCache(),
        apiKey: API_KEY,
        userAgent: 'Tripwise/0.1.0',
        limiter: createLimiter({
          provider: 'ors',
          rule: { gapMs: 0 },
          store: createMemorySlotStore(),
          maxWaitMs: 60_000,
        }),
      }),
      logger,
    );

    const leg = await routing.travel(kinkakuji, koryoMuseum, 'driving');

    expect(leg).toEqual(estimateLeg(kinkakuji, koryoMuseum, 'driving'));
    expect(lines.some((line) => line.message.startsWith('routing failed'))).toBe(true);
  });
});

describe('other failures', () => {
  it('treats a page that is not JSON (the old host answers 410 with one) as a bad response', async () => {
    const { routing } = setup(new Response('<html>Deprecated</html>', { status: 410 }));

    await expect(routing.travel(kinkakuji, koryoMuseum, 'driving')).rejects.toMatchObject({
      kind: 'bad_response',
    });
  });

  it('retries a server error', async () => {
    const { routing, fake } = setup(jsonResponse({}, 503), refused());

    await expect(routing.travel(kinkakuji, koryoMuseum, 'driving')).rejects.toMatchObject({
      status: 403,
    });
    expect(fake.calls).toHaveLength(2);
  });
});

describe('after the key is refused (D44)', () => {
  const nijo: RoutePoint = { placeId: 'place-c', lat: 35.0142, lon: 135.7481 };

  it('skips the service for 10 minutes, then asks again', async () => {
    const { routing, fake, lines, clock } = setup(refused(), refused());

    await expect(routing.travel(kinkakuji, koryoMuseum, 'driving')).rejects.toMatchObject({
      status: 403,
    });
    expect(lines.some((line) => line.message.startsWith('openrouteservice refused the key'))).toBe(
      true,
    );

    clock.ms += REFUSAL_PAUSE_MS - 1;
    await expect(routing.travel(koryoMuseum, nijo, 'walking')).rejects.toMatchObject({
      kind: 'paused',
    });
    expect(fake.calls).toHaveLength(1);

    clock.ms += 1;
    await expect(routing.travel(koryoMuseum, nijo, 'walking')).rejects.toMatchObject({
      status: 403,
    });
    expect(fake.calls).toHaveLength(2);
  });

  it('still answers from the cache while paused', async () => {
    const { routing, fake, cache } = setup(refused());
    await routing.travel(kinkakuji, koryoMuseum, 'driving').catch(() => undefined);
    // Tripwise's own record of a "no route" answer (not openrouteservice's format).
    const { cacheParams } = routeRequest(koryoMuseum, nijo, 'driving');
    await cache.set(cacheKey('ors', cacheParams), 'ors', { noRoute: { code: 2009 } }, 60_000);

    await expect(routing.travel(koryoMuseum, nijo, 'driving')).rejects.toThrow(
      'No route between the places (code 2009).',
    );
    expect(fake.calls).toHaveLength(1);
  });

  it('becomes an estimate at once behind the fallback', async () => {
    const { routing, fake, logger } = setup(refused());
    const withFallback = withEstimateFallback(routing, logger);
    await withFallback.travel(kinkakuji, koryoMuseum, 'driving');

    await expect(withFallback.travel(koryoMuseum, nijo, 'walking')).resolves.toEqual(
      estimateLeg(koryoMuseum, nijo, 'walking'),
    );
    expect(fake.calls).toHaveLength(1);
  });

  it('does not pause after a server error', async () => {
    const { routing, fake } = setup(
      jsonResponse({}, 503),
      jsonResponse({}, 503),
      jsonResponse({}, 503),
      refused(),
    );
    await routing.travel(kinkakuji, koryoMuseum, 'driving').catch(() => undefined);

    await expect(routing.travel(koryoMuseum, nijo, 'walking')).rejects.toMatchObject({
      status: 403,
    });
    expect(fake.calls).toHaveLength(4);
  });
});

describe('needs answers recorded with a working key', () => {
  it.todo('parses duration and distance from a recorded route (driving and walking)');
  it.todo('answers a repeated leg from the cache; B→A is a separate entry');
  it.todo('caches a recorded "no route" answer (code 2009/2010) and falls back to an estimate');
  it.todo('logs the rate-limit headers openrouteservice sends');
});
