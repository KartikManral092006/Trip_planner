import { vi } from 'vitest';
import type { RunStep, RunWithSteps, TripMessage } from '../api/agent.ts';
import type { Member } from '../api/group.ts';
import type { Trip } from '../api/trips.ts';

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

export const noTrips: Reply = { status: 200, body: { trips: [] } };

export const tripNotFound: Reply = {
  status: 404,
  body: { error: { code: 'TRIP_NOT_FOUND', message: 'Trip not found.' } },
};

export const apiError = (
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Reply => ({
  status,
  body: { error: { code, message, ...(details === undefined ? {} : { details }) } },
});

/** A trip as the API returns it, with the fields a test cares about overridden. */
export function aTrip(overrides: Partial<Trip> & Pick<Trip, 'id'>): Trip {
  return {
    title: 'Jaipur with college friends',
    destination: {
      name: 'Jaipur',
      ref: 'nominatim:R1950421',
      lat: 26.9154576,
      lon: 75.8189817,
      // Run 6's Jaipur trip: the destination point, its box grown to ±0.16° (D30).
      bbox: { south: 26.7554576, west: 75.6589817, north: 27.0754576, east: 75.9789817 },
    },
    startDate: '2027-01-15',
    endDate: '2027-01-17',
    currency: 'INR',
    status: 'draft',
    createdAt: '2026-12-14T10:00:00.000Z',
    myRole: 'owner',
    ...overrides,
  };
}

/** A member as the API returns it. */
export function aMember(
  overrides: Partial<Member> & Pick<Member, 'userId' | 'displayName'>,
): Member {
  return {
    role: 'viewer',
    budgetPerPerson: null,
    interests: [],
    pace: 'normal',
    joinedAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}

export const NO_CATEGORY_BUDGETS = { stay: null, food: null, local_transport: null, other: null };

/** A run as GET /api/agent/runs/:id returns it: by default finished, with no steps. */
export function aRun(overrides: Partial<RunWithSteps> & Pick<RunWithSteps, 'id'>): RunWithSteps {
  return {
    tripId: 't3',
    trigger: 'user_request',
    triggeredBy: ALEX.id,
    status: 'succeeded',
    stopReason: 'finished',
    error: null,
    stepsUsed: 0,
    inputTokens: 0,
    outputTokens: 0,
    startedAt: '2026-12-14T10:00:00.000Z',
    finishedAt: '2026-12-14T10:01:00.000Z',
    steps: [],
    ...overrides,
  };
}

/** A recorded step, shaped as server/src/agent/runner.ts stores it: by default a tool that worked. */
export function aRunStep(overrides: Partial<RunStep> & Pick<RunStep, 'stepNo'>): RunStep {
  return {
    kind: 'tool',
    toolName: null,
    ok: true,
    latencyMs: 120,
    args: null,
    result: null,
    reasoning: null,
    createdAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}

/** A message of the trip's conversation: by default Alex's request that started run-1. */
export function aMessage(overrides: Partial<TripMessage> & Pick<TripMessage, 'id'>): TripMessage {
  return {
    role: 'user',
    content: 'Three relaxed days with forts and local food.',
    author: { id: ALEX.id, displayName: ALEX.displayName },
    runId: 'run-1',
    createdAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}
