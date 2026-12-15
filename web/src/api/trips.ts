import { ApiError, apiFetch } from './client.ts';

export type MemberRole = 'owner' | 'editor' | 'viewer';

/** A trip as the API returns it (TripView in server/src/services/tripService.ts). */
export interface Trip {
  id: string;
  title: string;
  destination: {
    name: string;
    ref: string;
    lat: number;
    lon: number;
    bbox: { south: number; west: number; north: number; east: number };
  };
  /** Calendar dates such as "2027-01-15", with no time zone. */
  startDate: string;
  endDate: string;
  currency: string;
  status: 'draft' | 'planning' | 'finalized';
  createdAt: string;
  myRole: MemberRole;
  /** Whether the accepted plan needs a re-plan, and why (D76, D78). */
  replan: ReplanStatus;
}

/** ReplanStatus in server/src/services/planService.ts: worked out, never stored. */
export interface ReplanStatus {
  needed: boolean;
  /** The accepted plan's version; null when no plan is accepted. */
  acceptedVersionNo: number | null;
  /** Errors in the accepted plan's latest check. */
  planErrors: number;
  /** Open weather alerts on the accepted plan's items. */
  weatherAlerts: number;
}

export interface NewTrip {
  title: string;
  destination: string;
  /** The chosen place, when the destination matched several (see destinationChoices). */
  destinationRef?: string;
  startDate: string;
  endDate: string;
}

/** One place a destination could mean, from a 409 DESTINATION_AMBIGUOUS answer. */
export interface DestinationChoice {
  ref: string;
  name: string;
  displayName: string;
  /** Nominatim's word for the kind of place ("city", "state_district"), or null (D74). */
  placeType: string | null;
}

export const TRIPS_KEY = ['trips'] as const;
export const tripKey = (tripId: string) => ['trips', tripId] as const;

export async function listTrips(): Promise<Trip[]> {
  return (await apiFetch<{ trips: Trip[] }>('/trips')).trips;
}

export async function getTrip(tripId: string): Promise<Trip> {
  return (await apiFetch<{ trip: Trip }>(`/trips/${encodeURIComponent(tripId)}`)).trip;
}

/** Deletes the trip for everyone (owner only, DELETE /trips/:id). */
export async function deleteTrip(tripId: string): Promise<void> {
  await apiFetch<undefined>(`/trips/${tripId}`, { method: 'DELETE' });
}

export async function createTrip(input: NewTrip): Promise<Trip> {
  return (await apiFetch<{ trip: Trip }>('/trips', { method: 'POST', body: input })).trip;
}

/**
 * The places offered when a destination matched several, or null for any other error.
 * The API looks the destination up when the trip is created (never while typing, as
 * Nominatim's policy asks) and lists the matches in the error's details.
 */
export function destinationChoices(error: unknown): DestinationChoice[] | null {
  if (!(error instanceof ApiError) || error.code !== 'DESTINATION_AMBIGUOUS') return null;
  const details = error.details as { candidates?: unknown } | undefined;
  if (!Array.isArray(details?.candidates)) return null;
  const choices = details.candidates.filter(isDestinationChoice);
  return choices.length > 0 ? choices : null;
}

function isDestinationChoice(value: unknown): value is DestinationChoice {
  if (typeof value !== 'object' || value === null) return false;
  const choice = value as Record<string, unknown>;
  return (
    ['ref', 'name', 'displayName'].every((key) => typeof choice[key] === 'string') &&
    (choice.placeType === null || typeof choice.placeType === 'string')
  );
}
