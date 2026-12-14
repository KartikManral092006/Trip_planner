import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client.ts';
import { INTERESTS, PACES, type Interest, type Member, type Pace } from '../../api/group.ts';
import type { Trip } from '../../api/trips.ts';
import { Choice, ChoiceGroup } from '../../components/Choice.tsx';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { TextField } from '../../components/TextField.tsx';
import { moneyInputValue, parseMoneyInput } from '../../lib/money.ts';
import { primaryButton } from '../../lib/ui.ts';
import { useFocusFirstError } from '../../lib/useFocusFirstError.ts';
import { useUpdateMyPreferences } from '../../trips/groupQueries.ts';
import { INTEREST_LABELS, PACE_OPTIONS } from '../../trips/labels.ts';

/** Each member sets only their own budget, pace and interests (D20). */
export function MyPreferencesForm({ trip, me }: { trip: Trip; me: Member }) {
  const save = useUpdateMyPreferences(trip.id);
  const [budget, setBudget] = useState(moneyInputValue(me.budgetPerPerson));
  const [pace, setPace] = useState<Pace>(me.pace);
  const [interests, setInterests] = useState<readonly Interest[]>(me.interests);
  const [budgetError, setBudgetError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { formRef, requestFocus } = useFocusFirstError();

  function toggleInterest(interest: Interest, on: boolean) {
    setSaved(false);
    setInterests((current) =>
      on ? [...current, interest] : current.filter((chosen) => chosen !== interest),
    );
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setFormError(null);
    setSaved(false);
    const parsed = parseMoneyInput(budget);
    if (!parsed.ok) {
      setBudgetError(parsed.error);
      requestFocus();
      return;
    }
    setBudgetError(undefined);
    save.mutate(
      {
        budgetPerPerson: parsed.value,
        pace,
        // In the list's order, so the same choice always reads the same.
        interests: INTERESTS.filter((interest) => interests.includes(interest)),
      },
      {
        onSuccess: (member) => {
          setBudget(moneyInputValue(member.budgetPerPerson));
          setSaved(true);
        },
        onError: (error) => {
          const fields = error instanceof ApiError ? error.fieldErrors() : {};
          if (fields.budgetPerPerson) {
            setBudgetError(fields.budgetPerPerson);
            requestFocus();
          } else {
            setFormError(error.message);
          }
        },
      },
    );
  }

  return (
    <section aria-labelledby="preferences-heading" className="flex flex-col gap-4">
      <h2 id="preferences-heading" className="text-xl font-bold">
        Your preferences
      </h2>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-6">
        <div className="max-w-sm">
          <TextField
            label={`Your budget for the whole trip (${trip.currency})`}
            hint="Everything you can spend. The plan has to fit the lowest budget in the group."
            name="budgetPerPerson"
            inputMode="decimal"
            autoComplete="off"
            value={budget}
            onChange={(event) => {
              setSaved(false);
              setBudget(event.target.value);
            }}
            error={budgetError}
          />
        </div>
        <ChoiceGroup legend="Pace" hint="The plan follows the most relaxed pace in the group.">
          {PACES.map((option) => (
            <Choice
              key={option}
              type="radio"
              name="pace"
              value={option}
              checked={pace === option}
              onChange={() => {
                setSaved(false);
                setPace(option);
              }}
              label={PACE_OPTIONS[option].label}
              description={PACE_OPTIONS[option].description}
            />
          ))}
        </ChoiceGroup>
        <ChoiceGroup legend="Interests" hint="Choose any that apply." columns={2}>
          {INTERESTS.map((interest) => (
            <Choice
              key={interest}
              type="checkbox"
              name="interests"
              value={interest}
              checked={interests.includes(interest)}
              onChange={(on) => toggleInterest(interest, on)}
              label={INTEREST_LABELS[interest]}
            />
          ))}
        </ChoiceGroup>
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-4">
            <button type="submit" className={primaryButton} disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save preferences'}
            </button>
            <p role="status" className="font-semibold">
              {saved ? 'Saved.' : null}
            </p>
          </div>
          <SlowNotice pending={save.isPending} />
        </div>
      </form>
    </section>
  );
}
