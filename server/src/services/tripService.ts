import type { PrismaClient } from '../db.ts';
import { findTripDatesProblem, formatDateOnly, parseDateOnly } from '../domain/dates.ts';
import type { MemberRole, TripStatus } from '../generated/prisma/enums.ts';
import type { Trip } from '../generated/prisma/client.ts';
import { AppError } from '../http/errors.ts';
import type { PlaceProvider } from '../providers/places.ts';
import { NO_REPLAN, type PlanService, type ReplanStatus } from './planService.ts';

export interface TripView {
  id: string;
  title: string;
  destination: {
    name: string;
    ref: string;
    lat: number;
    lon: number;
    bbox: { south: number; west: number; north: number; east: number };
  };
  startDate: string;
  endDate: string;
  currency: string;
  status: TripStatus;
  createdAt: string;
  myRole: MemberRole;
  /** Whether the accepted plan needs a re-plan, and why (D76, D78). */
  replan: ReplanStatus;
}

function toTripView(trip: Trip, myRole: MemberRole, replan: ReplanStatus): TripView {
  return {
    id: trip.id,
    title: trip.title,
    destination: {
      name: trip.destinationName,
      ref: trip.destinationRef,
      lat: trip.destLat,
      lon: trip.destLon,
      bbox: {
        south: trip.destBboxSouth,
        west: trip.destBboxWest,
        north: trip.destBboxNorth,
        east: trip.destBboxEast,
      },
    },
    startDate: formatDateOnly(trip.startDate),
    endDate: formatDateOnly(trip.endDate),
    currency: trip.currency,
    status: trip.status,
    createdAt: trip.createdAt.toISOString(),
    myRole,
    replan,
  };
}

function assertValidDates(start: Date, end: Date): void {
  const problem = findTripDatesProblem(start, end);
  if (problem) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The request is not valid.', [
      { path: 'endDate', message: problem },
    ]);
  }
}

export function createTripService(deps: {
  prisma: PrismaClient;
  placeProvider: PlaceProvider;
  plans: Pick<PlanService, 'revalidateTrip' | 'replanStatus'>;
}) {
  const { prisma, placeProvider, plans } = deps;

  const replanOf = async (tripId: string) =>
    (await plans.replanStatus([tripId])).get(tripId) ?? NO_REPLAN;

  /**
   * Geocodes the destination once. With several matches and no choice yet, answers 409
   * with the candidates; the client repeats the request with `destinationRef` set to the
   * chosen candidate's ref (PLAN.md section 11).
   */
  async function createTrip(
    userId: string,
    input: {
      title: string;
      destination: string;
      destinationRef?: string | undefined;
      startDate: string;
      endDate: string;
      currency: string;
    },
  ): Promise<TripView> {
    const startDate = parseDateOnly(input.startDate);
    const endDate = parseDateOnly(input.endDate);
    assertValidDates(startDate, endDate);

    const candidates = await placeProvider.geocode(input.destination);
    if (candidates.length === 0) {
      throw new AppError(422, 'DESTINATION_NOT_FOUND', 'No place matches this destination.');
    }

    let chosen = candidates[0];
    if (input.destinationRef !== undefined) {
      chosen = candidates.find((candidate) => candidate.ref === input.destinationRef);
      if (!chosen) {
        throw new AppError(
          422,
          'DESTINATION_REF_INVALID',
          'destinationRef is not one of the matches for this destination.',
        );
      }
    } else if (candidates.length > 1) {
      throw new AppError(
        409,
        'DESTINATION_AMBIGUOUS',
        'Several places match this destination. Send the chosen one as destinationRef.',
        {
          candidates: candidates.map(({ ref, name, displayName, kind, placeType }) => ({
            ref,
            name,
            displayName,
            kind,
            placeType,
          })),
        },
      );
    }
    if (!chosen) throw new Error('unreachable: candidates was checked to be non-empty');

    const trip = await prisma.trip.create({
      data: {
        ownerId: userId,
        title: input.title,
        destinationName: chosen.name,
        destinationRef: chosen.ref,
        destLat: chosen.lat,
        destLon: chosen.lon,
        destBboxSouth: chosen.bbox.south,
        destBboxWest: chosen.bbox.west,
        destBboxNorth: chosen.bbox.north,
        destBboxEast: chosen.bbox.east,
        startDate,
        endDate,
        currency: input.currency,
        // The trip and its owner membership are written in one statement.
        members: { create: { userId, role: 'owner' } },
      },
    });
    return toTripView(trip, 'owner', NO_REPLAN);
  }

  async function listTrips(userId: string): Promise<TripView[]> {
    const memberships = await prisma.tripMember.findMany({
      where: { userId },
      include: { trip: true },
      orderBy: { trip: { startDate: 'asc' } },
    });
    const replans = await plans.replanStatus(memberships.map((membership) => membership.tripId));
    return memberships.map((membership) =>
      toTripView(membership.trip, membership.role, replans.get(membership.tripId) ?? NO_REPLAN),
    );
  }

  async function getTrip(tripId: string, myRole: MemberRole): Promise<TripView> {
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    return toTripView(trip, myRole, await replanOf(tripId));
  }

  async function updateTrip(
    tripId: string,
    myRole: MemberRole,
    patch: { title?: string; startDate?: string; endDate?: string; currency?: string },
  ): Promise<TripView> {
    const current = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    // Validate the dates the trip will have after the change, not just the ones sent.
    const startDate = patch.startDate ? parseDateOnly(patch.startDate) : current.startDate;
    const endDate = patch.endDate ? parseDateOnly(patch.endDate) : current.endDate;
    assertValidDates(startDate, endDate);

    const trip = await prisma.trip.update({
      where: { id: tripId },
      data: {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.currency === undefined ? {} : { currency: patch.currency }),
        startDate,
        endDate,
      },
    });
    // The validator reads the dates and the currency; a new title changes nothing it checks.
    if (
      patch.startDate !== undefined ||
      patch.endDate !== undefined ||
      patch.currency !== undefined
    ) {
      await plans.revalidateTrip(tripId);
    }
    return toTripView(trip, myRole, await replanOf(tripId));
  }

  async function deleteTrip(tripId: string): Promise<void> {
    // Cascades delete members, invites and budgets (PLAN.md section 7).
    await prisma.trip.delete({ where: { id: tripId } });
  }

  return { createTrip, listTrips, getTrip, updateTrip, deleteTrip };
}

export type TripService = ReturnType<typeof createTripService>;
