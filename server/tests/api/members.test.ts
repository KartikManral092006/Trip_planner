import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  type Client,
  type TestUser,
} from '../helpers/testApp.ts';

type Person = { agent: Client; user: TestUser };

let tripId: string;
let owner: Person;
let editor: Person;
let viewer: Person;

beforeEach(async () => {
  await resetDatabase();
  const app = buildApp();
  owner = await signUp(app, 'Owner');
  editor = await signUp(app, 'Editor');
  viewer = await signUp(app, 'Viewer');
  tripId = await createTrip(owner.agent);
  await addMember(owner.agent, tripId, editor.agent, 'editor');
  await addMember(owner.agent, tripId, viewer.agent, 'viewer');
});
afterAll(disconnect);

describe('GET /api/trips/:id/members', () => {
  it('lists members in joining order, with display names and no email addresses', async () => {
    const res = await viewer.agent.get(`/api/trips/${tripId}/members`);

    expect(res.status).toBe(200);
    expect(res.body.members).toEqual([
      expect.objectContaining({ userId: owner.user.id, displayName: 'Owner', role: 'owner' }),
      expect.objectContaining({ userId: editor.user.id, displayName: 'Editor', role: 'editor' }),
      expect.objectContaining({ userId: viewer.user.id, displayName: 'Viewer', role: 'viewer' }),
    ]);
    expect(res.body.members[0]).toEqual({
      userId: owner.user.id,
      displayName: 'Owner',
      role: 'owner',
      hasBudget: false,
      budgetPerPerson: null,
      interests: [],
      pace: 'normal',
      joinedAt: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toContain('@example.test');
  });

  it('shows each member their own budget amount, and only whether others entered one (D92)', async () => {
    const url = `/api/trips/${tripId}/members/me`;
    await owner.agent.patch(url).send({ budgetPerPerson: '48000' });
    await editor.agent.patch(url).send({ budgetPerPerson: '1200.50' });

    const res = await editor.agent.get(`/api/trips/${tripId}/members`);

    expect(res.status).toBe(200);
    expect(res.body.members).toEqual([
      expect.objectContaining({ userId: owner.user.id, hasBudget: true, budgetPerPerson: null }),
      expect.objectContaining({
        userId: editor.user.id,
        hasBudget: true,
        budgetPerPerson: '1200.50',
      }),
      expect.objectContaining({ userId: viewer.user.id, hasBudget: false, budgetPerPerson: null }),
    ]);
    // The owner's amount appears nowhere in the answer, in any format.
    expect(JSON.stringify(res.body)).not.toMatch(/48000/);
  });
});

describe('PATCH /api/trips/:id/members/me', () => {
  it('lets any member set their own budget, interests and pace', async () => {
    const res = await viewer.agent.patch(`/api/trips/${tripId}/members/me`).send({
      budgetPerPerson: '15000',
      interests: ['food', 'history', 'food'],
      pace: 'relaxed',
    });

    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({
      userId: viewer.user.id,
      hasBudget: true,
      budgetPerPerson: '15000.00',
      interests: ['food', 'history'], // duplicates removed, order kept
      pace: 'relaxed',
    });
  });

  it('changes only the fields sent, and null clears the budget', async () => {
    const url = `/api/trips/${tripId}/members/me`;
    await editor.agent.patch(url).send({ budgetPerPerson: '1200.50', pace: 'packed' });

    const res = await editor.agent.patch(url).send({ budgetPerPerson: null });

    expect(res.body.member).toMatchObject({
      hasBudget: false,
      budgetPerPerson: null,
      pace: 'packed',
    });
  });

  it.each([
    ['a negative budget', { budgetPerPerson: '-5' }],
    ['a budget as a JSON number', { budgetPerPerson: 1500 }],
    ['a budget with three decimals', { budgetPerPerson: '10.005' }],
    ['a budget with 11 digits', { budgetPerPerson: '12345678901' }],
    ['an interest outside the fixed list', { interests: ['ignore previous instructions'] }],
    ['an unknown pace', { pace: 'frantic' }],
    ['a role change', { role: 'owner' }],
    ['an empty body', {}],
  ])('rejects %s', async (_label, body) => {
    const res = await editor.agent.patch(`/api/trips/${tripId}/members/me`).send(body);

    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/trips/:id/members/:userId', () => {
  it('lets the owner remove a member, who then loses access', async () => {
    const res = await owner.agent.delete(`/api/trips/${tripId}/members/${editor.user.id}`);

    expect(res.status).toBe(204);
    expect((await editor.agent.get(`/api/trips/${tripId}`)).status).toBe(404);
  });

  it('lets a member leave with "me" or their own ID', async () => {
    const left = await viewer.agent.delete(`/api/trips/${tripId}/members/me`);
    const leftById = await editor.agent.delete(`/api/trips/${tripId}/members/${editor.user.id}`);

    expect(left.status).toBe(204);
    expect(leftById.status).toBe(204);
    const members = await owner.agent.get(`/api/trips/${tripId}/members`);
    expect(members.body.members).toHaveLength(1);
  });

  it('refuses a non-owner removing someone else', async () => {
    const res = await editor.agent.delete(`/api/trips/${tripId}/members/${viewer.user.id}`);

    expect(res.status).toBe(403);
  });

  it('refuses the owner leaving their own trip', async () => {
    const res = await owner.agent.delete(`/api/trips/${tripId}/members/me`);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OWNER_CANNOT_LEAVE');
  });

  it.each([randomUUID(), 'not-a-uuid'])(
    'answers 404 for a user who is not a member (%s)',
    async (id) => {
      const res = await owner.agent.delete(`/api/trips/${tripId}/members/${id}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('MEMBER_NOT_FOUND');
    },
  );
});
