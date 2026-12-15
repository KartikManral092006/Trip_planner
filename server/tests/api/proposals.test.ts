import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { TripEvent } from '../../src/events/bus.ts';
import type { ProposalView } from '../../src/services/proposalService.ts';
import { outcomeOf } from '../../src/services/proposalService.ts';
import type { Services } from '../../src/services/index.ts';
import {
  addMember,
  buildAppWithServices,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  testPrisma,
  type Client,
  type TestUser,
} from '../helpers/testApp.ts';

/*
 * Proposals and votes (PLAN.md section 14, Phase 6: "one vote per member, changeable until
 * closed"). Proposals are made the way the agent makes them, through the service; who may
 * reach each route is in tripAccess.test.ts.
 */

let services: Services;
let owner: Client;
let editor: Client;
let viewer: Client;
let viewerUser: TestUser;
let tripId: string;
let events: TripEvent[];

beforeEach(async () => {
  await resetDatabase();
  const built = buildAppWithServices();
  services = built.services;
  owner = (await signUp(built.app, 'Owner')).agent;
  editor = (await signUp(built.app, 'Editor')).agent;
  ({ agent: viewer, user: viewerUser } = await signUp(built.app, 'Viewer'));
  tripId = await createTrip(owner);
  await addMember(owner, tripId, editor, 'editor');
  await addMember(owner, tripId, viewer, 'viewer');
  events = [];
  services.events.subscribe(tripId, (event) => events.push(event));
});

afterAll(disconnect);

function propose(question = 'Which day for the temples?', labels = ['Day 1', 'Day 2', 'Day 3']) {
  return services.proposalService.createProposal(
    tripId,
    { question, options: labels.map((label) => ({ label })) },
    { createdByRunId: null },
  );
}

const optionId = (proposal: ProposalView, index: number) => proposal.options[index]?.id ?? '';

function vote(client: Client, proposal: ProposalView, index: number) {
  return client
    .post(`/api/proposals/${proposal.id}/vote`)
    .send({ optionId: optionId(proposal, index) });
}

const close = (proposal: ProposalView) => owner.post(`/api/proposals/${proposal.id}/close`);

const counts = (body: { proposal: ProposalView }) =>
  body.proposal.options.map((option) => option.votes);

describe('voting', () => {
  it('counts one vote per member, and a new vote replaces the old one', async () => {
    const proposal = await propose();

    const first = await vote(editor, proposal, 0);
    expect(first.status).toBe(200);
    expect(counts(first.body)).toEqual([1, 0, 0]);
    expect(first.body.proposal).toMatchObject({ myVote: optionId(proposal, 0), votesCast: 1 });

    const changed = await vote(editor, proposal, 2);
    expect(counts(changed.body)).toEqual([0, 0, 1]);
    expect(changed.body.proposal).toMatchObject({ myVote: optionId(proposal, 2), votesCast: 1 });
    expect(await testPrisma().vote.count()).toBe(1);
  });

  it('lets every member vote, viewers included, and shows each their own vote', async () => {
    const proposal = await propose();
    expect((await vote(owner, proposal, 1)).status).toBe(200);
    expect((await vote(editor, proposal, 1)).status).toBe(200);
    expect((await vote(viewer, proposal, 0)).status).toBe(200);

    const list = await viewer.get(`/api/trips/${tripId}/proposals`);
    expect(list.status).toBe(200);
    expect(list.body.proposals).toHaveLength(1);
    expect(list.body.proposals[0]).toMatchObject({
      question: 'Which day for the temples?',
      status: 'open',
      memberCount: 3,
      votesCast: 3,
      myVote: optionId(proposal, 0),
      outcome: null,
    });
    expect(list.body.proposals[0].options.map((o: { votes: number }) => o.votes)).toEqual([
      1, 2, 0,
    ]);
    // Counted, never attributed: nothing in the answer says who chose what.
    expect(JSON.stringify(list.body)).not.toContain(viewerUser.id);
  });

  it('refuses a vote once the proposal is closed, keeping the vote that was cast', async () => {
    const proposal = await propose();
    await vote(editor, proposal, 0);
    expect((await close(proposal)).status).toBe(200);

    const late = await vote(editor, proposal, 1);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('PROPOSAL_CLOSED');
    const fresh = await vote(viewer, proposal, 1);
    expect(fresh.status).toBe(409);
    expect(await testPrisma().vote.findMany({ select: { optionId: true } })).toEqual([
      { optionId: optionId(proposal, 0) },
    ]);
  });

  it("refuses another proposal's option, and a malformed one", async () => {
    const proposal = await propose();
    const other = await propose('Which café?', ['North', 'South']);

    const wrong = await editor
      .post(`/api/proposals/${proposal.id}/vote`)
      .send({ optionId: optionId(other, 0) });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('OPTION_NOT_FOUND');

    const malformed = await editor
      .post(`/api/proposals/${proposal.id}/vote`)
      .send({ optionId: 'first' });
    expect(malformed.status).toBe(400);
    expect(await testPrisma().vote.count()).toBe(0);
  });

  it('drops the vote of a member who leaves the trip', async () => {
    const proposal = await propose();
    await vote(viewer, proposal, 1);
    await vote(editor, proposal, 1);
    const left = await viewer.delete(`/api/trips/${tripId}/members/${viewerUser.id}`);
    expect(left.status).toBe(204);

    const list = await owner.get(`/api/trips/${tripId}/proposals`);
    expect(list.body.proposals[0]).toMatchObject({ memberCount: 2, votesCast: 1 });
  });

  it('answers "not found" when the voter stopped being a member after the route checked', async () => {
    const proposal = await propose();
    await viewer.delete(`/api/trips/${tripId}/members/${viewerUser.id}`);
    // The service is called directly, as if the route's membership check had passed just
    // before the member left.
    await expect(
      services.proposalService.vote(proposal.id, viewerUser.id, optionId(proposal, 0)),
    ).rejects.toMatchObject({ status: 404, code: 'PROPOSAL_NOT_FOUND' });
    expect(await testPrisma().vote.count()).toBe(0);
  });

  it('tells open pages that a vote was cast, without saying who cast it', async () => {
    const proposal = await propose();
    events.length = 0;
    await vote(viewer, proposal, 0);
    expect(events).toEqual([{ type: 'vote.cast', data: { proposalId: proposal.id } }]);
  });
});

