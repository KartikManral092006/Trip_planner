import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp, disconnect } from '../helpers/testApp.ts';

afterAll(disconnect);

describe('GET /api/health', () => {
  it('reports ok after a database round trip, without a session', async () => {
    const res = await request(buildApp()).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
