import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client.ts';
import { NOTES_MAX_LENGTH, type DayForecast, type Plan, type PlanItem } from '../../api/plans.ts';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { TextField } from '../../components/TextField.tsx';
import { formatMoney, moneyInputValue, parseMoneyInput } from '../../lib/money.ts';
import { plainTextProblem } from '../../lib/plainText.ts';
import { secondaryButton, textLink } from '../../lib/ui.ts';
import { useFocusFirstError } from '../../lib/useFocusFirstError.ts';
import { useUpdatePlanItem } from '../../trips/planQueries.ts';
import {
  dayHeading,
  dayIssues,
  describeLeg,
  describeWeather,
  itemMarkers,
  planDays,
  type IssueKind,
} from '../../trips/planView.ts';

const linkButton = `inline-flex h-10 items-center self-start ${textLink}`;

/**
 * The plan day by day: each day's weather and findings, then its items drawn as stops on
 * a route, with the travel between them on the line. The line and dots are decoration;
 * the lists carry the meaning.
 */
export function PlanDays({
  trip,
  plan,
  forecast,
}: {
  trip: Trip;
  plan: Plan;
  forecast: DayForecast[] | undefined;
}) {
  const days = planDays(trip, plan);
  const markers = itemMarkers(plan);
  const issuesByDay = dayIssues(plan);
  const weatherByDate = new Map(forecast?.map((day) => [day.date, day]));
  const showsWeather = forecast?.some((day) => day.status === 'available') ?? false;
  const canEdit = trip.myRole !== 'viewer' && plan.status !== 'superseded';

  return (
    <section aria-labelledby="days-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 id="days-heading" className="text-xl font-bold">
          Day by day
        </h2>
        {showsWeather ? (
          // Open-Meteo asks for its credit next to the weather it supplies (P3).
          <p className="text-sm text-muted">
            <a href="https://open-meteo.com/" className={textLink}>
              Weather data by Open-Meteo.com
            </a>
          </p>
        ) : null}
      </div>
      <ol className="flex flex-col gap-10">
        {days.map((day) => {
          const weather = describeWeather(weatherByDate.get(day.date));
          const issues = issuesByDay.get(day.dayNo) ?? [];
          return (
            <li key={day.dayNo} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <h3 className="text-lg font-bold">{dayHeading(day.dayNo, day.date)}</h3>
                {weather === null ? null : <p className="text-muted">{weather}</p>}
                {issues.map((issue) => (
                  <Finding key={issue.message} kind={issue.kind} text={issue.message} />
                ))}
              </div>
              {day.items.length === 0 ? (
                <p className="text-muted">Nothing planned.</p>
              ) : (
                <ol>
                  {day.items.map((item, index) => (
                    <Stop
                      key={item.id}
                      item={item}
                      trip={trip}
                      first={index === 0}
                      last={index === day.items.length - 1}
                      markers={markers.get(item.id) ?? []}
                      canEdit={canEdit}
                    />
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Finding({ kind, text }: { kind: IssueKind; text: string }) {
  return (
    <p className={'text-sm ' + (kind === 'error' ? 'font-semibold text-danger' : '')}>
      {kind === 'error' ? 'Error: ' : 'Warning: '}
      {text}
    </p>
  );
}

/**
 * One item. A two-column grid: the rail on the left (a leg of line beside the travel, then
 * the stop's dot and the line on to the next stop), the words on the right.
 */
function Stop({
  item,
  trip,
  first,
  last,
  markers,
  canEdit,
}: {
  item: PlanItem;
  trip: Trip;
  first: boolean;
  last: boolean;
  markers: { kind: IssueKind; label: string }[];
  canEdit: boolean;
}) {
  const leg = item.travelFromPrevious;
  return (
    <li className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-5">
      {first ? null : (
        <>
          <span aria-hidden="true" className="mx-auto w-0.5 bg-mist" />
          <p className="pb-3 text-sm text-muted">
            {leg === null ? 'No travel time between these.' : describeLeg(leg)}
          </p>
        </>
      )}
      <div aria-hidden="true" className="flex flex-col items-center">
        <span className={'h-1 w-0.5 ' + (first ? '' : 'bg-mist')} />
        <span className="size-4 shrink-0 rounded-full border-[3px] border-marigold bg-paper" />
        {last ? null : <span className="w-0.5 flex-1 bg-mist" />}
      </div>
      <div className={'flex min-w-0 flex-col gap-1 ' + (last ? '' : 'pb-3')}>
        <p className="font-semibold tabular-nums">
          {item.start}–{item.end}
        </p>
        <p className="text-lg font-semibold break-words">
          {item.place.name}
          {item.place.localName ? (
            <span className="font-normal text-muted"> ({item.place.localName})</span>
          ) : null}
        </p>
        {item.place.address ? (
          <p className="text-sm break-words text-muted">{item.place.address}</p>
        ) : null}
        {item.outdoor ? <p className="text-sm">Outdoors</p> : null}
        {markers.map((marker) => (
          <p
            key={marker.label}
            className={
              'text-sm ' + (marker.kind === 'error' ? 'font-semibold text-danger' : 'font-semibold')
            }
          >
            {marker.kind === 'error' ? 'Error: ' : 'Warning: '}
            {marker.label}
          </p>
        ))}
        <p>
          {item.costPerPerson === null ? (
            <span className="text-muted">No cost yet</span>
          ) : (
            <>
              Cost per person:{' '}
              <span className="font-semibold">
                {formatMoney(item.costPerPerson, trip.currency)}
              </span>{' '}
              <span className="text-muted">(estimate)</span>
            </>
          )}
        </p>
        {item.notes ? <p className="break-words whitespace-pre-line">Notes: {item.notes}</p> : null}
        {canEdit ? <ItemEditor item={item} trip={trip} /> : null}
      </div>
    </li>
  );
}

/** Owners and editors set an item's estimated cost per person and its notes (D20). */
function ItemEditor({ item, trip }: { item: PlanItem; trip: Trip }) {
  const update = useUpdatePlanItem(trip.id);
  const [open, setOpen] = useState(false);
  const [cost, setCost] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<{ cost?: string; notes?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { formRef, requestFocus } = useFocusFirstError();
  const formId = useId();

  // After the form closes, focus goes back to the button that opened it.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [closings, setClosings] = useState(0);
  useEffect(() => {
    if (closings > 0) toggleRef.current?.focus();
  }, [closings]);

  function openForm() {
    // Starts from the item as it is now: someone may have changed it meanwhile.
    setCost(moneyInputValue(item.costPerPerson));
    setNotes(item.notes ?? '');
    setErrors({});
    setFormError(null);
    setSaved(false);
    setOpen(true);
  }

  function close(didSave: boolean) {
    setSaved(didSave);
    setOpen(false);
    setClosings((count) => count + 1);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (update.isPending) return;
    setFormError(null);
    const parsed = parseMoneyInput(cost);
    const notesText = notes.trim();
    const notesProblem =
      notesText === '' ? undefined : plainTextProblem(notesText, NOTES_MAX_LENGTH, '');
    const found = {
      ...(parsed.ok ? {} : { cost: parsed.error }),
      ...(notesProblem ? { notes: notesProblem } : {}),
    };
    setErrors(found);
    if (!parsed.ok || notesProblem) {
      requestFocus();
      return;
    }
    update.mutate(
      {
        itemId: item.id,
        change: { costPerPerson: parsed.value, notes: notesText === '' ? null : notesText },
      },
      {
        onSuccess: () => close(true),
        onError: (error) => {
          const fields = error instanceof ApiError ? error.fieldErrors() : {};
          if (fields.costPerPerson || fields.notes) {
            setErrors({
              ...(fields.costPerPerson ? { cost: fields.costPerPerson } : {}),
              ...(fields.notes ? { notes: fields.notes } : {}),
            });
            requestFocus();
          } else {
            setFormError(error.message);
          }
        },
      },
    );
  }

  const has = item.costPerPerson !== null || item.notes !== null;
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-x-4">
        <button ref={toggleRef} type="button" className={linkButton} onClick={openForm}>
          {has ? 'Change the cost or notes' : 'Add a cost or notes'}
        </button>
        <p role="status" className="text-sm font-semibold">
          {saved ? 'Saved.' : null}
        </p>
      </div>
    );
  }
  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={onSubmit}
      aria-labelledby={`${formId}-title`}
      className="mt-2 flex flex-col gap-4 rounded-md border border-mist bg-white p-4"
    >
      <p id={`${formId}-title`} className="font-semibold">
        Cost and notes for {item.place.name}
      </p>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <TextField
        label={`Cost per person (${trip.currency})`}
        hint="An estimate for one person. Leave it empty if nobody knows yet."
        name="costPerPerson"
        inputMode="decimal"
        autoComplete="off"
        value={cost}
        onChange={(event) => setCost(event.target.value)}
        error={errors.cost}
      />
      <TextField
        label="Notes"
        name="notes"
        autoComplete="off"
        maxLength={NOTES_MAX_LENGTH}
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        error={errors.notes}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={secondaryButton} disabled={update.isPending}>
          {update.isPending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className={linkButton} onClick={() => close(false)}>
          Cancel
        </button>
      </div>
      <SlowNotice pending={update.isPending} />
    </form>
  );
}