describe('closing', () => {
  it('records the winner, and the owner cannot close twice', async () => {
    const proposal = await propose();
    await vote(owner, proposal, 2);
    await vote(editor, proposal, 2);
    await vote(viewer, proposal, 0);
    events.length = 0;

    const closed = await close(proposal);
    expect(closed.status).toBe(200);
    expect(closed.body.proposal).toMatchObject({
      status: 'closed',
      closedAt: expect.any(String),
      outcome: { kind: 'winner', optionId: optionId(proposal, 2) },
    });
    expect(events).toEqual([{ type: 'proposal.closed', data: { proposalId: proposal.id } }]);

    const again = await close(proposal);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PROPOSAL_CLOSED');
  });

  it('closes a tie with no winner, and an empty vote as having no votes', async () => {
    const tied = await propose();
    await vote(owner, tied, 0);
    await vote(editor, tied, 1);
    expect((await close(tied)).body.proposal.outcome).toEqual({
      kind: 'tie',
      optionIds: [optionId(tied, 0), optionId(tied, 1)],
    });

    const empty = await propose('Which café?', ['North', 'South']);
    expect((await close(empty)).body.proposal.outcome).toEqual({ kind: 'no_votes' });
  });

  it('never accepts a plan: closing changes no plan status', async () => {
    const proposal = await propose();
    await vote(owner, proposal, 0);
    await close(proposal);
    expect(await testPrisma().plan.count({ where: { status: 'accepted' } })).toBe(0);
  });
});

describe('listing', () => {
  it('lists newest first, with an empty list for a trip without votes', async () => {
    expect((await editor.get(`/api/trips/${tripId}/proposals`)).body).toEqual({ proposals: [] });
    await propose('First?');
    await propose('Second?');
    const list = await editor.get(`/api/trips/${tripId}/proposals`);
    expect(list.body.proposals.map((p: ProposalView) => p.question)).toEqual(['Second?', 'First?']);
  });
});

describe('outcomeOf', () => {
  it.each([
    ['one leader', [3, 1, 0], { kind: 'winner', optionId: 'a' }],
    ['a tie at the top', [2, 2, 1], { kind: 'tie', optionIds: ['a', 'b'] }],
    ['a tie below the top', [3, 1, 1], { kind: 'winner', optionId: 'a' }],
    ['no votes', [0, 0, 0], { kind: 'no_votes' }],
  ])('%s', (_case, votes, expected) => {
    const ids = ['a', 'b', 'c'];
    expect(
      outcomeOf(votes.map((count, index) => ({ id: ids[index] ?? '', votes: count }))),
    ).toEqual(expected);
  });
});
