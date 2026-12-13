import type { PrismaClient } from '../db.ts';
import { searchBox } from '../domain/geo.ts';
import type { Place, Prisma } from '../generated/prisma/client.ts';
import type { PlaceCategory, PlaceProvider, PlaceResult } from '../providers/places.ts';

/** PLAN.md section 9: a search returns at most 8 places. */
export const SEARCH_RESULTS_MAX = 8;
/** Smallest box searched, in km per side (data spike proposal 4; tested in D30). */
export const MIN_SEARCH_BOX_KM = 20;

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
        destBboxSouth: true,
        destBboxWest: true,
        destBboxNorth: true,
        destBboxEast: true,
      },
    });
    const box = searchBox(
      {
        south: trip.destBboxSouth,
        west: trip.destBboxWest,
        north: trip.destBboxNorth,
        east: trip.destBboxEast,
      },
      MIN_SEARCH_BOX_KM,
    );

    let results: PlaceResult[];
    if (input.category !== undefined) {
      results = await placeProvider.search({ box, category: input.category });
    } else if (input.q !== undefined) {
      results = await placeProvider.search({ box, name: input.q });
    } else {
      throw new Error('searchPlaces needs a name or a category');
    }

    const saved = await savePlaces(results.slice(0, SEARCH_RESULTS_MAX));
    return saved.map(toPlaceView);
  }

  return { searchPlaces };
}

export type PlaceService = ReturnType<typeof createPlaceService>;
