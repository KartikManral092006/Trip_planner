import { z } from 'zod';
import { MAX_TRIP_DAYS } from '../domain/dates.ts';
import { plainText } from '../http/schemas.ts';
import { clockTimeSchema } from './clock.ts';

/*
 * The shape of a new draft plan: what the development script reads from a file now, and
 * what the agent's save_draft_plan tool will send in Phase 4 (PLAN.md section 9).
 *
 * There is deliberately no cost field. Costs are entered only by members, through
 * PATCH /plan-items/:id, so the agent cannot set one (PLAN.md section 9, D43).
 *
 * The schema checks shape only. Whether the plan makes sense (times, travel, budget) is
 * the validator's job: a plan with mistakes is still saved, with a report saying what is
 * wrong, so the agent can revise it.
 */

export const MAX_ITEMS_PER_DAY = 12;

const travelProfileSchema = z.enum(['driving', 'walking']);

/**
 * The draft plan schema with `placeId` checked by `placeIdSchema`: a stored place's UUID
 * here, or the short place reference the agent's save_draft_plan tool takes (D61).
 */
export function draftPlanSchemaWith<PlaceId extends z.ZodType<string>>(placeIdSchema: PlaceId) {
  const draftItemSchema = z.strictObject({
    placeId: placeIdSchema,
    start: clockTimeSchema,
    end: clockTimeSchema,
    outdoor: z.boolean(),
    /** How the group gets here from the previous item of the day (D38). */
    travelFromPrevious: travelProfileSchema.optional(),
    notes: plainText(500).optional(),
  });

  const draftDaySchema = z
    .strictObject({
      dayNo: z.int().min(1).max(MAX_TRIP_DAYS),
      items: z.array(draftItemSchema).min(1).max(MAX_ITEMS_PER_DAY),
    })
    .superRefine((day, ctx) => {
      day.items.forEach((item, index) => {
        const isFirst = index === 0;
        if (isFirst && item.travelFromPrevious !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['items', index, 'travelFromPrevious'],
            message: "The day's first item has no previous item to travel from.",
          });
        }
        if (!isFirst && item.travelFromPrevious === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['items', index, 'travelFromPrevious'],
            message: 'Say how the group gets here from the previous item: "walking" or "driving".',
          });
        }
      });
    });

  return z
    .strictObject({ days: z.array(draftDaySchema).min(1).max(MAX_TRIP_DAYS) })
    .refine(
      (plan) => new Set(plan.days.map((day) => day.dayNo)).size === plan.days.length,
      'Each day may appear only once.',
    );
}

export const draftPlanSchema = draftPlanSchemaWith(z.uuid());

export type DraftPlan = z.output<typeof draftPlanSchema>;
