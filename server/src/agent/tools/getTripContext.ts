import { z } from 'zod';
import { buildTripContext } from '../context.ts';
import { defineTool, type JsonValue } from './tool.ts';

export const getTripContextTool = defineTool({
  name: 'get_trip_context',
  description:
    'The trip as it is now: dates, anonymous members with their budgets, pace and interests, ' +
    'the planning rules, the budget, the current plan with its validation report, and the ' +
    "group's latest votes. The first message already contains this; call it again only to " +
    'see changes.',
  args: z.strictObject({}),
  async run(context) {
    const { context: trip } = await buildTripContext(
      context.prisma,
      context.planService,
      context.proposalService,
      context.tripId,
      context.today,
      context.placeRefs,
    );
    return { ok: true, result: JSON.parse(JSON.stringify(trip)) as JsonValue };
  },
});
