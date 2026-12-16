import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countingFetch,
  createEvalClients,
  createRequestCounter,
  EVAL_NOMINATIM_GAP_MS,
  evalAgentSettings,
  withEvalPacing,
} from '../../../eval/providers.ts';
import { AGENT_SETTINGS } from '../../src/agent/settings.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { createLiveProviders } from '../../src/providers/live.ts';
import type { Limiter } from '../../src/providers/rateLimiter.ts';
import { estimateLeg } from '../../src/providers/routing.ts';
import { fakeFetch, fixtureBody, jsonResponse } from '../helpers/fakeFetch.ts';
import { disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/* The evaluation's outside services (D84): pacing, counting, shared cache. No network. */

describe('evalAgentSettings', () => {
  it('adds one 15-second wait per allowed search to the time limit, and nothing else', () => {
    // 600 s + 5 searches × 15 s = 675 s.
    const settings = evalAgentSettings();
    expect(settings.timeLimitMs).toBe(675_000);
    expect({ ...settings, timeLimitMs: AGENT_SETTINGS.timeLimitMs }).toEqual(AGENT_SETTINGS);
  });

  it('adds nothing when a run may not search', () => {
    const base = { ...AGENT_SETTINGS, maxCallsPerRun: {} };
    expect(evalAgentSettings(base).timeLimitMs).toBe(AGENT_SETTINGS.timeLimitMs);
  });
});

describe('withEvalPacing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const events: string[] = [];
    let waited = 0;
    const block = vi.fn(() => Promise.resolve());
    const shared: Limiter = {
      acquire: () => {
        events.push(`shared at ${Date.now()}`);
        return Promise.resolve();
      },
      block,
    };
    const limiter = withEvalPacing(shared, {
      gapMs: EVAL_NOMINATIM_GAP_MS,
      addMapWait: (ms) => {
        waited += ms;
      },
      sleep: (ms) => {
        events.push(`wait ${ms}`);
        vi.setSystemTime(Date.now() + ms);
        return Promise.resolve();
      },
      now: () => Date.now(),
    });
    return { limiter, block, events, waited: () => waited };
  }

  it('spaces requests 15 s apart, waiting before the shared slot is taken', async () => {
    const { limiter, events, waited } = setup();
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    expect(events).toEqual([
      'shared at 0',
      'wait 15000',
      'shared at 15000',
      'wait 15000',
      'shared at 30000',
    ]);
    expect(waited()).toBe(30_000);
  });

  it('does not wait when the last request was long enough ago', async () => {
    const { limiter, events, waited } = setup();
    await limiter.acquire();
    vi.setSystemTime(20_000);
    await limiter.acquire();
    expect(events).toEqual(['shared at 0', 'shared at 20000']);
    expect(waited()).toBe(0);
  });

  it('passes a block to the shared limiter, so the app stops too', async () => {
    const { limiter, block } = setup();
    await limiter.block('HTTP 403');
    expect(block).toHaveBeenCalledWith('HTTP 403');
  });
});

describe('counting requests', () => {
  it('counts every request by host, whatever form its address takes', async () => {
    const counter = createRequestCounter();
    const fake = fakeFetch(jsonResponse({}), jsonResponse({}), jsonResponse({}));
    const fetch = countingFetch(fake.fetch, counter);
    await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST' });
    await fetch(new URL('https://nominatim.openstreetmap.org/search?q=x'));
    await fetch(new Request('https://api.groq.com/openai/v1/chat/completions'));
    expect(counter.byHost()).toEqual({ 'api.groq.com': 2, 'nominatim.openstreetmap.org': 1 });
    expect(counter.total()).toBe(3);
    // Sent on unchanged.
    expect(fake.calls[0]?.init).toEqual({ method: 'POST' });
  });

  it('starts again from zero after a reset', () => {
    const counter = createRequestCounter();
    counter.countRequest('api.groq.com');
    counter.addMapWait(15_000);
    counter.reset();
    expect(counter.byHost()).toEqual({});
    expect(counter.total()).toBe(0);
    expect(counter.mapWaitMs()).toBe(0);
  });
});

