import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  type Client,
} from '../helpers/testApp.ts';

let tripId: string;
let owner: Client;
let viewer: Client;
let url: string;

beforeEach(async () => {
  await resetDatabase();
  const app = buildApp();
  owner = (await signUp(app, 'Owner')).agent;
  viewer = (await signUp(app, 'Viewer')).agent;
  tripId = await createTrip(owner);
  await addMember(owner, tripId, viewer, 'viewer');
  url = `/api/trips/${tripId}/category-budgets`;
});
afterAll(disconnect);

describe('category budgets', () => {
  it('starts with every category unset', async () => {
    const res = await viewer.get(url);

    expect(res.status).toBe(200);
    expect(res.body.budgets).toEqual({
      stay: null,
      food: null,
      local_transport: null,
      other: null,
    });
  });

  it('lets the owner set amounts, formatted to two decimals', async () => {
    const res = await owner.put(url).send({ stay: '2500.5', food: '800' });

    expect(res.status).toBe(200);
    expect(res.body.budgets).toEqual({
      stay: '2500.50',
      food: '800.00',
      local_transport: null,
      other: null,
    });
    expect((await viewer.get(url)).body.budgets.food).toBe('800.00');
  });

  it('replaces the whole set: categories left out are cleared', async () => {
    await owner.put(url).send({ stay: '2500', food: '800' });

    const res = await owner.put(url).send({ food: '900', other: null });

    expect(res.body.budgets).toEqual({
      stay: null,
      food: '900.00',
      local_transport: null,
      other: null,
    });
  });

  it('clears every category when the body is empty', async () => {
    await owner.put(url).send({ stay: '2500', food: '800' });

    const res = await owner.put(url).send({});

    expect(res.status).toBe(200);
    expect(Object.values(res.body.budgets)).toEqual([null, null, null, null]);
  });

  it.each([
    ['an unknown category', { flights: '100' }],
    ['a negative amount', { food: '-1' }],
    ['a number instead of a string', { food: 800 }],
  ])('rejects %s', async (_label, body) => {
    const res = await owner.put(url).send(body);

    expect(res.status).toBe(400);
  });
});
