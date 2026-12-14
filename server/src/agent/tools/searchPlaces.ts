import { z } from 'zod';
import { distanceKm } from '../../domain/geo.ts';
import { VALIDATION_SETTINGS } from '../../planning/settings.ts';
import { PLACE_CATEGORIES } from '../../providers/places.ts';
import { cleanLine } from '../prompt.ts';
import { defineTool } from './tool.ts';

const round1 = (value: number) => Math.round(value * 10) / 10;

export const searchPlacesTool = defineTool({
  name: 'search_places',
  description:
    'Searches the map data (OpenStreetMap) around the destination and returns at most 8 places ' +
    'with their placeId, a short ID made from the name: with those in the current plan, the ' +
    'only IDs a plan may use. Search by category (a kind of place, in and near the ' +
    `destination) or by name (one specific place, up to ${VALIDATION_SETTINGS.maxDistanceKm} ` +
    'km away, for day trips), never both. distanceKm is from the destination centre.',
  args: z
    .strictObject({
      category: z
        .enum(PLACE_CATEGORIES)
        .optional()
        .describe('A kind of place. Prefer this for finding things to do.'),
      name: z
        .string()
        .trim()
        .min(2)
        .max(100)
        .refine((value) => !/\p{Cc}/u.test(value), 'Must not contain control characters.')
        .optional()
        .describe('The name of one specific place, such as "Kinkaku-ji".'),
    })
    .refine(
      (args) => (args.name === undefined) !== (args.category === undefined),
      'Send either category or name, not both.',
    ),
  async run(context, args) {
    const places = await context.placeService.searchPlaces(context.tripId, {
      q: args.name,
      category: args.category,
    });
    const trip = await context.prisma.trip.findUniqueOrThrow({
      where: { id: context.tripId },
      select: { destLat: true, destLon: true },
    });
    const centre = { lat: trip.destLat, lon: trip.destLon };
    return {
      ok: true,
      result: {
        places: places.map((place) => ({
          placeId: context.placeRefs.refFor(place),
          name: cleanLine(place.name, 80),
          ...(place.localName === null ? {} : { localName: cleanLine(place.localName, 80) }),
          category: place.category,
          distanceKm: round1(distanceKm(centre, place)),
        })),
        ...(places.length === 0
          ? { note: 'No places found. Try another category, or a different name.' }
          : {}),
      },
    };
  },
});
