import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Run, RunWithSteps, TripMessage } from '../../api/agent.ts';
import type { MemberRole } from '../../api/trips.ts';
import {
  aMessage,
  apiError,
  aRun,
  aRunStep,
  aTrip,
  deferred,
  fakeApi,
  noVotes,
  signedIn,
  type Route,
} from '../../test/fakeApi.ts';
import { FakeEventSource } from '../../test/fakeEventSource.ts';
import { renderApp } from '../../test/renderApp.tsx';

const TRIP_CONTEXT = aRunStep({ stepNo: 2, toolName: 'get_trip_context', args: {}, result: {} });
const FORT_SEARCH = aRunStep({
  stepNo: 4,
  toolName: 'search_places',
  args: { category: 'castle' },
  result: {
    places: [
      { placeId: 'amber-fort', name: 'Amber Fort' },
      { placeId: 'nahargarh-fort', name: 'Nahargarh Fort' },
    ],
  },
});
const SAVED_DRAFT = aRunStep({
  stepNo: 6,
  toolName: 'save_draft_plan',
  result: { planId: 'p1', versionNo: 1, errors: [], warnings: [] },
});

const REQUEST = aMessage({ id: 'm1' });
const REPLY = aMessage({
  id: 'm2',
  role: 'agent',
  author: null,
  content: 'Day 1: Amber Fort in the morning.\nDay 2: <b>markets</b>.',
  createdAt: '2026-12-14T10:01:00.000Z',
});

const messagesReply = (messages: TripMessage[]) => ({ status: 200, body: { messages } });
const runReply = (run: RunWithSteps) => ({ status: 200, body: { run } });

function assistantApi(
  options: {
    role?: MemberRole;
    messages?: Route;
    runs?: Record<string, Route>;
    extra?: Record<string, Route>;
  } = {},
) {
  const runs = Object.entries(options.runs ?? {}).map(
    ([runId, route]) => [`GET /api/agent/runs/${runId}`, route] as const,
  );
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips/t3': {
      status: 200,
      body: { trip: aTrip({ id: 't3', myRole: options.role ?? 'owner' }) },
    },
    'GET /api/trips/t3/messages': options.messages ?? messagesReply([]),
    ...noVotes('t3'),
    ...Object.fromEntries(runs),
    ...options.extra,
  });
}

/** A run as the start and stop routes return it: without its steps. */
function withoutSteps(run: RunWithSteps): Run {
  const copy: Partial<RunWithSteps> = { ...run };
  delete copy.steps;
  return copy as Run;
}

/** A route that answers with each reply in turn, then keeps giving the last. */
function inTurn(...replies: Route[]): Route {
  let calls = 0;
  return (request) => {
    const route = replies[Math.min(calls, replies.length - 1)];
    calls += 1;
    if (route === undefined) throw new Error('inTurn needs a reply');
    return typeof route === 'function' ? route(request) : route;
  };
}

