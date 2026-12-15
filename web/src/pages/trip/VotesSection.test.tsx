import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Proposal } from '../../api/proposals.ts';
import type { MemberRole } from '../../api/trips.ts';
import {
  anOption,
  aProposal,
  apiError,
  aTrip,
  fakeApi,
  signedIn,
  type Route,
} from '../../test/fakeApi.ts';
import { FakeEventSource } from '../../test/fakeEventSource.ts';
import { renderApp } from '../../test/renderApp.tsx';

/*
 * Votes on the Assistant tab (D77, D80): counted, never shown by name; every member votes;
 * only the owner closes. The questions and options are the model's words, shown as text.
 */

const FORT_VOTE = aProposal({
  id: 'pr1',
  question: 'Which day should the forts be?',
  memberCount: 3,
  votesCast: 2,
  options: [
    anOption({
      id: 'o1',
      position: 1,
      label: 'Forts on day 1',
      details: 'Amber Fort early, before the heat.',
      plan: { id: 'p2', versionNo: 2, status: 'proposed' },
      votes: 2,
    }),
    anOption({ id: 'o2', position: 2, label: 'Forts on day 2', votes: 0 }),
  ],
});

const proposalsReply = (proposals: Proposal[]) => ({ status: 200, body: { proposals } });

function votesApi(options: {
  role?: MemberRole;
  proposals?: Route;
  extra?: Record<string, Route>;
}) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips/t3': {
      status: 200,
      body: { trip: aTrip({ id: 't3', myRole: options.role ?? 'owner' }) },
    },
    'GET /api/trips/t3/messages': { status: 200, body: { messages: [] } },
    'GET /api/trips/t3/proposals': options.proposals ?? proposalsReply([FORT_VOTE]),
    ...options.extra,
  });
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

const voteCard = async (question = 'Which day should the forts be?') =>
  within(await screen.findByRole('article', { name: question }));

