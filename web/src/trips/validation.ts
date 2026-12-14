import type { FieldErrors } from '../auth/validation.ts';
import { plainTextProblem } from '../lib/plainText.ts';
import { isDateOnly, MAX_TRIP_DAYS, tripLengthDays } from '../lib/tripDates.ts';

/*
 * The new-trip form's checks, with the API's limits (createTripSchema in
 * server/src/routes/trips.ts, findTripDatesProblem in server/src/domain/dates.ts). The API
 * checks again and has the last word.
 */

export const TRIP_TITLE_MAX_LENGTH = 100;
export const DESTINATION_MAX_LENGTH = 200;

export type NewTripField = 'title' | 'destination' | 'startDate' | 'endDate';

export function validateNewTrip(input: {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
}): FieldErrors<NewTripField> {
  const errors: FieldErrors<NewTripField> = {};
  const title = plainTextProblem(input.title, TRIP_TITLE_MAX_LENGTH, 'Give the trip a name.');
  if (title) errors.title = title;
  const destination = plainTextProblem(
    input.destination,
    DESTINATION_MAX_LENGTH,
    'Enter where the trip goes.',
  );
  if (destination) errors.destination = destination;

  // A date input gives "" for a date that is missing or not finished (such as 31/02).
  const startValid = isDateOnly(input.startDate);
  const endValid = isDateOnly(input.endDate);
  if (!startValid) errors.startDate = 'Enter the first day of the trip.';
  if (!endValid) errors.endDate = 'Enter the last day of the trip.';
  if (startValid && endValid) {
    const days = tripLengthDays(input.startDate, input.endDate);
    if (days < 1) errors.endDate = 'The last day must be on or after the first day.';
    else if (days > MAX_TRIP_DAYS) {
      errors.endDate = `A trip can be at most ${MAX_TRIP_DAYS} days long (this one is ${days}).`;
    }
  }
  return errors;
}
