import { z } from 'zod';
import { placeRefSchema, UNKNOWN_PLACE_MESSAGE } from '../placeRefs.ts';
import { defineTool, failure } from './tool.ts';

export const getTravelTimeTool = defineTool({
  name: 'get_travel_time',
  description:
    'Travel time and distance between two places by car or on foot. When the routing service ' +
    'is unavailable the answer is a straight-line estimate and says so.',
  args: z.strictObject({
    fromPlaceId: placeRefSchema,
    toPlaceId: placeRefSchema,
    profile: z.enum(['driving', 'walking']),
  }),
  async run(context, args) {
    const refs = [args.fromPlaceId, args.toPlaceId];
    const missing = refs.filter((ref) => context.placeRefs.placeIdFor(ref) === undefined);
    if (missing.length > 0) {
      return failure('unknown_place', UNKNOWN_PLACE_MESSAGE, { placeIds: missing });
    }
    const ids = refs.map((ref) => context.placeRefs.placeIdFor(ref) ?? '');
    const places = await context.prisma.place.findMany({
      where: { id: { in: ids } },
      select: { id: true, lat: true, lon: true },
    });
    const byId = new Map(places.map((place) => [place.id, place]));
    const [from, to] = ids.map((id) => byId.get(id));
    // Every reference points at a place a tool read from the database in this run.
    if (!from || !to) throw new Error('A place reference points at no stored place');
    const leg = await context.routing.travel(
      { placeId: from.id, lat: from.lat, lon: from.lon },
      { placeId: to.id, lat: to.lat, lon: to.lon },
      args.profile,
    );
    return {
      ok: true,
      result: {
        fromPlaceId: args.fromPlaceId,
        toPlaceId: args.toPlaceId,
        profile: args.profile,
        // Rounded up, so a plan built on it never has too little time.
        durationMin: Math.ceil(leg.durationS / 60),
        distanceKm: Math.round(leg.distanceM / 100) / 10,
        estimated: leg.estimated,
        ...(leg.estimated
          ? { note: 'A straight-line estimate: the routing service was unavailable.' }
          : {}),
      },
    };
  },
});
