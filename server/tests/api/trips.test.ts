import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  KYOTO_TRIP,
  resetDatabase,
  signUp,
  testPrisma,
} from '../helpers/testApp.ts';

beforeEach(resetDatabase);
afterAll(disconnect);

describe('POST /api/trips', () => {
  it('geocodes a destination with one match and makes the creator the owner', async () => {
    const app = buildApp();
    const { agent, user } = await signUp(app);

    const res = await agent.post('/api/trips').send(KYOTO_TRIP);

    expect(res.status).toBe(201);
    expect(res.body.trip).toMatchObject({
      title: 'Kyoto in spring',
      destination: { name: 'Kyoto', ref: 'nominatim:R357794' },
      startDate: '2027-04-02',
      endDate: '2027-04-05',
      currency: 'INR',
      status: 'draft',
      myRole: 'owner',
    });
    const { bbox, lat, lon } = res.body.trip.destination;
    expect(bbox.south).toBeLessThan(lat);
    expect(bbox.north).toBeGreaterThan(lat);
    expect(bbox.west).toBeLessThan(lon);
    expect(bbox.east).toBeGreaterThan(lon);
    const member = await testPrisma().tripMember.findUniqueOrThrow({
      where: { tripId_userId: { tripId: res.body.trip.id, userId: user.id } },
    });
    expect(member.role).toBe('owner');
  });

  it('returns the candidates when several places match, then accepts the chosen one', async () => {
    const app = buildApp();
    const { agent } = await signUp(app);
    const jaipur = { ...KYOTO_TRIP, title: 'Jaipur', destination: 'Jaipur' };

    const ambiguous = await agent.post('/api/trips').send(jaipur);

    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.error.code).toBe('DESTINATION_AMBIGUOUS');
    const candidates = ambiguous.body.error.details.candidates as {
      ref: string;
      placeType: string | null;
    }[];
    expect(candidates).toHaveLength(3);
    expect(candidates.map((candidate) => candidate.ref)).toContain('nominatim:N315734346');
    // The recorded answer's addresstype: the city, its district, and a West Bengal area (D74).
    expect(candidates.map((candidate) => candidate.placeType)).toEqual([
      'city',
      'state_district',
      'county',
    ]);
    expect(await testPrisma().trip.count()).toBe(0);

    const chosen = await agent
      .post('/api/trips')
      .send({ ...jaipur, destinationRef: 'nominatim:N315734346' });

    expect(chosen.status).toBe(201);
    expect(chosen.body.trip.destination.ref).toBe('nominatim:N315734346');
  });

  it('refuses a destinationRef that is not one of the matches', async () => {
    const { agent } = await signUp(buildApp());

    const res = await agent
      .post('/api/trips')
      .send({ ...KYOTO_TRIP, destination: 'Jaipur', destinationRef: 'nominatim:R357794' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DESTINATION_REF_INVALID');
  });

  it('answers 422 when no place matches', async () => {
    const { agent } = await signUp(buildApp());

    const res = await agent.post('/api/trips').send({ ...KYOTO_TRIP, destination: 'Atlantis' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DESTINATION_NOT_FOUND');
  });

  it('allows a 30-day trip', async () => {
    const { agent } = await signUp(buildApp());

    const res = await agent
      .post('/api/trips')
      .send({ ...KYOTO_TRIP, startDate: '2027-03-01', endDate: '2027-03-30' });

    expect(res.status).toBe(201);
  });

  it.each([
    ['an end date before the start date', { startDate: '2027-04-05', endDate: '2027-04-02' }],
    ['a trip longer than 30 days', { startDate: '2027-03-01', endDate: '2027-03-31' }],
    ['a date that does not exist', { startDate: '2027-02-30' }],
    ['a date with a time', { startDate: '2027-04-02T10:00:00Z' }],
    ['an unknown currency', { currency: 'ABC' }],
    ['a lowercase currency', { currency: 'inr' }],
    ['an empty title', { title: '' }],
    ['a title with a newline', { title: 'Kyoto\nspring' }],
    ['a malformed destinationRef', { destinationRef: 'R357794' }],
  ])('rejects %s', async (_label, change) => {
    const { agent } = await signUp(buildApp());

    const res = await agent.post('/api/trips').send({ ...KYOTO_TRIP, ...change });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /api/trips', () => {
  it("lists only the user's own trips, by start date, with their role", async () => {
    const app = buildApp();
    const asha = await signUp(app, 'Asha');
    const ravi = await signUp(app, 'Ravi');
    const later = await createTrip(asha.agent, {
      title: 'Later',
      startDate: '2027-06-01',
      endDate: '2027-06-03',
    });
    const sooner = await createTrip(ravi.agent, {
      title: 'Sooner',
      startDate: '2027-05-01',
      endDate: '2027-05-02',
    });
    await createTrip(ravi.agent, { title: 'Not shared' });
    await addMember(ravi.agent, sooner, asha.agent, 'viewer');

    const res = await asha.agent.get('/api/trips');

    expect(res.status).toBe(200);
    expect(
      res.body.trips.map((trip: { id: string; myRole: string }) => [trip.id, trip.myRole]),
    ).toEqual([
      [sooner, 'viewer'],
      [later, 'owner'],
    ]);
  });
});

describe('GET /api/trips/:id', () => {
  it('returns the trip with the caller’s role', async () => {
    const app = buildApp();
    const owner = await signUp(app, 'Owner');
    const editor = await signUp(app, 'Editor');
    const tripId = await createTrip(owner.agent);
    await addMember(owner.agent, tripId, editor.agent, 'editor');

    const res = await editor.agent.get(`/api/trips/${tripId}`);

    expect(res.status).toBe(200);
    expect(res.body.trip).toMatchObject({ id: tripId, myRole: 'editor' });
  });
});

describe('PATCH /api/trips/:id', () => {
  it('lets the owner change the title, dates and currency', async () => {
    const { agent } = await signUp(buildApp());
    const tripId = await createTrip(agent);

    const res = await agent
      .patch(`/api/trips/${tripId}`)
      .send({ title: 'Kyoto, again', endDate: '2027-04-08', currency: 'JPY' });

    expect(res.status).toBe(200);
    expect(res.body.trip).toMatchObject({
      title: 'Kyoto, again',
      startDate: '2027-04-02',
      endDate: '2027-04-08',
      currency: 'JPY',
    });
  });

  it('checks the dates the trip would have after the change', async () => {
    const { agent } = await signUp(buildApp());
    const tripId = await createTrip(agent); // 2027-04-02 to 2027-04-05

    const res = await agent.patch(`/api/trips/${tripId}`).send({ startDate: '2027-04-10' });

    expect(res.status).toBe(400);
  });

  it.each([
    ['an empty body', {}],
    ['a destination change', { destination: 'Rishikesh' }],
    ['a status change', { status: 'finalized' }],
  ])('rejects %s', async (_label, body) => {
    const { agent } = await signUp(buildApp());
    const tripId = await createTrip(agent);

    const res = await agent.patch(`/api/trips/${tripId}`).send(body);

    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/trips/:id', () => {
  it('deletes the trip and everything under it', async () => {
    const app = buildApp();
    const owner = await signUp(app, 'Owner');
    const viewer = await signUp(app, 'Viewer');
    const tripId = await createTrip(owner.agent);
    await addMember(owner.agent, tripId, viewer.agent, 'viewer');
    await owner.agent.put(`/api/trips/${tripId}/category-budgets`).send({ food: '800' });

    const res = await owner.agent.delete(`/api/trips/${tripId}`);

    expect(res.status).toBe(204);
    expect((await owner.agent.get(`/api/trips/${tripId}`)).status).toBe(404);
    const prisma = testPrisma();
    expect(await prisma.tripMember.count({ where: { tripId } })).toBe(0);
    expect(await prisma.invite.count({ where: { tripId } })).toBe(0);
    expect(await prisma.categoryBudget.count({ where: { tripId } })).toBe(0);
    expect(await prisma.user.count()).toBe(2); // the people stay
  });
});
