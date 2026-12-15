import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aMember,
  aMessage,
  aRun,
  aTrip,
  fakeApi,
  NO_CATEGORY_BUDGETS,
  noTrips,
  noVotes,
  signedIn,
  tripNotFound,
  type Route,
} from '../test/fakeApi.ts';
import { FakeEventSource } from '../test/fakeEventSource.ts';
import { renderApp } from '../test/renderApp.tsx';
import { RUN_POLL_MS } from './assistantQueries.ts';

const ALEX_MEMBER = aMember({ userId: 'user-1', displayName: 'Alex Rivera', role: 'owner' });

function tripApi(extra: Record<string, Route> = {}) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips': noTrips,
    'GET /api/trips/t3': { status: 200, body: { trip: aTrip({ id: 't3' }) } },
    'GET /api/trips/t3/members': { status: 200, body: { members: [ALEX_MEMBER] } },
    'GET /api/trips/t3/category-budgets': { status: 200, body: { budgets: NO_CATEGORY_BUDGETS } },
    'GET /api/trips/t3/messages': { status: 200, body: { messages: [] } },
    ...noVotes('t3'),
    ...extra,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a trip's live updates", () => {
  it('use one stream for every tab of the open trip, closed on leaving it', async () => {
    tripApi();
    const { user } = renderApp('/trips/t3/group', ['/']);
    await screen.findByRole('heading', { name: 'Members' });
    await user.click(screen.getByRole('link', { name: 'Assistant' }));
    await screen.findByText('No one has asked the assistant yet.');

    expect(FakeEventSource.instances).toHaveLength(1);
    const stream = FakeEventSource.latest();
    expect(stream.url).toBe('/api/trips/t3/events');
    expect(stream.readyState).not.toBe(FakeEventSource.CLOSED);

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByRole('heading', { name: 'My trips' });
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
  });

  it('start again at "connecting" on moving to another trip', async () => {
    tripApi({
      'GET /api/trips/t4': { status: 200, body: { trip: aTrip({ id: 't4', title: 'Udaipur' }) } },
      'GET /api/trips/t4/messages': { status: 200, body: { messages: [] } },
      ...noVotes('t4'),
    });
    // The history holds Udaipur's tab first; the Jaipur trip (t3) is open.
    const { user } = renderApp('/trips/t3/assistant', ['/trips/t4/assistant']);
    await screen.findByText('No one has asked the assistant yet.');
    act(() => FakeEventSource.latest().fail());
    expect(screen.getByText('Live updates paused. Reconnecting…')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByRole('heading', { level: 1, name: 'Udaipur' });
    expect(FakeEventSource.latest().url).toBe('/api/trips/t4/events');
    expect(screen.queryByText('Live updates paused. Reconnecting…')).not.toBeInTheDocument();
  });

  it('are not opened for a trip the person cannot see', async () => {
    fakeApi({ 'GET /api/auth/me': signedIn, 'GET /api/trips/t9': tripNotFound });
    renderApp('/trips/t9/assistant');
    await screen.findByRole('heading', { name: 'Trip not found' });
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('show a member who just joined', async () => {
    let members = [ALEX_MEMBER];
    tripApi({ 'GET /api/trips/t3/members': () => ({ status: 200, body: { members } }) });
    renderApp('/trips/t3/group');
    await screen.findByText('Alex Rivera (you)');
    members = [...members, aMember({ userId: 'user-2', displayName: 'Priya Sharma' })];
    act(() => FakeEventSource.latest().emit('member.joined', { userId: 'user-2' }));
    expect(await screen.findByText('Priya Sharma')).toBeInTheDocument();
  });

  it('ignore events whose data is not what the server sends', async () => {
    const api = tripApi({
      'GET /api/trips/t3/messages': {
        status: 200,
        body: { messages: [aMessage({ id: 'm1' })] },
      },
      'GET /api/agent/runs/run-1': { status: 200, body: { run: aRun({ id: 'run-1' }) } },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('Finished.');
    const stream = FakeEventSource.latest();
    act(() => {
      stream.emit('run.step', 'not json');
      stream.emit('run.step', null);
      stream.emit('run.step', { stepNo: 2 });
      stream.emit('run.finished', { runId: 42 });
      stream.emit('run.unknown', { runId: 'run-1' });
    });
    // Only run.finished reads the conversation again, even without a usable run ID.
    await waitFor(() => expect(api.sent('GET /api/trips/t3/messages')).toHaveLength(2));
    expect(api.sent('GET /api/agent/runs/run-1')).toHaveLength(1);
  });

  it('reconnect after a growing wait that starts again once a stream opens', async () => {
    tripApi();
    renderApp('/trips/t3/group');
    await screen.findByRole('heading', { name: 'Members' });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const failAndWait = (ms: number) => {
      act(() => FakeEventSource.latest().fail());
      const before = FakeEventSource.instances.length;
      act(() => {
        vi.advanceTimersByTime(ms - 1);
      });
      expect(FakeEventSource.instances).toHaveLength(before);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(FakeEventSource.instances).toHaveLength(before + 1);
    };

    // Half of 1 s, 2 s, 4 s with Math.random() at 0.
    failAndWait(500);
    failAndWait(1_000);
    failAndWait(2_000);
    act(() => FakeEventSource.latest().open());
    failAndWait(500);
    // Every stream but the newest was closed.
    expect(
      FakeEventSource.instances.filter((stream) => stream.readyState !== FakeEventSource.CLOSED),
    ).toHaveLength(1);
  });

  it('stop retrying when the person leaves the trip', async () => {
    tripApi();
    const { user } = renderApp('/trips/t3/group', ['/']);
    await screen.findByRole('heading', { name: 'Members' });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    act(() => FakeEventSource.latest().fail());
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByRole('heading', { name: 'My trips' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('a running run while live updates are down', () => {
  it('is read every 10 s until the stream opens', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = tripApi({
      'GET /api/trips/t3/messages': {
        status: 200,
        body: { messages: [aMessage({ id: 'm1' })] },
      },
      'GET /api/agent/runs/run-1': {
        status: 200,
        body: { run: aRun({ id: 'run-1', status: 'running', stopReason: null }) },
      },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('Working on it…');
    const reads = () => api.sent('GET /api/agent/runs/run-1').length;
    expect(reads()).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
    expect(reads()).toBe(2);

    act(() => FakeEventSource.latest().open());
    await waitFor(() => expect(reads()).toBe(3));
    await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2));
    expect(reads()).toBe(3);
  });

  it('is not read again once it has finished', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = tripApi({
      'GET /api/trips/t3/messages': {
        status: 200,
        body: { messages: [aMessage({ id: 'm1' })] },
      },
      'GET /api/agent/runs/run-1': { status: 200, body: { run: aRun({ id: 'run-1' }) } },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('Finished.');
    await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2));
    expect(api.sent('GET /api/agent/runs/run-1')).toHaveLength(1);
  });
});
