import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/providers/errors.ts';
import { requestJson, type HttpDeps } from '../../src/providers/http.ts';
import type { Limiter } from '../../src/providers/rateLimiter.ts';
import { fakeFetch, hangingResponse, jsonResponse, type Scripted } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';

const URL_WITH_QUERY = new URL('https://example.test/search?q=private+user+text');

/** A limiter that never waits but counts how often it was asked. */
function countingLimiter() {
  const limiter = {
    acquired: 0,
    acquire: () => Promise.resolve(void limiter.acquired++),
    block: () => Promise.resolve(),
  };
  return limiter satisfies Limiter;
}

function setup(script: Scripted[], overrides: Partial<HttpDeps> = {}) {
  const fake = fakeFetch(...script);
  const { logger, lines } = recordingLogger();
  const sleeps: number[] = [];
  const limiter = countingLimiter();
  const deps: HttpDeps = {
    fetch: fake.fetch,
    logger,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...overrides,
  };
  const send = (extra: { method?: 'POST'; body?: unknown } = {}) =>
    requestJson(
      {
        provider: 'nominatim',
        url: URL_WITH_QUERY,
        headers: { 'User-Agent': 'Test/1' },
        limiter,
        ...extra,
      },
      deps,
    );
  return { fake, lines, sleeps, limiter, send };
}

describe('requestJson', () => {
  it('returns the parsed body and logs one line without the query string', async () => {
    const { send, lines, fake } = setup([jsonResponse([{ ok: 1 }])]);

    await expect(send()).resolves.toEqual({ status: 200, body: [{ ok: 1 }] });

    expect(fake.calls).toHaveLength(1);
    expect(new Headers(fake.calls[0]?.init?.headers).get('User-Agent')).toBe('Test/1');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'info',
      message: 'provider request',
      fields: { provider: 'nominatim', method: 'GET', path: '/search', status: 200, attempt: 1 },
    });
    expect(lines[0]?.fields.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(lines)).not.toContain('private');
  });

  it('retries a 5xx with backoff, waiting for the limiter before every attempt', async () => {
    const { send, sleeps, limiter, fake } = setup([
      jsonResponse({ error: 'busy' }, 503),
      jsonResponse({ error: 'busy' }, 500),
      jsonResponse([]),
    ]);

    await expect(send()).resolves.toEqual({ status: 200, body: [] });

    expect(fake.calls).toHaveLength(3);
    expect(limiter.acquired).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it('gives up after 2 retries of a network error', async () => {
    const { send, sleeps, fake } = setup([
      new TypeError('fetch failed'),
      new TypeError('fetch failed'),
      new TypeError('fetch failed'),
    ]);

    await expect(send()).rejects.toMatchObject({ kind: 'network', provider: 'nominatim' });

    expect(fake.calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it.each([400, 403, 404, 429])('does not retry HTTP %i', async (status) => {
    const { send, sleeps, fake } = setup([jsonResponse({ error: 'no' }, status)]);

    const error = await send().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'http', status, retryable: false });
    expect(fake.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('times out a request that never answers', async () => {
    const { send } = setup([hangingResponse], { timeoutMs: 20, maxRetries: 0 });

    await expect(send()).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('treats a body that is not JSON as a bad response, without retrying', async () => {
    const { send, fake } = setup([new Response('<html>maintenance</html>', { status: 200 })]);

    await expect(send()).rejects.toMatchObject({ kind: 'bad_response' });
    expect(fake.calls).toHaveLength(1);
  });

  it('sends a JSON body with its content type', async () => {
    const { send, fake } = setup([jsonResponse({})]);

    await send({ method: 'POST', body: { coordinates: [[1, 2]] } });

    const init = fake.calls[0]?.init;
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"coordinates":[[1,2]]}');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
  });
});
