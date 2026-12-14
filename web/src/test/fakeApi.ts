import { vi } from 'vitest';

/*
 * A stand-in for the API in tests: replaces fetch with answers set up per test, records
 * every request, and fails the test on a request nobody expected. Tests never reach a
 * real server (PLAN.md section 3).
 */

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  credentials: RequestCredentials | undefined;
  body: unknown;
}

export interface Reply {
  status: number;
  /** Sent as JSON. A string is sent as it is (an HTML error page, say). */
  body?: unknown;
}

/** An answer, or a function that answers (and may wait or throw, as a dropped connection does). */
export type Route = Reply | ((request: RecordedRequest) => Reply | Promise<Reply>);

let unexpected: string[] = [];

/** Requests that matched no route since the last check; empties the list. */
export function takeUnexpectedRequests(): string[] {
  const found = unexpected;
  unexpected = [];
  return found;
}

/** Routes are keyed "METHOD /api/path", such as "POST /api/auth/login". */
export function fakeApi(routes: Record<string, Route>) {
  const requests: RecordedRequest[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const request: RecordedRequest = {
      method: init.method ?? 'GET',
      path: typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url,
      headers,
      credentials: init.credentials,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
    };
    requests.push(request);
    const key = `${request.method} ${request.path}`;
    const route = routes[key];
    if (!route) {
      unexpected.push(key);
      return new Response('unexpected request in test', { status: 599 });
    }
    const reply = typeof route === 'function' ? await route(request) : route;
    if (reply.body === undefined) return new Response(null, { status: reply.status });
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    return new Response(text, {
      status: reply.status,
      headers: {
        'Content-Type': typeof reply.body === 'string' ? 'text/html' : 'application/json',
      },
    });
  });

  vi.stubGlobal('fetch', fetchMock);
  return {
    requests,
    /** The requests sent to one route, such as "POST /api/auth/login". */
    sent: (key: string) => requests.filter((r) => `${r.method} ${r.path}` === key),
  };
}

/** An answer the test releases later, to see a page while its request is still running. */
export function deferred() {
  let release!: (reply: Reply) => void;
  const promise = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  return { route: () => promise, release };
}

export const ALEX = { id: 'user-1', email: 'alex@example.com', displayName: 'Alex Rivera' };

export const signedOut: Reply = {
  status: 401,
  body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
};

export const signedIn: Reply = { status: 200, body: { user: ALEX } };

export const apiError = (
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Reply => ({
  status,
  body: { error: { code, message, ...(details === undefined ? {} : { details }) } },
});
