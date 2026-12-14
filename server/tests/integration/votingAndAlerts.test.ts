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

// The database's own rules for proposals, votes and weather alerts (Phase 6 migration).
// The service checks them too; these prove a bug there could not break them.

let owner: Client;
let ownerUser: TestUser;
let memberUser: TestUser;
let outsiderUser: TestUser;
let tripId: string;
let otherTripId: string;

beforeEach(async () => {
  await resetDatabase();
  const app = buildApp();
  ({ agent: owner, user: ownerUser } = await signUp(app, 'Owner'));
  const member = await signUp(app, 'Member');
  memberUser = member.user;
  const outsider = await signUp(app, 'Outsider');
  outsiderUser = outsider.user;
  tripId = await createTrip(owner);
  await addMember(owner, tripId, member.agent, 'viewer');
  // The outsider has a trip of their own, so they are a member somewhere else.
  otherTripId = await createTrip(outsider.agent, { title: 'Elsewhere' });
});

afterAll(async () => {
  await disconnect();
});

async function proposal(onTrip = tripId) {
  return testPrisma().proposal.create({
    data: {
      tripId: onTrip,
      question: 'Which day for the temple?',
      options: {
        create: [
          { position: 1, label: 'Day 1' },
          { position: 2, label: 'Day 2' },
        ],
      },
    },
    include: { options: { orderBy: { position: 'asc' } } },
  });
}

describe('votes', () => {
  it('keeps one vote per member per proposal', async () => {
    const p = await proposal();
    const vote = { proposalId: p.id, tripId, userId: memberUser.id };
    await testPrisma().vote.create({ data: { ...vote, optionId: p.options[0]!.id } });
    await expect(
      testPrisma().vote.create({ data: { ...vote, optionId: p.options[1]!.id } }),
    ).rejects.toThrow(/votes_pkey/);
  });

  it('refuses a vote from someone who is not a member of the trip', async () => {
    const p = await proposal();
    await expect(
      testPrisma().vote.create({
        data: { proposalId: p.id, tripId, userId: outsiderUser.id, optionId: p.options[0]!.id },
      }),
    ).rejects.toThrow(/votes_trip_id_user_id_fkey/);
  });

  it("refuses a vote naming another trip than the proposal's", async () => {
    const p = await proposal();
    // The outsider is a member of the other trip, but the proposal is not on it.
    await expect(
      testPrisma().vote.create({
        data: {
          proposalId: p.id,
          tripId: otherTripId,
          userId: outsiderUser.id,
          optionId: p.options[0]!.id,
        },
      }),
    ).rejects.toThrow(/votes_proposal_id_trip_id_fkey/);
  });

  it("refuses a vote for another proposal's option", async () => {
    const first = await proposal();
    const second = await proposal();
    await expect(
      testPrisma().vote.create({
        data: {
          proposalId: first.id,
          tripId,
          userId: memberUser.id,
          optionId: second.options[0]!.id,
        },
      }),
    ).rejects.toThrow(/votes_option_id_proposal_id_fkey/);
  });

  it("removes a member's votes when they leave the trip", async () => {
    const p = await proposal();
    await testPrisma().vote.create({
      data: { proposalId: p.id, tripId, userId: memberUser.id, optionId: p.options[0]!.id },
    });
    await testPrisma().tripMember.delete({
      where: { tripId_userId: { tripId, userId: memberUser.id } },
    });
    expect(await testPrisma().vote.count()).toBe(0);
    expect(await testPrisma().proposal.count()).toBe(1);
  });

  it("removes a member's votes when their account is deleted", async () => {
    const p = await proposal();
    await testPrisma().vote.create({
      data: { proposalId: p.id, tripId, userId: memberUser.id, optionId: p.options[0]!.id },
    });
    await testPrisma().user.delete({ where: { id: memberUser.id } });
    expect(await testPrisma().vote.count()).toBe(0);
  });
});

