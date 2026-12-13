import { z } from 'zod';
import { multilineText } from '../../http/schemas.ts';
import { defineTool } from './tool.ts';

export const finishTool = defineTool({
  name: 'finish',
  description:
    'Ends the run with a short message to the group (at most 6 sentences): what the plan does, ' +
    'what members should check, and anything you could not do.',
  args: z.strictObject({ summary: multilineText(1500) }),
  run(_context, args) {
    return Promise.resolve({ ok: true, result: { ended: true }, finishSummary: args.summary });
  },
});
