import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../api/client.ts';
import { destinationChoices, type DestinationChoice, type NewTrip } from '../api/trips.ts';
import type { FieldErrors } from '../auth/validation.ts';
import { FormAlert } from '../components/FormAlert.tsx';
import { SlowNotice } from '../components/SlowNotice.tsx';
import { TextField } from '../components/TextField.tsx';
import { MAX_TRIP_DAYS } from '../lib/tripDates.ts';
import { primaryButton, textLink } from '../lib/ui.ts';
import { useFocusFirstError } from '../lib/useFocusFirstError.ts';
import { placeTypeLabel } from '../trips/labels.ts';
import { useCreateTrip } from '../trips/queries.ts';
import { validateNewTrip, type NewTripField } from '../trips/validation.ts';

type Field = NewTripField | 'choice';
const API_FIELDS: readonly NewTripField[] = ['title', 'destination', 'startDate', 'endDate'];

/** The places a destination matched, and the text that matched them. */
interface Choices {
  query: string;
  options: DestinationChoice[];
}

/**
 * Start a trip. The destination is looked up only when the form is sent, never while
 * typing (Nominatim's usage policy). If it matches several places, the API answers with
 * the list and the person picks one before sending again.
 */
export function NewTripPage() {
  const navigate = useNavigate();
  const create = useCreateTrip();
  const [title, setTitle] = useState('');
  const [destination, setDestination] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [choices, setChoices] = useState<Choices | null>(null);
  const [chosenRef, setChosenRef] = useState('');
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const { formRef, requestFocus } = useFocusFirstError();

  function showServerError(error: Error) {
    const options = destinationChoices(error);
    if (options) {
      setChoices({ query: destination.trim(), options });
      setChosenRef('');
      return;
    }
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'DESTINATION_NOT_FOUND') {
      setErrors({
        destination: `No place matches “${destination.trim()}”. Check the spelling, or try the nearest town or city.`,
      });
      requestFocus();
      return;
    }
    if (code === 'DESTINATION_REF_INVALID') {
      // The places found for this text changed between the two requests.
      setChoices(null);
      setChosenRef('');
      setFormError('The places found for this destination have changed. Create the trip again.');
      return;
    }
    const fromServer = error instanceof ApiError ? error.fieldErrors() : {};
    const fields: FieldErrors<Field> = {};
    for (const field of API_FIELDS) if (fromServer[field]) fields[field] = fromServer[field];
    if (Object.keys(fields).length > 0) {
      setErrors(fields);
      requestFocus();
    } else {
      setFormError(error.message);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    const found: FieldErrors<Field> = validateNewTrip({ title, destination, startDate, endDate });
    if (choices && !chosenRef) found.choice = 'Choose one of these places.';
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      requestFocus();
      return;
    }
    const input: NewTrip = {
      title: title.trim(),
      destination: destination.trim(),
      startDate,
      endDate,
      ...(choices ? { destinationRef: chosenRef } : {}),
    };
    create.mutate(input, {
      // Replace the form in the history, so Back from the new trip goes to My trips.
      onSuccess: (trip) => void navigate(`/trips/${trip.id}`, { replace: true }),
      onError: showServerError,
    });
  }

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <title>Plan a new trip | Tripwise</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Plan a new trip</h1>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <TextField
          label="Trip name"
          hint="Your group sees this name, such as Goa after exams."
          name="title"
          autoComplete="off"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={errors.title}
        />
        <TextField
          label="Destination"
          hint="A city, town or region. Tripwise looks it up when you create the trip."
          name="destination"
          autoComplete="off"
          value={destination}
          onChange={(event) => {
            setDestination(event.target.value);
            // A new destination needs a new lookup: the old list no longer applies.
            setChoices(null);
            setChosenRef('');
          }}
          error={errors.destination}
        />
        {choices ? (
          <DestinationChoices
            choices={choices}
            chosenRef={chosenRef}
            onChoose={setChosenRef}
            error={errors.choice}
          />
        ) : null}
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="First day"
            name="startDate"
            type="date"
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
            error={errors.startDate}
          />
          <TextField
            label="Last day"
            hint={`Up to ${MAX_TRIP_DAYS} days in all.`}
            name="endDate"
            type="date"
            min={startDate || undefined}
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
            error={errors.endDate}
          />
        </div>
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-6">
            <button type="submit" className={primaryButton} disabled={create.isPending}>
              {create.isPending ? 'Creating trip…' : 'Create trip'}
            </button>
            <Link to="/" className={textLink}>
              Cancel
            </Link>
          </div>
          <SlowNotice pending={create.isPending} />
        </div>
      </form>
    </div>
  );
}

function DestinationChoices({
  choices,
  chosenRef,
  onChoose,
  error,
}: {
  choices: Choices;
  chosenRef: string;
  onChoose: (ref: string) => void;
  error: string | undefined;
}) {
  const errorId = useId();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  // When the list appears, move to it, so a screen reader reads the question.
  useEffect(() => {
    fieldsetRef.current?.focus();
  }, [choices]);

  return (
    <fieldset
      ref={fieldsetRef}
      tabIndex={-1}
      aria-describedby={error ? errorId : undefined}
      className={
        'flex flex-col gap-1 rounded-md bg-white p-4 ' +
        (error ? 'border-2 border-danger' : 'border border-muted')
      }
    >
      <legend className="px-1 font-semibold">
        Several places match &ldquo;{choices.query}&rdquo;. Which one do you mean?
      </legend>
      {choices.options.map((option, index) => {
        const placeType = placeTypeLabel(option.placeType);
        return (
          <label
            key={option.ref}
            className="flex cursor-pointer items-start gap-3 rounded-md p-2 has-checked:bg-mist"
          >
            <input
              type="radio"
              name="destinationRef"
              value={option.ref}
              checked={chosenRef === option.ref}
              onChange={() => onChoose(option.ref)}
              aria-invalid={error && index === 0 ? true : undefined}
              className="mt-1 size-5 shrink-0 accent-cobalt"
            />
            <span className="flex flex-col">
              <span className="font-semibold">
                {option.name}
                {placeType ? ` (${placeType})` : null}
              </span>
              <span className="text-sm text-muted">{option.displayName}</span>
            </span>
          </label>
        );
      })}
      {error ? (
        <p id={errorId} className="px-2 text-sm font-semibold text-danger">
          Error: {error}
        </p>
      ) : null}
    </fieldset>
  );
}
