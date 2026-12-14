import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  client,
  disconnect,
  resetDatabase,
  signUp,
  TEST_PASSWORD,
  testPrisma,
} from '../helpers/testApp.ts';

beforeEach(resetDatabase);
afterAll(disconnect);

const NEW_USER = {
  email: 'Meera@Example.Test',
  password: TEST_PASSWORD,
  displayName: 'Meera',
};

function setCookieHeader(res: request.Response): string {
  const header = res.headers['set-cookie'] as unknown;
  if (Array.isArray(header)) return header.join('\n');
  return typeof header === 'string' ? header : '';
}

describe('POST /api/auth/register', () => {
  it('creates the user, starts a session and never returns the password hash', async () => {
    const res = await client(buildApp()).post('/api/auth/register').send(NEW_USER);

    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email: 'meera@example.test', // normalised
      displayName: 'Meera',
    });
    const cookie = setCookieHeader(res);
    expect(cookie).toMatch(/^tripwise_session=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=604800');
  });

  it('stores an Argon2id hash, not the password', async () => {
    await client(buildApp()).post('/api/auth/register').send(NEW_USER);

    const stored = await testPrisma().user.findUniqueOrThrow({
      where: { email: 'meera@example.test' },
    });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(stored.passwordHash).not.toContain(TEST_PASSWORD);
  });

  it('refuses an email that is already registered, whatever its case', async () => {
    const app = buildApp();
    await client(app).post('/api/auth/register').send(NEW_USER);

    const res = await client(app)
      .post('/api/auth/register')
      .send({ ...NEW_USER, email: 'MEERA@example.test' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it.each([
    ['a 14-character password', { password: 'fourteen chars' }, 'password'],
    ['a password longer than 128 characters', { password: 'x y'.repeat(50) }, 'password'],
    ['an invalid email', { email: 'not-an-email' }, 'email'],
    ['an empty display name', { displayName: '   ' }, 'displayName'],
    ['a display name with a control character', { displayName: 'Mee\u0000ra' }, 'displayName'],
  ])('rejects %s', async (_label, change, path) => {
    const res = await client(buildApp())
      .post('/api/auth/register')
      .send({ ...NEW_USER, ...change });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path })]),
    );
  });

  it('rejects a password equal to the email address', async () => {
    const email = 'long.address.here@example.test';
    const res = await client(buildApp())
      .post('/api/auth/register')
      .send({ ...NEW_USER, email, password: email });

    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('password');
  });

  it('rejects unknown fields instead of ignoring them', async () => {
    const res = await client(buildApp())
      .post('/api/auth/register')
      .send({ ...NEW_USER, role: 'admin' });

    expect(res.status).toBe(400);
  });

  it('counts characters, not bytes: 15 accented characters are enough', async () => {
    const res = await client(buildApp())
      .post('/api/auth/register')
      .send({ ...NEW_USER, password: 'éàüöñçøåæßœłžšđ' });

    expect(res.status).toBe(201);
  });
});

describe('POST /api/auth/login', () => {
  it('signs in with the right password, ignoring email case', async () => {
    const app = buildApp();
    await client(app).post('/api/auth/register').send(NEW_USER);

    const res = await client(app)
      .post('/api/auth/login')
      .send({ email: 'MEERA@EXAMPLE.TEST', password: TEST_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('meera@example.test');
    expect(setCookieHeader(res)).toMatch(/^tripwise_session=/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const app = buildApp();
    await client(app).post('/api/auth/register').send(NEW_USER);

    const wrongPassword = await client(app)
      .post('/api/auth/login')
      .send({ email: NEW_USER.email, password: 'not the right password at all' });
    const unknownEmail = await client(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.test', password: TEST_PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(setCookieHeader(wrongPassword)).toBe('');
  });

  it('is rate limited per IP address', async () => {
    const app = buildApp({
      rateLimits: {
        general: { windowMs: 60_000, limit: 1000 },
        auth: { windowMs: 60_000, limit: 3 },
      },
    });
    const attempt = () =>
      client(app)
        .post('/api/auth/login')
        .send({ email: 'nobody@example.test', password: 'wrong password guess' });

    for (let i = 0; i < 3; i += 1) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers.ratelimit).toBeDefined();
  });
});

describe('GET /api/auth/me and POST /api/auth/logout', () => {
  it('returns the signed-in user', async () => {
    const app = buildApp();
    const { agent, user } = await signUp(app);

    const res = await agent.get('/api/auth/me');

    expect(res.status).toBe(200);
    expect(res.body.user).toEqual(user);
  });

  it('answers 401 without a session', async () => {
    const res = await request(buildApp()).get('/api/auth/me');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('answers 401 for a tampered session cookie', async () => {
    const app = buildApp();
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', 'tripwise_session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged');

    expect(res.status).toBe(401);
  });

  it('ends the session on logout', async () => {
    const app = buildApp();
    const { agent } = await signUp(app);

    const res = await agent.post('/api/auth/logout');

    expect(res.status).toBe(204);
    expect(setCookieHeader(res)).toMatch(/tripwise_session=;.*Expires=Thu, 01 Jan 1970/);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('requires a session to log out', async () => {
    const res = await client(buildApp()).post('/api/auth/logout');

    expect(res.status).toBe(401);
  });
});

describe('DELETE /api/auth/me', () => {
  it('shares the sign-in rate limit, so the password cannot be guessed (D72)', async () => {
    const app = buildApp({
      rateLimits: {
        general: { windowMs: 60_000, limit: 1000 },
        auth: { windowMs: 60_000, limit: 3 },
      },
    });
    // Signing up takes the first of the 3 attempts.
    const { agent } = await signUp(app);
    const attempt = () => agent.delete('/api/auth/me').send({ password: 'a wrong password guess' });

    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('refuses without the current password and keeps the account', async () => {
    const app = buildApp();
    const { agent, user } = await signUp(app);

    const res = await agent.delete('/api/auth/me').send({ password: 'not the right password' });

    expect(res.status).toBe(401);
    expect(await testPrisma().user.findUnique({ where: { id: user.id } })).not.toBeNull();
  });

  it('deletes the account for real and ends the session', async () => {
    const app = buildApp();
    const { agent, user } = await signUp(app);

    const res = await agent.delete('/api/auth/me').send({ password: TEST_PASSWORD });

    expect(res.status).toBe(204);
    expect(await testPrisma().user.findUnique({ where: { id: user.id } })).toBeNull();
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    const login = await client(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD });
    expect(login.status).toBe(401);
  });

  it('requires a session', async () => {
    const res = await client(buildApp()).delete('/api/auth/me').send({ password: TEST_PASSWORD });

    expect(res.status).toBe(401);
  });
});
