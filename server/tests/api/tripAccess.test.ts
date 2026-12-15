import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Services } from '../../src/services/index.ts';
import { finishingLlm } from '../agent/mockLlm.ts';
import {
  addMember,
  buildAppWithServices,
  createTrip,
  disconnect,
  resetDatabase,
  searchMuseums,
  signUp,
  testPlanService,
  testPrisma,
  type Client,
  type TestUser,
} from '../helpers/testApp.ts';

/*
 * PLAN.md rule 15: every route that touches a trip checks membership and role on the
 * server. This table lists every trip route once, including routes that name a plan, plan
 * item or agent run of the trip instead of the trip itself. Each one is tried by someone
 * with no session, by a signed-in non-member, and by each role it does not allow.
 */

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
type Role = 'owner' | 'editor' | 'viewer';

interface Ids {
  tripId: string;
  ownerId: string;
  planId: string;
  itemId: string;
  runId: string;
  proposalId: string;
  optionId: string;
}

interface TripRoute {
  method: Method;
  path: (tripId: string, ids: Ids) => string;
  body?: object | ((ids: Ids) => object);
  allowed: readonly Role[];
  /** What the URL names, when not the trip itself: a plan, plan item, agent run or proposal. */
  names?: 'plan' | 'planItem' | 'run' | 'proposal';
  /** A live event stream: it never ends, so an allowed request is read only until it starts. */
  stream?: true;
}

const NOT_FOUND_CODE = {
  trip: 'TRIP_NOT_FOUND',
  plan: 'PLAN_NOT_FOUND',
  planItem: 'PLAN_ITEM_NOT_FOUND',
  run: 'RUN_NOT_FOUND',
  proposal: 'PROPOSAL_NOT_FOUND',
};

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
  { method: 'delete', path: (t, ids) => `/api/trips/${t}/members/${ids.ownerId}`, allowed: [] },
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
  { method: 'get', path: (t) => `/api/trips/${t}/plans`, allowed: ALL_ROLES },
  { method: 'get', path: (t) => `/api/trips/${t}/forecast`, allowed: ALL_ROLES },
  {
    method: 'get',
    path: (_t, ids) => `/api/plans/${ids.planId}`,
    allowed: ALL_ROLES,
    names: 'plan',
  },
  {
    method: 'post',
    path: (_t, ids) => `/api/plans/${ids.planId}/accept`,
    allowed: ['owner'],
    names: 'plan',
  },
  {
    method: 'patch',
    path: (_t, ids) => `/api/plan-items/${ids.itemId}`,
    body: { notes: 'Changed' },
    allowed: ['owner', 'editor'],
    names: 'planItem',
  },
  {
    method: 'post',
    path: (t) => `/api/trips/${t}/agent/runs`,
    body: { message: 'Plan the trip' },
    allowed: ['owner', 'editor'],
  },
  {
    method: 'get',
    path: (_t, ids) => `/api/agent/runs/${ids.runId}`,
    allowed: ALL_ROLES,
    names: 'run',
  },
  {
    method: 'post',
    path: (_t, ids) => `/api/agent/runs/${ids.runId}/stop`,
    allowed: ['owner', 'editor'],
    names: 'run',
  },
  { method: 'get', path: (t) => `/api/trips/${t}/messages`, allowed: ALL_ROLES },
  { method: 'get', path: (t) => `/api/trips/${t}/proposals`, allowed: ALL_ROLES },
  // Every member votes, viewers included (D20); only the owner closes (D76).
  {
    method: 'post',
    path: (_t, ids) => `/api/proposals/${ids.proposalId}/vote`,
    body: (ids) => ({ optionId: ids.optionId }),
    allowed: ALL_ROLES,
    names: 'proposal',
  },
  {
    method: 'post',
    path: (_t, ids) => `/api/proposals/${ids.proposalId}/close`,
    allowed: ['owner'],
    names: 'proposal',
  },
  { method: 'get', path: (t) => `/api/trips/${t}/events`, allowed: ALL_ROLES, stream: true },
];

const PLACEHOLDERS: Ids = {
  tripId: ':tripId',
  ownerId: ':userId',
  planId: ':planId',
  itemId: ':itemId',
  runId: ':runId',
  proposalId: ':proposalId',
  optionId: ':optionId',
};

const label = (route: TripRoute) =>
  `${route.method.toUpperCase()} ${route
    .path(PLACEHOLDERS.tripId, PLACEHOLDERS)
    .replace('/api', '')
    .replace(/\?.*/, '')}`;

function send(agent: Client, route: TripRoute, ids: Ids) {
  const req = agent[route.method](route.path(ids.tripId, ids));
  if (route.body === undefined) return req;
  return req.send(typeof route.body === 'function' ? route.body(ids) : route.body);
}

/** Opens a stream route, reads its first chunk and hangs up: it would never end by itself. */
function openStream(agent: Client, route: TripRoute, ids: Ids) {
  return send(agent, route, ids)
    .buffer(false)
    .parse((res, callback) => {
      // In Node, superagent hands parse() the raw IncomingMessage; its types say Response.
      const stream = res as unknown as IncomingMessage;
      stream.once('data', () => {
        stream.destroy();
        callback(null, null);
      });
    });
}

