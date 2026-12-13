import { z } from 'zod';
import { defineTool, failure } from './tool.ts';

export const getTravelTimeTool = defineTool({
  name: 'get_travel_time',
  description:
    'Travel time and distance between two places by car or on foot. When the routing service ' +
    'is unavailable the answer is a straight-line estimate and says so.',
  args: z.strictObject({
    fromPlaceId: z.uuid(),
    toPlaceId: z.uuid(),
    profile: z.enum(['driving', 'walking']),
  }),
  async run(context, args) {
    const places = await context.prisma.place.findMany({
      where: { id: { in: [args.fromPlaceId, args.toPlaceId] } },
      select: { id: true, lat: true, lon: true },
    });
    const byId = new Map(places.map((place) => [place.id, place]));
    const from = byId.get(args.fromPlaceId);
    const to = byId.get(args.toPlaceId);
    if (!from || !to) {
      const missing = [args.fromPlaceId, args.toPlaceId].filter((id) => !byId.has(id));
      return failure('unknown_place', 'Unknown place ID. Use IDs that search_places returned.', {
        placeIds: missing,
      });
    }
    const leg = await context.routing.travel(
      { placeId: from.id, lat: from.lat, lon: from.lon },
      { placeId: to.id, lat: to.lat, lon: to.lon },
      args.profile,
    );
    return {
      ok: true,
      result: {
        fromPlaceId: from.id,
        toPlaceId: to.id,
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
