import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER } from '../../src/middleware/csrf.ts';
import {
  buildApp,
  client,
  disconnect,
  resetDatabase,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from '../helpers/testApp.ts';

beforeEach(resetDatabase);
afterAll(disconnect);

const login = { email: 'nobody@example.test', password: TEST_PASSWORD };

describe('CSRF protection', () => {
  it('refuses a state-changing request without the custom header', async () => {
    const res = await request(buildApp()).post('/api/auth/login').send(login);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_REJECTED');
  });

  it('refuses a request the browser marks as cross-site', async () => {
    const res = await request(buildApp())
      .post('/api/auth/login')
      .set(CSRF_HEADER, '1')
      .set('Sec-Fetch-Site', 'cross-site')
      .send(login);

    expect(res.status).toBe(403);
  });

  it.each(['https://evil.example', 'null'])('refuses Origin %s', async (origin) => {
    const res = await request(buildApp())
      .post('/api/auth/login')
      .set(CSRF_HEADER, '1')
      .set('Origin', origin)
      .send(login);

    expect(res.status).toBe(403);
  });

  it('lets a same-origin browser request through', async () => {
    const res = await request(buildApp())
      .post('/api/auth/login')
      .set(CSRF_HEADER, '1')
      .set('Origin', TEST_ORIGIN)
      .set('Sec-Fetch-Site', 'same-origin')
      .send(login);

    expect(res.status).toBe(401); // past CSRF; the credentials are simply wrong
  });

  it('does not require the header for reads', async () => {
    const res = await request(buildApp()).get('/api/auth/me');

    expect(res.status).toBe(401);
  });
});

describe('HTTP basics', () => {
  it('sets security headers, a request ID, and no-store on API responses', async () => {
    const res = await request(buildApp()).get('/api/auth/me');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers malformed JSON with 400 INVALID_JSON', async () => {
    const res = await client(buildApp())
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": ');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('answers a body over 100 kB with 413', async () => {
    const res = await client(buildApp())
      .post('/api/auth/login')
      .send({ email: 'a@example.test', password: 'x'.repeat(110_000) });

    expect(res.status).toBe(413);
  });

  it('answers an unknown route with 404 NOT_FOUND', async () => {
    const res = await request(buildApp()).get('/api/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('applies the general rate limit to API routes but not to health', async () => {
    const app = buildApp({
      rateLimits: {
        general: { windowMs: 60_000, limit: 2 },
        auth: { windowMs: 60_000, limit: 100 },
      },
    });

    await request(app).get('/api/auth/me');
    await request(app).get('/api/auth/me');
    const blocked = await request(app).get('/api/auth/me');

    expect(blocked.status).toBe(429);
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});
