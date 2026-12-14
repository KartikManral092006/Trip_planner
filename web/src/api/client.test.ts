import { describe, expect, it, vi } from 'vitest';
import { apiError, fakeApi } from '../test/fakeApi.ts';
import { fetchCurrentUser, logout } from './auth.ts';
import {
  ApiError,
  apiFetch,
  NETWORK_MESSAGE,
  SERVER_DOWN_MESSAGE,
  UNREADABLE_MESSAGE,
} from './client.ts';

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('apiFetch', () => {
  it('reads from /api on the same origin, without the CSRF header', async () => {
    const api = fakeApi({ 'GET /api/trips': { status: 200, body: { trips: [] } } });
    await expect(apiFetch('/trips')).resolves.toEqual({ trips: [] });
    const [request] = api.requests;
    expect(request?.credentials).toBe('same-origin');
    expect(request?.headers).toEqual({ accept: 'application/json' });
  });

  it('sends changes as JSON with the CSRF header the API requires (D18)', async () => {
    const api = fakeApi({ 'POST /api/trips': { status: 201, body: { id: 't1' } } });
    await apiFetch('/trips', { method: 'POST', body: { name: 'Jaipur' } });
    const [request] = api.requests;
    expect(request?.headers).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'x-tripwise-csrf': '1',
    });
    expect(request?.body).toEqual({ name: 'Jaipur' });
  });

  it('sends the CSRF header on a change without a body too', async () => {
    const api = fakeApi({ 'DELETE /api/trips/t1': { status: 204 } });
    await expect(apiFetch('/trips/t1', { method: 'DELETE' })).resolves.toBeUndefined();
    expect(api.requests[0]?.headers).toEqual({
      accept: 'application/json',
      'x-tripwise-csrf': '1',
    });
  });

  it("turns the API's error answer into an ApiError with its code and message", async () => {
    fakeApi({ 'GET /api/trips/t1': apiError(403, 'FORBIDDEN', 'You are not a member.') });
    const error = await failure(apiFetch('/trips/t1'));
    expect([error.status, error.code, error.message]).toEqual([
      403,
      'FORBIDDEN',
      'You are not a member.',
    ]);
    expect(error.fieldErrors()).toEqual({});
  });

  it('keeps the first problem reported for each field of a validation error', async () => {
    fakeApi({
      'POST /api/auth/register': apiError(400, 'VALIDATION_ERROR', 'Invalid input.', [
        { path: 'password', message: 'Password must not be your email address or name.' },
        { path: 'password', message: 'A second problem.' },
        { path: 'email', message: 'Invalid email address' },
        { nonsense: true },
      ]),
    });
    const error = await failure(apiFetch('/auth/register', { method: 'POST', body: {} }));
    expect(error.fieldErrors()).toEqual({
      password: 'Password must not be your email address or name.',
      email: 'Invalid email address',
    });
  });

  it('says the server is down when a 5xx answer is not from the API', async () => {
    fakeApi({ 'GET /api/trips': { status: 502, body: '<html>Bad gateway</html>' } });
    const error = await failure(apiFetch('/trips'));
    expect([error.status, error.code, error.message]).toEqual([
      502,
      'HTTP_ERROR',
      SERVER_DOWN_MESSAGE,
    ]);
  });

  it('says the answer was unreadable when a 4xx answer is not from the API', async () => {
    fakeApi({ 'GET /api/trips': { status: 404, body: '<html>Not found</html>' } });
    const error = await failure(apiFetch('/trips'));
    expect([error.code, error.message]).toEqual(['HTTP_ERROR', UNREADABLE_MESSAGE]);
  });

  it('refuses a successful answer with no JSON in it', async () => {
    fakeApi({ 'GET /api/trips': { status: 200, body: 'not json' } });
    const error = await failure(apiFetch('/trips'));
    expect([error.code, error.message]).toEqual(['BAD_RESPONSE', UNREADABLE_MESSAGE]);
  });

  it('reports a dropped connection as status 0', async () => {
    fakeApi({
      'GET /api/trips': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const error = await failure(apiFetch('/trips'));
    expect([error.status, error.code, error.message]).toEqual([0, 'NETWORK', NETWORK_MESSAGE]);
  });

  it('passes a cancelled request on as a cancellation, not a connection problem', async () => {
    const controller = new AbortController();
    const abort = new DOMException('Aborted', 'AbortError');
    vi.stubGlobal('fetch', () => {
      controller.abort();
      return Promise.reject(abort);
    });
    await expect(apiFetch('/trips', { signal: controller.signal })).rejects.toBe(abort);
  });
});

describe('auth calls', () => {
  it('reads "nobody signed in" from a 401', async () => {
    fakeApi({ 'GET /api/auth/me': apiError(401, 'UNAUTHENTICATED', 'Sign in to continue.') });
    await expect(fetchCurrentUser()).resolves.toBeNull();
  });

  it('passes other failures of the sign-in check on', async () => {
    fakeApi({ 'GET /api/auth/me': apiError(500, 'INTERNAL_ERROR', 'Something went wrong.') });
    await expect(fetchCurrentUser()).rejects.toMatchObject({ status: 500 });
  });

  it('treats signing out of an expired session as signed out', async () => {
    fakeApi({ 'POST /api/auth/logout': apiError(401, 'UNAUTHENTICATED', 'Sign in.') });
    await expect(logout()).resolves.toBeUndefined();
  });

  it('reports a sign-out that failed for another reason', async () => {
    fakeApi({ 'POST /api/auth/logout': apiError(500, 'INTERNAL_ERROR', 'Something went wrong.') });
    await expect(logout()).rejects.toMatchObject({ status: 500 });
  });
});
