import { readFileSync } from 'node:fs';

/*
 * A stand-in for fetch that answers from a script and records every call, so provider
 * clients can be tested without any network access (PLAN.md rule 8).
 */

export type Scripted = Response | Error | ((init: RequestInit | undefined) => Promise<Response>);

export interface FakeFetch {
  fetch: typeof globalThis.fetch;
  calls: { url: URL; init: RequestInit | undefined }[];
}

export function fakeFetch(...script: Scripted[]): FakeFetch {
  const calls: FakeFetch['calls'] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: new URL(input instanceof Request ? input.url : input), init });
    const next = script.shift();
    if (next === undefined) return Promise.reject(new Error('fakeFetch: unexpected request'));
    if (next instanceof Error) return Promise.reject(next);
    if (typeof next === 'function') return next(init);
    return Promise.resolve(next);
  };
  return { fetch, calls };
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The raw response of a recorded fixture, e.g. fixtureBody('nominatim/search-kyoto-museum.json'). */
export function fixtureBody(path: string): unknown {
  const file = new URL(`../fixtures/${path}`, import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { response: unknown }).response;
}

/** A fetch that never answers, but gives up when its abort signal fires (a hung server). */
export const hangingResponse = (init: RequestInit | undefined) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
