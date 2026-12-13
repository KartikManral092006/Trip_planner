import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  testPrisma,
  type Client,
  type TestUser,
} from '../helpers/testApp.ts';

/*
 * PLAN.md rule 15: every route that touches a trip checks membership and role on the
 * server. This table lists every trip route once. Each one is tried by someone with no
 * session, by a signed-in non-member, and by each role it does not allow.
 */

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
type Role = 'owner' | 'editor' | 'viewer';

interface TripRoute {
  method: Method;
  path: (tripId: string, ownerId: string) => string;
  body?: object;
  allowed: readonly Role[];
}

const ALL_ROLES: readonly Role[] = ['owner', 'editor', 'viewer'];

const TRIP_ROUTES: TripRoute[] = [
  { method: 'get', path: (t) => `/api/trips/${t}`, allowed: ALL_ROLES },
  {
    method: 'patch',
    path: (t) => `/api/trips/${t}`,
    body: { title: 'Changed' },
    allowed: ['owner'],
  },
  { method: 'delete', path: (t) => `/api/trips/${t}`, allowed: ['owner'] },
  { method: 'get', path: (t) => `/api/trips/${t}/members`, allowed: ALL_ROLES },
  {
    method: 'patch',
    path: (t) => `/api/trips/${t}/members/me`,
    body: { pace: 'relaxed' },
    allowed: ALL_ROLES,
  },
  // Removing someone else (here: the owner) is owner-only. Leaving is tested separately.
  { method: 'delete', path: (t, owner) => `/api/trips/${t}/members/${owner}`, allowed: [] },
  { method: 'post', path: (t) => `/api/trips/${t}/invites`, body: {}, allowed: ['owner'] },
  { method: 'get', path: (t) => `/api/trips/${t}/category-budgets`, allowed: ALL_ROLES },
  {
    method: 'put',
    path: (t) => `/api/trips/${t}/category-budgets`,
    body: { food: '800' },
    allowed: ['owner'],
  },
  {
    method: 'get',
    path: (t) => `/api/trips/${t}/places/search?q=Kinkaku-ji`,
    allowed: ALL_ROLES,
  },
];

const label = (route: TripRoute) =>
  `${route.method.toUpperCase()} ${route.path(':tripId', ':userId').replace('/api', '').replace(/\?.*/, '')}`;

function send(agent: Client, route: TripRoute, tripId: string, ownerId: string) {
  const req = agent[route.method](route.path(tripId, ownerId));
  return route.body ? req.send(route.body) : req;
}

let app: ReturnType<typeof buildApp>;
let tripId: string;
let owner: { agent: Client; user: TestUser };
let byRole: Record<Exclude<Role, 'owner'>, Client>;
let outsider: Client;

beforeEach(async () => {
  await resetDatabase();
  app = buildApp();
  owner = await signUp(app, 'Owner');
  const editor = await signUp(app, 'Editor');
  const viewer = await signUp(app, 'Viewer');
  outsider = (await signUp(app, 'Outsider')).agent;
  tripId = await createTrip(owner.agent);
  await addMember(owner.agent, tripId, editor.agent, 'editor');
  await addMember(owner.agent, tripId, viewer.agent, 'viewer');
  byRole = { editor: editor.agent, viewer: viewer.agent };
});
afterAll(disconnect);

describe.each(TRIP_ROUTES.map((route) => [label(route), route] as const))('%s', (_name, route) => {
  it('401 without a session', async () => {
    const res = await send(request(app), route, tripId, owner.user.id).set('X-Tripwise-CSRF', '1');

    expect(res.status).toBe(401);
  });

  it('404 for a signed-in non-member, and nothing changes', async () => {
    const before = await testPrisma().trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { members: true, invites: true, categoryBudgets: true },
    });

    const res = await send(outsider, route, tripId, owner.user.id);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('TRIP_NOT_FOUND');
    // Nothing was looked up or stored for the outsider either.
    await expect(testPrisma().place.count()).resolves.toBe(0);
    const after = await testPrisma().trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { members: true, invites: true, categoryBudgets: true },
    });
    expect(after).toEqual(before);
  });

  it('404 for a trip that does not exist or a malformed ID', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await send(owner.agent, route, id, owner.user.id);
      expect(res.status).toBe(404);
    }
  });

  for (const role of ['editor', 'viewer'] as const) {
    const allowed = route.allowed.includes(role);
    it(`${role} is ${allowed ? 'allowed' : 'refused with 403'}`, async () => {
      const res = await send(byRole[role], route, tripId, owner.user.id);

      if (allowed) expect(res.status).toBeLessThan(300);
      else {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });
  }
});

it('covers every trip route in PLAN.md section 11 built so far', () => {
  expect(TRIP_ROUTES.map(label).sort()).toEqual(
    [
      'DELETE /trips/:tripId',
      'DELETE /trips/:tripId/members/:userId',
      'GET /trips/:tripId',
      'GET /trips/:tripId/category-budgets',
      'GET /trips/:tripId/members',
      'GET /trips/:tripId/places/search',
      'PATCH /trips/:tripId',
      'PATCH /trips/:tripId/members/me',
      'POST /trips/:tripId/invites',
      'PUT /trips/:tripId/category-budgets',
    ].sort(),
  );
});