describe('Votes on the Assistant tab', () => {
  it('shows an open vote: counts, the assistant’s details and a link to the plan version', async () => {
    votesApi({ role: 'viewer' });
    renderApp('/trips/t3/assistant');
    const card = await voteCard();

    expect(card.getByText(/Open\. Asked/)).toHaveTextContent('2 votes from 3 members.');
    expect(card.getByRole('radio', { name: 'Forts on day 1 2 votes' })).not.toBeChecked();
    expect(card.getByRole('radio', { name: 'Forts on day 2 0 votes' })).not.toBeChecked();
    expect(card.getByRole('radio', { name: /Forts on day 1/ })).toHaveAccessibleDescription(
      'Amber Fort early, before the heat. See plan version 2 (proposed)',
    );
    expect(card.getByRole('link', { name: 'See plan version 2' })).toHaveAttribute(
      'href',
      '/trips/t3?version=2',
    );
    // Counts only: nothing says who voted for what.
    expect(screen.getByText(/Votes are counted, never shown by name/)).toBeInTheDocument();
  });

  it('lets any member vote, then change the vote', async () => {
    const voted = (optionId: string): Proposal => ({
      ...FORT_VOTE,
      votesCast: 3,
      myVote: optionId,
      options: FORT_VOTE.options.map((option) =>
        option.id === optionId ? { ...option, votes: option.votes + 1 } : option,
      ),
    });
    const api = votesApi({
      role: 'viewer',
      extra: {
        'POST /api/proposals/pr1/vote': (request) => ({
          status: 200,
          body: { proposal: voted((request.body as { optionId: string }).optionId) },
        }),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const card = await voteCard();

    await user.click(card.getByRole('radio', { name: /Forts on day 2/ }));
    await user.click(card.getByRole('button', { name: 'Vote' }));

    expect(await card.findByText('Your vote is saved.')).toHaveAttribute('role', 'status');
    expect(api.sent('POST /api/proposals/pr1/vote')[0]?.body).toEqual({ optionId: 'o2' });
    expect(
      card.getByRole('radio', { name: 'Forts on day 2 1 vote, including yours' }),
    ).toBeChecked();
    expect(card.getByText('Your choice (you can change it)')).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Change my vote' })).toBeInTheDocument();
    // Anyone may vote, but only the owner closes.
    expect(card.queryByRole('button', { name: 'Close the vote' })).not.toBeInTheDocument();
  });

  it('asks for a choice before sending anything', async () => {
    const api = votesApi({ role: 'editor' });
    const { user } = renderApp('/trips/t3/assistant');
    const card = await voteCard();

    await user.click(card.getByRole('button', { name: 'Vote' }));

    expect(card.getByRole('alert')).toHaveTextContent('Choose an option first.');
    expect(api.sent('POST /api/proposals/pr1/vote')).toHaveLength(0);
  });

  it('shows the result when the vote closed while the person was choosing', async () => {
    const closed: Proposal = {
      ...FORT_VOTE,
      status: 'closed',
      closedAt: '2026-12-14T11:00:00.000Z',
      outcome: { kind: 'winner', optionId: 'o1' },
    };
    const api = votesApi({
      role: 'editor',
      proposals: inTurn(proposalsReply([FORT_VOTE]), proposalsReply([closed])),
      extra: {
        'POST /api/proposals/pr1/vote': apiError(
          409,
          'PROPOSAL_CLOSED',
          'This vote is closed: it can no longer be changed.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const card = await voteCard();

    await user.click(card.getByRole('radio', { name: /Forts on day 2/ }));
    await user.click(card.getByRole('button', { name: 'Vote' }));

    expect(await card.findByText('The group chose: Forts on day 1.')).toBeInTheDocument();
    expect(card.queryByRole('radio')).not.toBeInTheDocument();
    expect(api.sent('GET /api/trips/t3/proposals')).toHaveLength(2);
  });

  it('lets the owner close a vote after confirming, and shows the result', async () => {
    const api = votesApi({
      extra: {
        'POST /api/proposals/pr1/close': {
          status: 200,
          body: {
            proposal: {
              ...FORT_VOTE,
              status: 'closed',
              closedAt: '2026-12-14T11:00:00.000Z',
              outcome: { kind: 'winner', optionId: 'o1' },
            },
          },
        },
      },
    });
    const { user } = renderApp('/trips/t3/assistant');
    const card = await voteCard();

    await user.click(card.getByRole('button', { name: 'Close the vote' }));
    const question = card.getByText(/Close this vote\?/);
    expect(question).toHaveFocus();
    expect(question).toHaveTextContent('1 member has not voted yet.');
    await user.click(card.getByRole('button', { name: 'Keep it open' }));
    expect(card.getByRole('button', { name: 'Close the vote' })).toHaveFocus();
    expect(api.sent('POST /api/proposals/pr1/close')).toHaveLength(0);

    await user.click(card.getByRole('button', { name: 'Close the vote' }));
    await user.click(card.getByRole('button', { name: 'Close the vote' }));

    expect(await card.findByText('The group chose: Forts on day 1.')).toBeInTheDocument();
    expect(card.getByText(/Closed\. Asked/)).toBeInTheDocument();
    expect(api.sent('POST /api/proposals/pr1/close')).toHaveLength(1);
  });

  it('words a tie and a vote that closed with none, and marks the person’s own vote', async () => {
    const tie = aProposal({
      id: 'pr2',
      question: 'Lunch in the old city or near the lake?',
      status: 'closed',
      closedAt: '2026-12-14T11:00:00.000Z',
      votesCast: 2,
      myVote: 'o4',
      options: [
        anOption({ id: 'o3', position: 1, label: 'Old city', votes: 1 }),
        anOption({ id: 'o4', position: 2, label: 'Near the lake', votes: 1 }),
      ],
      outcome: { kind: 'tie', optionIds: ['o3', 'o4'] },
    });
    const empty = aProposal({
      id: 'pr3',
      question: 'A cooking class on day 3?',
      status: 'closed',
      closedAt: '2026-12-14T11:00:00.000Z',
      outcome: { kind: 'no_votes' },
    });
    votesApi({ proposals: proposalsReply([tie, empty]) });
    renderApp('/trips/t3/assistant');

    const tieCard = await voteCard('Lunch in the old city or near the lake?');
    expect(
      tieCard.getByText('A tie between Old city and Near the lake: nothing was decided.'),
    ).toBeInTheDocument();
    expect(tieCard.getByText('1 vote, including yours')).toBeInTheDocument();
    expect(tieCard.queryByRole('radio')).not.toBeInTheDocument();
    expect(tieCard.queryByRole('button')).not.toBeInTheDocument();
    const emptyCard = await voteCard('A cooking class on day 3?');
    expect(emptyCard.getByText('Closed with no votes.')).toBeInTheDocument();
  });

  it('shows the model’s words as text, never as markup', async () => {
    votesApi({
      proposals: proposalsReply([
        aProposal({ id: 'pr4', question: 'Forts <b>or</b> markets?', options: FORT_VOTE.options }),
      ]),
    });
    renderApp('/trips/t3/assistant');
    const card = await voteCard('Forts <b>or</b> markets?');
    expect(card.getByRole('heading', { level: 3 })).toHaveTextContent('Forts <b>or</b> markets?');
  });

  it('says when there are no votes, and offers to try again when they cannot load', async () => {
    const api = votesApi({
      proposals: inTurn(apiError(500, 'INTERNAL', 'Something went wrong.'), proposalsReply([])),
    });
    const { user } = renderApp('/trips/t3/assistant');

    expect(
      await screen.findByRole('heading', { level: 3, name: "Couldn't load the votes" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/No votes yet/)).toBeInTheDocument();
    expect(api.sent('GET /api/trips/t3/proposals')).toHaveLength(2);
  });

  it('reads the votes again when the trip’s live events say they changed', async () => {
    const api = votesApi({});
    renderApp('/trips/t3/assistant');
    await voteCard();
    act(() => FakeEventSource.latest().open());

    for (const [index, type] of ['proposal.created', 'vote.cast', 'proposal.closed'].entries()) {
      act(() => FakeEventSource.latest().emit(type, { proposalId: 'pr1' }));
      await waitFor(() => expect(api.sent('GET /api/trips/t3/proposals')).toHaveLength(index + 2));
    }
  });
});