describe('Assistant tab', () => {
  it('shows the conversation and what the assistant did for the latest request', async () => {
    assistantApi({
      messages: messagesReply([REQUEST, REPLY]),
      runs: {
        'run-1': runReply(
          aRun({
            id: 'run-1',
            steps: [
              aRunStep({ stepNo: 1, kind: 'model' }),
              TRIP_CONTEXT,
              aRunStep({ stepNo: 3, kind: 'model' }),
              FORT_SEARCH,
              aRunStep({ stepNo: 5, kind: 'model' }),
              SAVED_DRAFT,
            ],
          }),
        ),
      },
    });
    renderApp('/trips/t3/assistant');

    const steps = await screen.findByRole('log', { name: "The assistant's steps" });
    expect(document.title).toBe('Assistant | Jaipur with college friends | Tripwise');
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      "Reading the trip's dates, budgets and everyone's preferences",
      'Searching places: castles in JaipurFound 2 places.',
      'Saving a draft planSaved as version 1: no problems found.',
    ]);
    expect(screen.getByText('Finished.')).toBeInTheDocument();
    // Opens the version the run saved.
    expect(screen.getByRole('link', { name: 'See the draft plan' })).toHaveAttribute(
      'href',
      '/trips/t3?version=1',
    );
    expect(screen.getByRole('button', { name: "Hide the assistant's steps" })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.queryByRole('button', { name: 'Stop the assistant' })).not.toBeInTheDocument();

    // Who asked and when, in local time; the request and the reply as plain text.
    expect(screen.getByText('Alex Rivera (you)')).toBeInTheDocument();
    expect(screen.getByText('Three relaxed days with forts and local food.')).toBeInTheDocument();
    const times = screen.getAllByText(/14 Dec/);
    expect(times[0]).toHaveAttribute('dateTime', '2026-12-14T10:00:00.000Z');
    expect(times[0]).toHaveTextContent('14 Dec, 2:00 am');
    const reply = screen.getByText(/Day 1: Amber Fort/);
    expect(reply.textContent).toBe(REPLY.content);
    expect(reply.querySelector('b')).toBeNull();
  });

  it('names a request whose author is no longer known as "A member"', async () => {
    assistantApi({
      messages: messagesReply([aMessage({ id: 'm1', author: null })]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1' })) },
    });
    renderApp('/trips/t3/assistant');
    expect(await screen.findByText('A member')).toBeInTheDocument();
  });

  it('names other members without "(you)"', async () => {
    assistantApi({
      messages: messagesReply([
        aMessage({ id: 'm1', author: { id: 'user-2', displayName: 'Priya Sharma' } }),
      ]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1' })) },
    });
    renderApp('/trips/t3/assistant');
    expect(await screen.findByText('Priya Sharma')).toBeInTheDocument();
    expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
  });

  it('reads an earlier run only when someone opens it', async () => {
    const api = assistantApi({
      messages: messagesReply([
        REQUEST,
        REPLY,
        aMessage({ id: 'm3', runId: 'run-2', content: 'Add a museum on day 2.' }),
      ]),
      runs: {
        'run-1': runReply(aRun({ id: 'run-1', steps: [FORT_SEARCH] })),
        'run-2': runReply(aRun({ id: 'run-2', steps: [TRIP_CONTEXT] })),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');

    await screen.findByRole('log');
    expect(api.sent('GET /api/agent/runs/run-1')).toHaveLength(0);
    const show = screen.getByRole('button', { name: "Show the assistant's steps" });
    expect(show).toHaveAttribute('aria-expanded', 'false');

    await user.click(show);
    expect(await screen.findByText('Searching places: castles in Jaipur')).toBeInTheDocument();
    expect(api.sent('GET /api/agent/runs/run-1')).toHaveLength(1);
    expect(screen.getAllByRole('log')).toHaveLength(2);

    const hide = screen.getAllByRole('button', { name: "Hide the assistant's steps" })[0];
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    await user.click(hide!);
    expect(screen.queryByText('Searching places: castles in Jaipur')).not.toBeInTheDocument();
  });

  it('offers to try again when the steps cannot load', async () => {
    assistantApi({
      messages: messagesReply([REQUEST]),
      runs: {
        'run-1': inTurn(
          apiError(500, 'INTERNAL', 'Something went wrong.'),
          runReply(aRun({ id: 'run-1', steps: [TRIP_CONTEXT] })),
        ),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the steps. Something went wrong.");
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Reading the trip's dates/)).toBeInTheDocument();
  });

  it('explains the assistant when no one has asked it yet', async () => {
    assistantApi();
    renderApp('/trips/t3/assistant');
    expect(await screen.findByText('No one has asked the assistant yet.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Your request' })).toBeInTheDocument();
    expect(screen.getByText('0 of 1,000 characters')).toBeInTheDocument();
  });

  it('offers to try again when the conversation cannot load', async () => {
    assistantApi({
      messages: inTurn(apiError(500, 'INTERNAL', 'Something went wrong.'), messagesReply([])),
    });
    const { user } = renderApp('/trips/t3/assistant');
    expect(
      await screen.findByRole('heading', { name: "Couldn't load the conversation" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No one has asked the assistant yet.')).toBeInTheDocument();
  });

  it('lets viewers follow a run but not ask or stop', async () => {
    assistantApi({
      role: 'viewer',
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1', status: 'running', stopReason: null })) },
    });
    renderApp('/trips/t3/assistant');
    expect(await screen.findByText('Working on it…')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only the trip owner and editors can ask the assistant. You can follow its work here.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop the assistant' })).not.toBeInTheDocument();
  });

  it('lets editors ask and stop', async () => {
    assistantApi({
      role: 'editor',
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1', status: 'running', stopReason: null })) },
    });
    renderApp('/trips/t3/assistant');
    expect(await screen.findByRole('button', { name: 'Stop the assistant' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Your request' })).toBeInTheDocument();
  });
});

describe('Asking the assistant', () => {
  const NEW_RUN = withoutSteps(
    aRun({ id: 'run-new', status: 'running', stopReason: null, finishedAt: null }),
  );

  it('sends the request and shows it working at once', async () => {
    const start = deferred();
    const reread = deferred();
    const api = assistantApi({
      messages: inTurn(messagesReply([]), reread.route),
      extra: { 'POST /api/trips/t3/agent/runs': start.route },
    });
    const { user } = renderApp('/trips/t3/assistant');

    const box = await screen.findByRole('textbox', { name: 'Your request' });
    await user.type(box, '  Two days,{Enter}lots of forts.  ');
    expect(screen.getByText('24 of 1,000 characters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));

    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    const [sent] = api.sent('POST /api/trips/t3/agent/runs');
    expect(sent?.body).toEqual({ message: 'Two days,\nlots of forts.' });
    expect(sent?.headers['x-tripwise-csrf']).toBe('1');

    start.release({ status: 202, body: { run: NEW_RUN } });
    // Still sending until the conversation shows the request, so it cannot be sent twice.
    await waitFor(() => expect(api.sent('GET /api/trips/t3/messages')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    reread.release(
      messagesReply([
        aMessage({ id: 'm1', runId: 'run-new', content: 'Two days,\nlots of forts.' }),
      ]),
    );
    expect(await screen.findByText('Working on it…')).toBeInTheDocument();
    expect(screen.getByText('Two days, lots of forts.')).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Ask the assistant' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Stop the assistant' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'The assistant is working on the last request. Ask again once it finishes, or stop it.',
      ),
    ).toBeInTheDocument();
    // The answer already said how the run stands, so it is not read again.
    expect(api.sent('GET /api/agent/runs/run-new')).toHaveLength(0);
  });

  it('keeps steps that arrived before the answer to the request', async () => {
    const start = deferred();
    const api = assistantApi({
      messages: inTurn(
        messagesReply([]),
        messagesReply([aMessage({ id: 'm1', runId: 'run-new' })]),
      ),
      runs: {
        'run-new': runReply(
          aRun({ id: 'run-new', status: 'running', stopReason: null, steps: [TRIP_CONTEXT] }),
        ),
      },
      extra: { 'POST /api/trips/t3/agent/runs': start.route },
    });
    const { user } = renderApp('/trips/t3/assistant');
    await user.type(await screen.findByRole('textbox', { name: 'Your request' }), 'Plan it.');
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));

    // The live event comes first: the page reads the new run and its first step.
    act(() => FakeEventSource.latest().emit('run.started', { runId: 'run-new' }));
    expect(await screen.findByText(/Reading the trip's dates/)).toBeInTheDocument();

    start.release({ status: 202, body: { run: NEW_RUN } });
    expect(await screen.findByRole('button', { name: 'Ask the assistant' })).toBeEnabled();
    expect(screen.getByText(/Reading the trip's dates/)).toBeInTheDocument();
    expect(api.sent('GET /api/agent/runs/run-new')).toHaveLength(1);
  });

  it('checks the request before sending it', async () => {
    const api = assistantApi();
    const { user } = renderApp('/trips/t3/assistant');
    const box = await screen.findByRole('textbox', { name: 'Your request' });

    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(
      screen.getByText('Error: Write what you would like the assistant to plan.'),
    ).toBeInTheDocument();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(/Error: Write what you would like/);

    await user.click(box);
    await user.paste('a'.repeat(1_001));
    expect(screen.getByText('1,001 of 1,000 characters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(
      screen.getByText('Error: Use at most 1,000 characters (this has 1,001).'),
    ).toBeInTheDocument();
    expect(api.sent('POST /api/trips/t3/agent/runs')).toHaveLength(0);
  });

  it("says why the assistant can't start, and keeps the request", async () => {
    assistantApi({
      extra: {
        'POST /api/trips/t3/agent/runs': apiError(
          429,
          'AGENT_DAILY_LIMIT',
          "You have used today's assistant runs. Please try again tomorrow.",
        ),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const box = await screen.findByRole('textbox', { name: 'Your request' });
    await user.type(box, 'Plan it.');
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You have used today's assistant runs. Please try again tomorrow.",
    );
    expect(box).toHaveValue('Plan it.');
  });

  it("shows the server's verdict on the request next to the box", async () => {
    assistantApi({
      extra: {
        'POST /api/trips/t3/agent/runs': apiError(400, 'VALIDATION_ERROR', 'Check the request.', [
          { path: 'message', message: 'Must not contain control characters.' },
        ]),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const box = await screen.findByRole('textbox', { name: 'Your request' });
    await user.type(box, 'Plan it.');
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(
      await screen.findByText('Error: Must not contain control characters.'),
    ).toBeInTheDocument();
    expect(box).toHaveFocus();
  });

  it("shows someone else's run when one is already going", async () => {
    assistantApi({
      messages: inTurn(
        messagesReply([]),
        messagesReply([
          aMessage({ id: 'm1', author: { id: 'user-2', displayName: 'Priya Sharma' } }),
        ]),
      ),
      runs: { 'run-1': runReply(aRun({ id: 'run-1', status: 'running', stopReason: null })) },
      extra: {
        'POST /api/trips/t3/agent/runs': apiError(
          409,
          'RUN_ACTIVE',
          'The assistant is already working on this trip. Wait for it, or stop it.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    await user.type(await screen.findByRole('textbox', { name: 'Your request' }), 'Plan it.');
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The assistant is already working on this trip. Wait for it, or stop it.',
    );
    expect(await screen.findByText('Priya Sharma')).toBeInTheDocument();
    expect(await screen.findByText('Working on it…')).toBeInTheDocument();
  });

  it('does not send while the latest run is working', async () => {
    const api = assistantApi({
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1', status: 'running', stopReason: null })) },
    });
    const { user } = renderApp('/trips/t3/assistant');
    await screen.findByText('Working on it…');
    await user.type(screen.getByRole('textbox', { name: 'Your request' }), 'And a museum.');
    await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The assistant is already working on this trip. Wait for it, or stop it.',
    );
    expect(api.sent('POST /api/trips/t3/agent/runs')).toHaveLength(0);
  });
});

describe('Stopping the assistant', () => {
  const running = aRun({ id: 'run-1', status: 'running', stopReason: null, steps: [TRIP_CONTEXT] });
  const stopped = aRun({
    id: 'run-1',
    status: 'stopped',
    stopReason: 'user_stop',
    steps: [TRIP_CONTEXT],
  });

  it('stops the run and shows that it stopped', async () => {
    const stop = deferred();
    let stopAsked = false;
    const api = assistantApi({
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': () => runReply(stopAsked ? stopped : running) },
      extra: {
        'POST /api/agent/runs/run-1/stop': () => {
          stopAsked = true;
          return stop.route();
        },
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    await user.click(await screen.findByRole('button', { name: 'Stop the assistant' }));

    expect(screen.getByRole('button', { name: 'Stop the assistant' })).toBeDisabled();
    expect(screen.getByText('Stopping…')).toBeInTheDocument();
    expect(api.sent('POST /api/agent/runs/run-1/stop')[0]?.headers['x-tripwise-csrf']).toBe('1');

    stop.release({ status: 200, body: { run: withoutSteps(stopped) } });
    expect(await screen.findByText('Stopped by a member of the group.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop the assistant' })).not.toBeInTheDocument();
    // The steps are still there after the run was read again.
    expect(screen.getByText(/Reading the trip's dates/)).toBeInTheDocument();
  });

  it('says when the run could not be stopped', async () => {
    assistantApi({
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': runReply(running) },
      extra: {
        'POST /api/agent/runs/run-1/stop': apiError(500, 'INTERNAL', 'Something went wrong.'),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    await user.click(await screen.findByRole('button', { name: 'Stop the assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
    expect(screen.getByText('Working on it…')).toBeInTheDocument();
  });

  it('says why a run stopped early', async () => {
    assistantApi({
      messages: messagesReply([REQUEST]),
      runs: {
        'run-1': runReply(
          aRun({ id: 'run-1', status: 'failed', stopReason: 'time_limit', steps: [SAVED_DRAFT] }),
        ),
      },
    });
    renderApp('/trips/t3/assistant');
    expect(await screen.findByText('Stopped early: it ran out of time.')).toBeInTheDocument();
    // A draft saved before the end is still there to look at.
    expect(screen.getByRole('link', { name: 'See the draft plan' })).toBeInTheDocument();
  });
});

describe('Live updates on the Assistant tab', () => {
  it('follows a run step by step until it finishes', async () => {
    let run = aRun({ id: 'run-1', status: 'running', stopReason: null, steps: [TRIP_CONTEXT] });
    let messages = [REQUEST];
    assistantApi({
      messages: () => messagesReply(messages),
      runs: { 'run-1': () => runReply(run) },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('Working on it…');
    expect(screen.queryByRole('link', { name: 'See the draft plan' })).not.toBeInTheDocument();
    const stream = FakeEventSource.latest();
    act(() => stream.open());

    run = { ...run, steps: [TRIP_CONTEXT, FORT_SEARCH] };
    act(() =>
      stream.emit('run.step', {
        runId: 'run-1',
        stepNo: 4,
        kind: 'tool',
        toolName: 'search_places',
        ok: true,
      }),
    );
    expect(await screen.findByText('Searching places: castles in Jaipur')).toBeInTheDocument();

    run = {
      ...run,
      status: 'succeeded',
      stopReason: 'finished',
      steps: [...run.steps, SAVED_DRAFT],
    };
    messages = [REQUEST, REPLY];
    act(() =>
      stream.emit('run.finished', { runId: 'run-1', status: 'succeeded', stopReason: 'finished' }),
    );
    expect(await screen.findByText('Finished.')).toBeInTheDocument();
    expect(await screen.findByText(/Day 1: Amber Fort/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See the draft plan' })).toBeInTheDocument();
  });

  it('shows a run someone else started', async () => {
    let messages: TripMessage[] = [];
    assistantApi({
      messages: () => messagesReply(messages),
      runs: { 'run-1': runReply(aRun({ id: 'run-1', status: 'running', stopReason: null })) },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('No one has asked the assistant yet.');
    messages = [aMessage({ id: 'm1', author: { id: 'user-2', displayName: 'Priya Sharma' } })];
    act(() => FakeEventSource.latest().emit('run.started', { runId: 'run-1' }));
    expect(await screen.findByText('Priya Sharma')).toBeInTheDocument();
    expect(await screen.findByText('Working on it…')).toBeInTheDocument();
  });

  it('catches up when the stream opens, and says when live updates are paused', async () => {
    const api = assistantApi({
      messages: messagesReply([REQUEST]),
      runs: { 'run-1': runReply(aRun({ id: 'run-1' })) },
    });
    renderApp('/trips/t3/assistant');
    await screen.findByText('Finished.');
    const stream = FakeEventSource.latest();
    expect(stream.url).toBe('/api/trips/t3/events');

    // Anything that happened between reading the page and subscribing is read again.
    act(() => stream.open());
    await waitFor(() => expect(api.sent('GET /api/trips/t3/messages')).toHaveLength(2));
    await waitFor(() => expect(api.sent('GET /api/agent/runs/run-1')).toHaveLength(2));
    expect(api.sent('GET /api/trips/t3')).toHaveLength(1);

    act(() => stream.fail());
    expect(screen.getByText('Live updates paused. Reconnecting…')).toBeInTheDocument();
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);

    // The first retry comes within a second.
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2), { timeout: 1_500 });
    act(() => FakeEventSource.latest().open());
    expect(screen.queryByText('Live updates paused. Reconnecting…')).not.toBeInTheDocument();
    // After a gap, the whole trip is read again.
    await waitFor(() => expect(api.sent('GET /api/trips/t3')).toHaveLength(2));
    await waitFor(() => expect(api.sent('GET /api/trips/t3/messages')).toHaveLength(3));
  });
});