describe('proposals', () => {
  it('needs a closing time exactly when closed', async () => {
    const p = await proposal();
    await expect(
      testPrisma().proposal.update({ where: { id: p.id }, data: { status: 'closed' } }),
    ).rejects.toThrow(/proposals_closed_at_when_closed/);
    await expect(
      testPrisma().proposal.update({ where: { id: p.id }, data: { closedAt: new Date() } }),
    ).rejects.toThrow(/proposals_closed_at_when_closed/);
    await testPrisma().proposal.update({
      where: { id: p.id },
      data: { status: 'closed', closedAt: new Date() },
    });
  });

  it('refuses an empty question, an empty label and a fifth option', async () => {
    await expect(testPrisma().proposal.create({ data: { tripId, question: '' } })).rejects.toThrow(
      /proposals_question_length/,
    );
    const p = await proposal();
    await expect(
      testPrisma().proposalOption.create({ data: { proposalId: p.id, position: 3, label: '' } }),
    ).rejects.toThrow(/proposal_options_label_length/);
    await expect(
      testPrisma().proposalOption.create({ data: { proposalId: p.id, position: 5, label: 'E' } }),
    ).rejects.toThrow(/proposal_options_position_range/);
    await expect(
      testPrisma().proposalOption.create({ data: { proposalId: p.id, position: 2, label: 'B' } }),
    ).rejects.toThrow(/proposal_options_proposal_id_position_key/);
  });

  it('deletes proposals, options and votes with the trip', async () => {
    const p = await proposal();
    await testPrisma().vote.create({
      data: { proposalId: p.id, tripId, userId: ownerUser.id, optionId: p.options[0]!.id },
    });
    expect((await owner.delete(`/api/trips/${tripId}`)).status).toBe(204);
    expect(await testPrisma().proposal.count()).toBe(0);
    expect(await testPrisma().proposalOption.count()).toBe(0);
    expect(await testPrisma().vote.count()).toBe(0);
  });
});

describe('weather alerts', () => {
  async function outdoorItem() {
    const place = await testPrisma().place.create({
      data: {
        provider: 'test',
        providerRef: 'N1',
        name: 'Garden',
        category: 'leisure:garden',
        lat: 35,
        lon: 135.7,
        address: 'Kyoto',
        raw: {},
        fetchedAt: new Date(),
      },
    });
    const plan = await testPrisma().plan.create({
      data: { tripId, versionNo: 1, validation: {} },
    });
    return testPrisma().planItem.create({
      data: {
        planId: plan.id,
        dayNo: 1,
        position: 1,
        placeId: place.id,
        startMin: 600,
        endMin: 660,
        outdoor: true,
      },
    });
  }

  const alert = (planItemId: string) => ({
    tripId,
    planItemId,
    date: new Date('2027-04-02'),
    reason: 'rain_risk' as const,
    details: { precipitationProbability: 80 },
  });

  it('keeps one open alert per item and reason, and allows a new one once resolved', async () => {
    const item = await outdoorItem();
    const first = await testPrisma().weatherAlert.create({ data: alert(item.id) });
    await expect(testPrisma().weatherAlert.create({ data: alert(item.id) })).rejects.toThrow(
      /weather_alerts_one_open_per_item/,
    );

    await testPrisma().weatherAlert.update({
      where: { id: first.id },
      data: { resolved: true, resolvedAt: new Date() },
    });
    await testPrisma().weatherAlert.create({ data: alert(item.id) });
    expect(await testPrisma().weatherAlert.count()).toBe(2);
  });

  it('needs a resolving time exactly when resolved', async () => {
    const item = await outdoorItem();
    await expect(
      testPrisma().weatherAlert.create({ data: { ...alert(item.id), resolved: true } }),
    ).rejects.toThrow(/weather_alerts_resolved_at_when_resolved/);
    await expect(
      testPrisma().weatherAlert.create({ data: { ...alert(item.id), resolvedAt: new Date() } }),
    ).rejects.toThrow(/weather_alerts_resolved_at_when_resolved/);
  });

  it('deletes alerts with the trip', async () => {
    const item = await outdoorItem();
    await testPrisma().weatherAlert.create({ data: alert(item.id) });
    expect((await owner.delete(`/api/trips/${tripId}`)).status).toBe(204);
    expect(await testPrisma().weatherAlert.count()).toBe(0);
  });
});
