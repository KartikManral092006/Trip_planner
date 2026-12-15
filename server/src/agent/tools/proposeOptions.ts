import { z } from 'zod';
import { plainText } from '../../http/schemas.ts';
import { AppError } from '../../http/errors.ts';
import { MAX_OPTIONS, MIN_OPTIONS } from '../../services/proposalService.ts';
import { defineTool, failure } from './tool.ts';

/*
 * Asks the group to vote (PLAN.md section 9). The agent never decides for the group: members
 * vote in the app, the owner closes the vote (D76), and a plan named by an option is still
 * accepted only by the owner. A later run sees the result in the trip context.
 */
export const proposeOptionsTool = defineTool({
  name: 'propose_options',
  description:
    'Asks the group to vote on a real choice between 2 and 4 options, for example two saved ' +
    'plan versions without errors, or which day suits a long excursion. Give each option a ' +
    'short label, optional details, and planVersion when it is a saved plan. Members vote in ' +
    'the app and the owner closes the vote; you see the result in the trip context in a ' +
    'later run.',
  args: z.strictObject({
    question: plainText(300),
    options: z
      .array(
        z.strictObject({
          label: plainText(120),
          details: plainText(300).optional(),
          planVersion: z.int().positive().optional(),
        }),
      )
      .min(MIN_OPTIONS)
      .max(MAX_OPTIONS),
  }),
  async run(context, args) {
    try {
      const proposal = await context.proposalService.createProposal(context.tripId, args, {
        createdByRunId: context.runId,
      });
      return {
        ok: true,
        result: {
          proposalId: proposal.id,
          options: proposal.options.map((option) => ({
            position: option.position,
            label: option.label,
            planVersion: option.plan?.versionNo ?? null,
          })),
          note: 'The group votes in the app. Tell them in your finish message what they are voting on.',
        },
      };
    } catch (error) {
      // A refusal the model can act on (an unknown plan version, a plan with errors).
      if (error instanceof AppError && error.status === 422) {
        return failure(error.code.toLowerCase(), error.message);
      }
      throw error;
    }
  },
});