/** The IDs with the one the route names (trip, plan or item) replaced. */
function withNamedId(route: TripRoute, base: Ids, id: string): Ids {
  if (route.names === 'plan') return { ...base, planId: id };
  if (route.names === 'planItem') return { ...base, itemId: id };
  if (route.names === 'run') return { ...base, runId: id };
  if (route.names === 'proposal') return { ...base, proposalId: id };
  return { ...base, tripId: id };
}

/** Everything the outsider could change: the trip and all that hangs off it. */
const snapshot = () =>
  testPrisma().trip.findUniqueOrThrow({
    where: { id: ids.tripId },
    include: {
      members: true,
      invites: true,
      categoryBudgets: true,
      plans: { include: { items: true, legs: true } },
      agentRuns: { include: { steps: true } },
      messages: true,
      proposals: { include: { options: true, votes: true } },
    },
  });

let app: ReturnType<typeof buildAppWithServices>['app'];
let services: Services;
let ids: Ids;
let owner: { agent: Client; user: TestUser };
let byRole: Record<Exclude<Role, 'owner'>, Client>;
let outsider: Client;

beforeEach(async () => {
  await resetDatabase();
  ({ app, services } = buildAppWithServices({ llm: finishingLlm() }));
  owner = await signUp(app, 'Owner');
  const editor = await signUp(app, 'Editor');
  const viewer = await signUp(app, 'Viewer');
  outsider = (await signUp(app, 'Outsider')).agent;
  const tripId = await createTrip(owner.agent);
  await addMember(owner.agent, tripId, editor.agent, 'editor');
  await addMember(owner.agent, tripId, viewer.agent, 'viewer');
  byRole = { editor: editor.agent, viewer: viewer.agent };

  const [museum] = await searchMuseums(owner.agent, tripId);
  if (!museum) throw new Error('The recorded search returned no museum');
  const plan = await testPlanService().createDraftPlan(tripId, {
    days: [
      { dayNo: 1, items: [{ placeId: museum.id, start: '10:00', end: '11:00', outdoor: false }] },
    ],
  });
  const itemId = plan.days[0]?.items[0]?.id;
  if (!itemId) throw new Error('The plan has no item');
  // An ended run, so stopping it changes nothing and a new run may start.
  const run = await testPrisma().agentRun.create({
    data: {
      tripId,
      trigger: 'user_request',
      status: 'succeeded',
      stopReason: 'finished',
      finishedAt: new Date(),
    },
  });
  const proposal = await services.proposalService.createProposal(
    tripId,
    { question: 'Which day?', options: [{ label: 'Day 1' }, { label: 'Day 2' }] },
    { createdByRunId: null },
  );
  ids = {
    tripId,
    ownerId: owner.user.id,
    planId: plan.id,
    itemId,
    runId: run.id,
    proposalId: proposal.id,
    optionId: proposal.options[0]?.id ?? '',
  };
});
// Runs started by allowed roles must end before the next test empties the tables.
afterEach(() => services.agentRunner.idle());
afterAll(disconnect);

describe.each(TRIP_ROUTES.map((route) => [label(route), route] as const))('%s', (_name, route) => {
  it('401 without a session', async () => {
    const res = await send(request(app), route, ids).set('X-Tripwise-CSRF', '1');

    expect(res.status).toBe(401);
  });

  it('404 for a signed-in non-member, and nothing changes', async () => {
    const before = await snapshot();
    const placesBefore = await testPrisma().place.count();

    const res = await send(outsider, route, ids);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe(NOT_FOUND_CODE[route.names ?? 'trip']);
    // Nothing was looked up or stored for the outsider either.
    await expect(testPrisma().place.count()).resolves.toBe(placesBefore);
    expect(await snapshot()).toEqual(before);
  });

  it(`404 for a ${route.names ?? 'trip'} that does not exist or a malformed ID`, async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await send(owner.agent, route, withNamedId(route, ids, id));
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(NOT_FOUND_CODE[route.names ?? 'trip']);
    }
  });

  for (const role of ['editor', 'viewer'] as const) {
    const allowed = route.allowed.includes(role);
    it(`${role} is ${allowed ? 'allowed' : 'refused with 403'}`, async () => {
      const res = await (allowed && route.stream
        ? openStream(byRole[role], route, ids)
        : send(byRole[role], route, ids));

      if (allowed) expect(res.status).toBeLessThan(300);
      else {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });
  }
});

// PLAN.md section 11's trip routes built so far, plus the forecast route (D70).
it('covers every trip route built so far', () => {
  expect(TRIP_ROUTES.map(label).sort()).toEqual(
    [
      'DELETE /trips/:tripId',
      'DELETE /trips/:tripId/members/:userId',
      'GET /agent/runs/:runId',
      'GET /plans/:planId',
      'GET /trips/:tripId',
      'GET /trips/:tripId/category-budgets',
      'GET /trips/:tripId/events',
      'GET /trips/:tripId/forecast',
      'GET /trips/:tripId/members',
      'GET /trips/:tripId/messages',
      'GET /trips/:tripId/places/search',
      'GET /trips/:tripId/plans',
      'GET /trips/:tripId/proposals',
      'PATCH /plan-items/:itemId',
      'PATCH /trips/:tripId',
      'PATCH /trips/:tripId/members/me',
      'POST /agent/runs/:runId/stop',
      'POST /plans/:planId/accept',
      'POST /proposals/:proposalId/close',
      'POST /proposals/:proposalId/vote',
      'POST /trips/:tripId/agent/runs',
      'POST /trips/:tripId/invites',
      'PUT /trips/:tripId/category-budgets',
    ].sort(),
  );
});
