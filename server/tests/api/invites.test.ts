import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  TEST_ORIGIN,
  testPrisma,
  type Client,
} from '../helpers/testApp.ts';

let app: ReturnType<typeof buildApp>;
let owner: Client;
let tripId: string;

beforeEach(async () => {
  await resetDatabase();
  app = buildApp();
  owner = (await signUp(app, 'Owner')).agent;
  tripId = await createTrip(owner);
});
afterAll(disconnect);

async function createInvite(body: object = {}): Promise<string> {
  const res = await owner.post(`/api/trips/${tripId}/invites`).send(body);
  expect(res.status).toBe(201);
  return res.body.invite.token as string;
}

const inviteRow = (token: string) =>
  testPrisma().invite.findUniqueOrThrow({
    where: { tokenHash: createHash('sha256').update(token).digest('hex') },
  });

describe('POST /api/trips/:id/invites', () => {
  it('creates an invite with defaults and returns the token once', async () => {
    const before = Date.now();
    const res = await owner.post(`/api/trips/${tripId}/invites`).send({});

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { invite } = res.body;
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invite.url).toBe(`${TEST_ORIGIN}/join/${invite.token}`);
    expect(invite).toMatchObject({ role: 'viewer', maxUses: 10 });
    const hours = (Date.parse(invite.expiresAt) - before) / 3_600_000;
    expect(hours).toBeGreaterThan(167.9);
    expect(hours).toBeLessThan(168.1);
  });

  it('stores only a SHA-256 hash of the token', async () => {
    const token = await createInvite();

    const row = await inviteRow(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it.each([
    ['the owner role', { role: 'owner' }],
    ['zero uses', { maxUses: 0 }],
    ['more than 50 uses', { maxUses: 51 }],
    ['more than 30 days', { expiresInHours: 721 }],
    ['a fractional number of hours', { expiresInHours: 1.5 }],
  ])('refuses %s', async (_label, body) => {
    const res = await owner.post(`/api/trips/${tripId}/invites`).send(body);

    expect(res.status).toBe(400);
  });
});

describe('GET /api/invites/:token', () => {
  it('shows a preview without a session, and no IDs or emails', async () => {
    const token = await createInvite({ role: 'editor' });

    const res = await request(app).get(`/api/invites/${token}`);

    expect(res.status).toBe(200);
    expect(res.body.invite).toEqual({
      trip: {
        title: 'Kyoto in spring',
        destinationName: 'Kyoto',
        startDate: '2027-04-02',
        endDate: '2027-04-05',
      },
      role: 'editor',
      invitedBy: 'Owner',
      expiresAt: expect.any(String),
    });
  });

  it.each([
    ['an unknown token', randomBytes(32).toString('base64url')],
    ['a malformed token', 'abc'],
  ])('answers 404 for %s', async (_label, token) => {
    const res = await request(app).get(`/api/invites/${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('INVITE_NOT_FOUND');
  });

  it('answers 404 once the trip is deleted', async () => {
    const token = await createInvite();
    await owner.delete(`/api/trips/${tripId}`);

    expect((await request(app).get(`/api/invites/${token}`)).status).toBe(404);
  });
});

describe('POST /api/invites/:token/accept', () => {
  it('adds the user with the invite’s role and counts one use', async () => {
    const token = await createInvite({ role: 'editor' });
    const { agent } = await signUp(app, 'Friend');

    const res = await agent.post(`/api/invites/${token}/accept`);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ tripId, role: 'editor', alreadyMember: false });
    expect((await agent.get(`/api/trips/${tripId}`)).body.trip.myRole).toBe('editor');
    expect((await inviteRow(token)).uses).toBe(1);
  });

  it('does not spend a use or change the role of someone already in the trip', async () => {
    const token = await createInvite({ role: 'viewer' });
    const { agent } = await signUp(app, 'Friend');
    await agent.post(`/api/invites/${token}/accept`);

    const again = await agent.post(`/api/invites/${token}/accept`);
    const byOwner = await owner.post(`/api/invites/${token}/accept`);

    expect(again.status).toBe(200);
    expect(again.body).toEqual({ tripId, role: 'viewer', alreadyMember: true });
    expect(byOwner.body).toEqual({ tripId, role: 'owner', alreadyMember: true });
    expect((await inviteRow(token)).uses).toBe(1);
  });

  it('requires a session', async () => {
    const token = await createInvite();

    const res = await request(app).post(`/api/invites/${token}/accept`).set('X-Tripwise-CSRF', '1');

    expect(res.status).toBe(401);
    expect((await inviteRow(token)).uses).toBe(0);
  });

  it('refuses an expired invite, in preview and on accept', async () => {
    const token = await createInvite();
    await testPrisma().invite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const { agent, user } = await signUp(app, 'Late');

    const preview = await request(app).get(`/api/invites/${token}`);
    const accept = await agent.post(`/api/invites/${token}/accept`);

    expect(preview.status).toBe(410);
    expect(preview.body.error.code).toBe('INVITE_EXPIRED');
    expect(accept.status).toBe(410);
    expect(accept.body.error.code).toBe('INVITE_EXPIRED');
    expect(await testPrisma().tripMember.count({ where: { userId: user.id } })).toBe(0);
  });

  it('refuses an invite that has been used the maximum number of times', async () => {
    const token = await createInvite({ maxUses: 1 });
    const first = await signUp(app, 'First');
    const second = await signUp(app, 'Second');
    await first.agent.post(`/api/invites/${token}/accept`);

    const preview = await request(app).get(`/api/invites/${token}`);
    const accept = await second.agent.post(`/api/invites/${token}/accept`);

    expect(preview.status).toBe(410);
    expect(preview.body.error.code).toBe('INVITE_USED_UP');
    expect(accept.status).toBe(410);
    expect(accept.body.error.code).toBe('INVITE_USED_UP');
    expect(await testPrisma().tripMember.count({ where: { userId: second.user.id } })).toBe(0);
  });

  it('lets exactly one of two people racing for the last use join', async () => {
    const token = await createInvite({ maxUses: 1 });
    const people = await Promise.all([signUp(app, 'Racer'), signUp(app, 'Rival')]);

    const results = await Promise.all(
      people.map(({ agent }) => agent.post(`/api/invites/${token}/accept`)),
    );

    expect(results.map((res) => res.status).sort()).toEqual([201, 410]);
    expect((await inviteRow(token)).uses).toBe(1);
    expect(await testPrisma().tripMember.count({ where: { tripId } })).toBe(2); // owner + 1
  });

  it('counts one use when the same person accepts twice at the same moment', async () => {
    const token = await createInvite();
    const { agent, user } = await signUp(app, 'Eager');

    const results = await Promise.all([
      agent.post(`/api/invites/${token}/accept`),
      agent.post(`/api/invites/${token}/accept`),
    ]);

    expect(results.map((res) => res.status).sort()).toEqual([200, 201]);
    expect((await inviteRow(token)).uses).toBe(1);
    expect(await testPrisma().tripMember.count({ where: { userId: user.id } })).toBe(1);
  });
});
