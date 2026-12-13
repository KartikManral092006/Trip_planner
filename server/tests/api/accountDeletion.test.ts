import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  signUp,
  TEST_PASSWORD,
  testPrisma,
} from '../helpers/testApp.ts';

/*
 * Deleting an account is real deletion (PLAN.md section 15). Trips the user owns pass
 * to the longest-standing editor, else the longest-standing viewer, or are deleted when
 * no one else is in them (decided at the start of Phase 1).
 */

beforeEach(resetDatabase);
afterAll(disconnect);

describe('DELETE /api/auth/me with owned and shared trips', () => {
  it('hands owned trips over, deletes solo trips, and leaves other trips', async () => {
    const app = buildApp();
    const leaving = await signUp(app, 'Leaving');
    const earlyViewer = await signUp(app, 'EarlyViewer');
    const editor = await signUp(app, 'Editor');
    const lateEditor = await signUp(app, 'LateEditor');
    const host = await signUp(app, 'Host');

    const shared = await createTrip(leaving.agent, { title: 'Shared' });
    // The viewer joined first, but editors come before viewers.
    await addMember(leaving.agent, shared, earlyViewer.agent, 'viewer');
    await addMember(leaving.agent, shared, editor.agent, 'editor');
    await addMember(leaving.agent, shared, lateEditor.agent, 'editor');
    const solo = await createTrip(leaving.agent, { title: 'Solo' });
    const hosted = await createTrip(host.agent, { title: 'Hosted' });
    await addMember(host.agent, hosted, leaving.agent, 'viewer');

    const res = await leaving.agent.delete('/api/auth/me').send({ password: TEST_PASSWORD });

    expect(res.status).toBe(204);
    const prisma = testPrisma();
    const sharedTrip = await prisma.trip.findUniqueOrThrow({
      where: { id: shared },
      include: { members: true },
    });
    expect(sharedTrip.ownerId).toBe(editor.user.id);
    expect(Object.fromEntries(sharedTrip.members.map((m) => [m.userId, m.role]))).toEqual({
      [editor.user.id]: 'owner',
      [earlyViewer.user.id]: 'viewer',
      [lateEditor.user.id]: 'editor',
    });
    expect(await prisma.trip.findUnique({ where: { id: solo } })).toBeNull();
    expect(await prisma.trip.findUnique({ where: { id: hosted } })).not.toBeNull();
    expect(await prisma.tripMember.count({ where: { userId: leaving.user.id } })).toBe(0);
    expect(await prisma.invite.count({ where: { createdById: leaving.user.id } })).toBe(0);

    // The new owner can now do owner-only things.
    const patch = await editor.agent.patch(`/api/trips/${shared}`).send({ title: 'Ours now' });
    expect(patch.status).toBe(200);
  });

  it('hands over to the longest-standing viewer when there is no editor', async () => {
    const app = buildApp();
    const leaving = await signUp(app, 'Leaving');
    const first = await signUp(app, 'First');
    const second = await signUp(app, 'Second');
    const tripId = await createTrip(leaving.agent);
    await addMember(leaving.agent, tripId, first.agent, 'viewer');
    await addMember(leaving.agent, tripId, second.agent, 'viewer');

    await leaving.agent.delete('/api/auth/me').send({ password: TEST_PASSWORD });

    const trip = await testPrisma().trip.findUniqueOrThrow({ where: { id: tripId } });
    expect(trip.ownerId).toBe(first.user.id);
  });
});
