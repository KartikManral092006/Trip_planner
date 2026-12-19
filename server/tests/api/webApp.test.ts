import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webAppRoutes } from '../../src/http/webApp.ts';
import { buildApp, disconnect } from '../helpers/testApp.ts';

// A stand-in for web/dist, shaped like Vite's output (D95).
const INDEX = '<!doctype html><html><body><div id="root"></div>tripwise-index</body></html>';
const SCRIPT = 'console.log("app");';
let dist: string;

beforeAll(() => {
  dist = mkdtempSync(path.join(tmpdir(), 'tripwise-dist-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), INDEX);
  writeFileSync(path.join(dist, 'assets', 'index-Abc123.js'), SCRIPT);
  writeFileSync(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
});
afterAll(async () => {
  rmSync(dist, { recursive: true, force: true });
  await disconnect();
});

describe('the built web app, served by the API (D95)', () => {
  it.each(['/', '/trips/3f6c/group', '/join/a-token', '/sign-in?next=%2Ftrips'])(
    'answers the app address %s with index.html, checked on every load',
    async (url) => {
      const res = await request(buildApp({ webDist: dist })).get(url);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.text).toBe(INDEX);
      expect(res.headers['cache-control']).toBe('no-cache');
      // Helmet's headers apply to the page too.
      expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    },
  );

  it('serves hashed files from /assets with a year-long cache', async () => {
    const res = await request(buildApp({ webDist: dist })).get('/assets/index-Abc123.js');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.text).toBe(SCRIPT);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('serves other built files, checked on every load', async () => {
    const res = await request(buildApp({ webDist: dist })).get('/favicon.svg');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it.each(['/assets/index-Old999.js', '/robots.txt'])(
    'answers a missing file %s with a 404, never with the page',
    async (url) => {
      const res = await request(buildApp({ webDist: dist })).get(url);

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.text).not.toContain('tripwise-index');
    },
  );

  it.each(['/api', '/api/no-such-route'])(
    'keeps unknown API paths such as %s as JSON 404s',
    async (url) => {
      const res = await request(buildApp({ webDist: dist })).get(url);

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
    },
  );

  it('answers only GET and HEAD with the page', async () => {
    const app = buildApp({ webDist: dist });

    const head = await request(app).head('/trips');
    expect(head.status).toBe(200);
    expect(head.headers['content-type']).toMatch(/^text\/html/);

    const post = await request(app).post('/trips').send({});
    expect(post.status).toBe(404);
    expect(post.text).not.toContain('tripwise-index');
  });

  it('still answers the API', async () => {
    const res = await request(buildApp({ webDist: dist })).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('serves nothing outside the API when no build is given (development)', async () => {
    const res = await request(buildApp()).get('/');

    expect(res.status).toBe(404);
  });

  it('refuses to start without a built index.html', () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'tripwise-empty-'));
    try {
      expect(() => webAppRoutes(empty)).toThrow(/index\.html is missing/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
