import type { AgentTrigger } from '../generated/prisma/enums.ts';
import type { ReplanStatus } from '../services/planService.ts';

/*
 * The "Re-plan" button (D76, D78). The member presses it; the server writes the request
 * from the reasons, so the run starts from what changed rather than from what someone
 * typed. The text holds numbers only, no member or map text.
 */

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Errors come first: they block accepting, while a weather alert is a warning. */
export const replanTrigger = (status: ReplanStatus): AgentTrigger =>
  status.planErrors > 0 ? 'constraint_change' : 'forecast_alert';

/** Only called when a re-plan is needed, so a plan is accepted. */
export function replanRequest(status: ReplanStatus): string {
  const plan = `the accepted plan (version ${String(status.acceptedVersionNo)})`;
  const errors = `${plan} now has ${count(status.planErrors, 'error')} after a change to the trip`;
  const rain = 'the forecast now gives a high chance of rain during';
  const reasons =
    status.planErrors > 0 && status.weatherAlerts > 0
      ? `${errors}, and ${rain} ${status.weatherAlerts} of its outdoor items`
      : status.planErrors > 0
        ? errors
        : `${rain} ${count(status.weatherAlerts, 'outdoor item')} of ${plan}`;
  return `Please re-plan: ${reasons}. Fix this in a new draft, and keep the rest of the plan where you can.`;
}