describe('createEvalClients', () => {
  beforeEach(resetDatabase);
  afterAll(disconnect);

  const groqReply = {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1_800_000_000,
    model: 'openai/gpt-oss-120b',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: '{"days": []}' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  };

  it('paces Nominatim, uses the main database’s cache, and counts every request', async () => {
    const box = { south: 34.9, west: 135.6, north: 35.1, east: 135.9 };
    const fake = fakeFetch(
      jsonResponse(fixtureBody('nominatim/search-kyoto-kinkaku-ji.json')),
      jsonResponse(fixtureBody('nominatim/search-kyoto-museum.json')),
      jsonResponse(groqReply),
    );
    const sleeps: number[] = [];
    const clients = createEvalClients({
      mainPrisma: testPrisma(),
      logger: createLogger({ silent: true }),
      userAgent: 'Tripwise-test/0 (test@example.invalid)',
      groqApiKey: 'test-key',
      model: 'openai/gpt-oss-120b',
      fetch: fake.fetch,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });

    await clients.providers.places.search({ box, name: 'Kinkaku-ji' });
    await clients.providers.places.search({ box, category: 'museum' });
    // The same search again: answered from the cache, so nothing is sent or paced.
    await clients.providers.places.search({ box, name: 'Kinkaku-ji' });
    await clients.llm.complete({
      messages: [{ role: 'user', content: 'Plan.' }],
      tools: [],
      maxOutputTokens: AGENT_SETTINGS.maxOutputTokensPerCall,
    });

    expect(clients.counter.byHost()).toEqual({
      'api.groq.com': 1,
      'nominatim.openstreetmap.org': 2,
    });
    // The second map request waited for the rest of its 15 s.
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(14_000);
    expect(sleeps[0]).toBeLessThanOrEqual(EVAL_NOMINATIM_GAP_MS);
    // The answers went to the database it was given: the main one, not the evaluation's.
    expect(await testPrisma().apiCache.count({ where: { provider: 'nominatim' } })).toBe(2);
    expect(await testPrisma().providerSlot.count({ where: { provider: 'nominatim' } })).toBe(1);
  });

  // Two places in Kyoto, about 1.6 km apart.
  const from = { placeId: 'a', lat: 35.0116, lon: 135.7681 };
  const to = { placeId: 'b', lat: 35.0039, lon: 135.7835 };
  const quietLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

  it('estimates every travel time and never calls openrouteservice (D89)', async () => {
    const fake = fakeFetch();
    const logger = quietLogger();
    const clients = createEvalClients({
      mainPrisma: testPrisma(),
      logger,
      userAgent: 'Tripwise-test/0 (test@example.invalid)',
      groqApiKey: 'test-key',
      model: 'openai/gpt-oss-120b',
      fetch: fake.fetch,
    });
    for (const profile of ['driving', 'walking'] as const)
      expect(await clients.providers.routing.travel(from, to, profile)).toEqual(
        estimateLeg(from, to, profile),
      );
    expect(fake.calls).toEqual([]);
    expect(clients.counter.byHost()).toEqual({});
    // Not the app's "key is not set" warning: the evaluation leaves the key out on purpose.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('ignores a routing key the app would use, when asked for estimates only', async () => {
    const fake = fakeFetch();
    const providers = createLiveProviders({
      prisma: testPrisma(),
      logger: quietLogger(),
      userAgent: 'Tripwise-test/0 (test@example.invalid)',
      orsApiKey: 'ors-test-key',
      estimatesOnly: true,
      fetch: fake.fetch,
    });
    expect(await providers.routing.travel(from, to, 'driving')).toEqual(
      estimateLeg(from, to, 'driving'),
    );
    expect(fake.calls).toEqual([]);
  });
});
