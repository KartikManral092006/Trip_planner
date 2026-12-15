import { z } from 'zod';
import { multilineText } from '../../http/schemas.ts';
import { defineTool } from './tool.ts';

/*
 * `cannotBeDone` is required, so every finished run says in a form code can count whether
 * the model judged the request impossible within the group's limits (D81). The evaluation
 * reads it from the recorded step's arguments (PLAN.md section 12).
 */
export const finishTool = defineTool({
  name: 'finish',
  description:
    'Ends the run with a short message to the group (at most 6 sentences): what the plan does, ' +
    'what members should check, and anything you could not do. Set cannotBeDone to true only ' +
    'when the request cannot be met within the group’s limits, and say what stands in the way.',
  args: z.strictObject({ summary: multilineText(1500), cannotBeDone: z.boolean() }),
  run(_context, args) {
    return Promise.resolve({ ok: true, result: { ended: true }, finishSummary: args.summary });
  },
});
