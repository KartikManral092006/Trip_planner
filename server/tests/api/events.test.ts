import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER } from '../../src/middleware/csrf.ts';
import type { Services } from '../../src/services/index.ts';
import { call, scriptedLlm } from '../agent/mockLlm.ts';
import {
  addMember,
  buildAppWithServices,
  createTrip,
  disconnect,
  resetDatabase,
  searchMuseums,
  signUp,
  testPlanService,
  TEST_PASSWORD,
  type Client,
  type TestUser,
} from '../helpers/testApp.ts';

/*
 * Live updates over server-sent events (PLAN.md section 11). A stream never ends by itself,
 * so these tests open it with fetch against a real listening server and read it as it
 * arrives; everything else goes through Supertest as usual.
 */

const HEARTBEAT_MS = 50;

interface Received {
  event: string;
  data: unknown;
}

let app: Express;
let services: Services;
let server: Server;
let baseUrl: string;
let owner: Client;
let editor: Client;
let editorUser: TestUser;
let ownerUser: TestUser;
let tripId: string;
const streams: AbortController[] = [];

beforeEach(async () => {
  await resetDatabase();
  ({ app, services } = buildAppWithServices({
    llm: scriptedLlm(
      call('search_places', { category: 'museum' }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ),
    heartbeatMs: HEARTBEAT_MS,
  }));
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ({ agent: owner, user: ownerUser } = await signUp(app, 'Owner'));
  ({ agent: editor, user: editorUser } = await signUp(app, 'Editor'));
  tripId = await createTrip(owner);
  await addMember(owner, tripId, editor, 'editor');
});

afterEach(async () => {
  for (const controller of streams.splice(0)) controller.abort();
  await services.agentRunner.idle();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
afterAll(disconnect);

/** The session cookie of a signed-in user, for fetch. */
async function sessionCookie(user: TestUser): Promise<string> {
  const res = await request(app)
    .post('/api/auth/login')
    .set(CSRF_HEADER, '1')
    .send({ email: user.email, password: TEST_PASSWORD });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.map((cookie) => cookie.split(';')[0]).join('; ');
}

/** Opens the trip's event stream and collects what arrives. */
async function openStream(user: TestUser | null, id = tripId) {
  const controller = new AbortController();
  streams.push(controller);
  const res = await fetch(`${baseUrl}/api/trips/${id}/events`, {
    headers: user ? { Cookie: await sessionCookie(user) } : {},
    signal: controller.signal,
  });
  const events: Received[] = [];
  const comments: string[] = [];
  let ended = false;

  if (res.ok && res.body) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const lines = block.split('\n');
            const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
            const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
            if (event && data) events.push({ event, data: JSON.parse(data) as unknown });
            for (const line of lines) if (line.startsWith(': ')) comments.push(line.slice(2));
          }
        }
      } catch {
        // Aborted by the test.
      }
      ended = true;
    })();
  }
  return {
    res,
    events,
    comments,
    ended: () => ended,
    names: () => events.map((received) => received.event),
  };
}

describe('opening a stream', () => {
  it('needs a session', async () => {
    expect((await openStream(null)).res.status).toBe(401);
  });

  it('is refused to non-members with the same answer as a missing trip', async () => {
    const outsider = (await signUp(app, 'Outsider')).user;
    const stream = await openStream(outsider);
    expect(stream.res.status).toBe(404);
    expect(((await stream.res.json()) as { error: { code: string } }).error.code).toBe(
      'TRIP_NOT_FOUND',
    );
  });

  it('is an event stream that is never cached, with a heartbeat', async () => {
    const stream = await openStream(editorUser);
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(stream.res.headers.get('cache-control')).toBe('no-store');
    await vi.waitFor(() => expect(stream.comments).toContain('heartbeat'));
  });
});

describe('what a member sees', () => {
  it('follows a run step by step, with IDs and statuses only', async () => {
    const stream = await openStream(editorUser);
    const started = await owner
      .post(`/api/trips/${tripId}/agent/runs`)
      .send({ message: 'Museums, please' });
    const runId = started.body.run.id as string;
    await services.agentRunner.idle();

    await vi.waitFor(() => expect(stream.names()).toContain('run.finished'));
    expect(stream.events).toEqual([
      { event: 'run.started', data: { runId } },
      { event: 'run.step', data: { runId, stepNo: 1, kind: 'model', toolName: null, ok: true } },
      {
        event: 'run.step',
        data: { runId, stepNo: 2, kind: 'tool', toolName: 'search_places', ok: true },
      },
      { event: 'run.step', data: { runId, stepNo: 3, kind: 'model', toolName: null, ok: true } },
      { event: 'run.step', data: { runId, stepNo: 4, kind: 'tool', toolName: 'finish', ok: true } },
      { event: 'run.finished', data: { runId, status: 'succeeded', stopReason: 'finished' } },
    ]);
  });

  it('hears about new plans, accepted plans and members who join', async () => {
    const stream = await openStream(ownerUser);
    const places = await searchMuseums(owner, tripId);
    const plan = await testPlanService({}).createDraftPlan(tripId, {
      days: [
        {
          dayNo: 1,
          items: [{ placeId: places[0]?.id ?? '', start: '09:00', end: '10:00', outdoor: false }],
        },
      ],
    });
    // Created through a separate service object, so it was not announced on this app's bus.
    await services.planService.createDraftPlan(tripId, {
      days: [
        {
          dayNo: 1,
          items: [{ placeId: places[1]?.id ?? '', start: '09:00', end: '10:00', outdoor: false }],
        },
      ],
    });
    expect((await owner.post(`/api/plans/${plan.id}/accept`)).status).toBe(200);
    const newcomer = await signUp(app, 'Newcomer');
    await addMember(owner, tripId, newcomer.agent, 'viewer');

    await vi.waitFor(() => expect(stream.names()).toContain('member.joined'));
    expect(stream.events).toEqual([
      {
        event: 'plan.created',
        data: { planId: expect.any(String) as unknown, versionNo: 2, runId: null },
      },
      { event: 'plan.accepted', data: { planId: plan.id, versionNo: 1 } },
      { event: 'member.joined', data: { userId: newcomer.user.id } },
    ]);
  });

  it("hears nothing about another trip's events", async () => {
    const otherTrip = await createTrip(editor);
    const stream = await openStream(ownerUser);
    services.events.publish(otherTrip, { type: 'run.started', data: { runId: 'x' } });
    services.events.publish(tripId, { type: 'run.started', data: { runId: 'y' } });
    await vi.waitFor(() => expect(stream.events).toHaveLength(1));
    expect(stream.events[0]?.data).toEqual({ runId: 'y' });
  });
});

describe('closing', () => {
  it('closes the stream of a member who was removed, at the next heartbeat', async () => {
    const stream = await openStream(editorUser);
    expect((await owner.delete(`/api/trips/${tripId}/members/${editorUser.id}`)).status).toBe(204);
    await vi.waitFor(() => expect(stream.ended()).toBe(true));
  });

  it('closes every stream when the server shuts down', async () => {
    const first = await openStream(ownerUser);
    const second = await openStream(editorUser);
    services.events.closeAll();
    await vi.waitFor(() => {
      expect(first.ended()).toBe(true);
      expect(second.ended()).toBe(true);
    });
  });
});
