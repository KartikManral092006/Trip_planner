import type { PrismaClient } from '../db.ts';
import { boxAround, boxUnion, searchBox, type BoundingBox, type LatLon } from '../domain/geo.ts';
import type { Place, Prisma } from '../generated/prisma/client.ts';
import { VALIDATION_SETTINGS } from '../planning/settings.ts';
import type { PlaceCategory, PlaceProvider, PlaceResult } from '../providers/places.ts';

/** PLAN.md section 9: a search returns at most 8 places. */
export const SEARCH_RESULTS_MAX = 8;
/** Smallest box searched, in km per side (data spike proposal 4; tested in D30). */
export const MIN_SEARCH_BOX_KM = 20;

/**
 * The boxes a trip's searches use (D30, D62).
 *
 * - A category search covers the destination: its own box, grown to at least 20 km a side.
 *   A wider box would fill the 8 results with the region's best-known places instead.
 * - A name search asks for one place, so it can reach further without burying it: the
 *   category box plus every point within the distance a plan allows from the destination
 *   centre (60 km, the validator's own setting), so day trips can be found.
 */
export function searchBoxes(trip: { box: BoundingBox; centre: LatLon }) {
  const category = searchBox(trip.box, MIN_SEARCH_BOX_KM);
  const name = boxUnion(category, boxAround(trip.centre, VALIDATION_SETTINGS.maxDistanceKm));
  return { category, name };
}

export interface PlaceView {
  id: string;
  name: string;
  localName: string | null;
  category: string;
  lat: number;
  lon: number;
  address: string;
}

const toPlaceView = (place: Place): PlaceView => ({
  id: place.id,
  name: place.name,
  localName: place.localName,
  category: place.category,
  lat: place.lat,
  lon: place.lon,
  address: place.address,
});

export function createPlaceService(deps: { prisma: PrismaClient; placeProvider: PlaceProvider }) {
  const { prisma, placeProvider } = deps;

  /** Stores each place once, keyed by provider and provider ID; refreshes it if known. */
  function savePlaces(results: PlaceResult[]) {
    return prisma.$transaction(
      results.map((result) => {
        const data = {
          name: result.name,
          localName: result.localName,
          category: result.category,
          lat: result.lat,
          lon: result.lon,
          address: result.address,
          raw: result.raw as Prisma.InputJsonValue,
          fetchedAt: result.fetchedAt,
        };
        return prisma.place.upsert({
          where: {
            provider_providerRef: { provider: result.provider, providerRef: result.providerRef },
          },
          create: { provider: result.provider, providerRef: result.providerRef, ...data },
          update: data,
        });
      }),
    );
  }

  /**
   * Searches the trip's destination for places by name or category, stores them, and
   * returns them with their database IDs: the only IDs a plan may use (PLAN.md section 5).
   * Provider failures propagate as ProviderError; the error handler answers 503.
   */
  async function searchPlaces(
    tripId: string,
    input: { q?: string | undefined; category?: PlaceCategory | undefined },
  ): Promise<PlaceView[]> {
    const trip = await prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: {
        destLat: true,
        destLon: true,
        destBboxSouth: true,
        destBboxWest: true,
        destBboxNorth: true,
        destBboxEast: true,
      },
    });
    const boxes = searchBoxes({
      box: {
        south: trip.destBboxSouth,
        west: trip.destBboxWest,
        north: trip.destBboxNorth,
        east: trip.destBboxEast,
      },
      centre: { lat: trip.destLat, lon: trip.destLon },
    });

    let results: PlaceResult[];
    if (input.category !== undefined) {
      results = await placeProvider.search({ box: boxes.category, category: input.category });
    } else if (input.q !== undefined) {
      results = await placeProvider.search({ box: boxes.name, name: input.q });
    } else {
      throw new Error('searchPlaces needs a name or a category');
    }

    const saved = await savePlaces(results.slice(0, SEARCH_RESULTS_MAX));
    return saved.map(toPlaceView);
  }

  return { searchPlaces };
}

export type PlaceService = ReturnType<typeof createPlaceService>;
