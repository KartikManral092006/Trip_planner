import { type DraftPlan, draftPlanSchemaWith } from '../../planning/draftPlan.ts';
import { VALIDATION_SETTINGS } from '../../planning/settings.ts';
import type { PlanView } from '../../services/planService.ts';
import { placeRefSchema, UNKNOWN_PLACE_MESSAGE } from '../placeRefs.ts';
import { defineTool, failure } from './tool.ts';

/**
 * Every leg of the saved plan: travel minutes (rounded up) and the smallest gap that passes
 * the travel rule. The fourth real run spent 6 replies looking these up after its first save,
 * because the report named only the legs that failed (D57).
 */
function travelLegs(plan: PlanView) {
  return plan.days.flatMap((day) =>
    day.items.flatMap((item) => {
      const leg = item.travelFromPrevious;
      if (!leg) return [];
      const travelMin = Math.ceil(leg.durationS / 60);
      return [
        {
          dayNo: day.dayNo,
          toItem: item.position,
          mode: leg.profile,
          travelMin,
          minGapMin: travelMin + VALIDATION_SETTINGS.travelBufferMin,
          estimated: leg.estimated,
        },
      ];
    }),
  );
}

export const saveDraftPlanTool = defineTool({
  name: 'save_draft_plan',
  description:
    'Saves a new draft version of the whole plan and returns the validation report. List each ' +
    "day's items in time order. An item has placeId (from search_places or the current plan), " +
    'start and end ("HH:MM", local time), outdoor, travelFromPrevious ("walking" or "driving"; ' +
    'required for every item except the first of a day) and optional short notes for the ' +
    'group. There is no cost field: members enter costs. The report lists every leg in ' +
    '"travel": its travel minutes and minGapMin, the smallest gap between the two items that ' +
    'passes.',
  args: draftPlanSchemaWith(placeRefSchema),
  async run(context, args) {
    const refs = [...new Set(args.days.flatMap((day) => day.items.map((item) => item.placeId)))];
    const missing = refs.filter((ref) => context.placeRefs.placeIdFor(ref) === undefined);
    if (missing.length > 0) {
      return failure('unknown_place', UNKNOWN_PLACE_MESSAGE, { placeIds: missing });
    }
    // The same plan with each reference turned back into its place's UUID (D61).
    const draft: DraftPlan = {
      days: args.days.map((day) => ({
        ...day,
        items: day.items.map((item) => ({
          ...item,
          placeId: context.placeRefs.placeIdFor(item.placeId) ?? '',
        })),
      })),
    };
    const plan = await context.planService.createDraftPlan(context.tripId, draft, {
      createdByRunId: context.runId,
    });
    const { errors, warnings, totals } = plan.validation;
    return {
      ok: true,
      result: {
        planId: plan.id,
        versionNo: plan.versionNo,
        verdict:
          errors.length === 0
            ? 'No errors.'
            : `${errors.length} error${errors.length === 1 ? '' : 's'}: change the plan and save it again.`,
        errors: errors.map(({ rule, message }) => ({ rule, message })),
        warnings: warnings.map(({ rule, message }) => ({ rule, message })),
        travel: travelLegs(plan),
        totals: { ...totals },
      },
    };
  },
});
