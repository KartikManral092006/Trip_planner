import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client.ts';
import { BUDGET_CATEGORIES, type BudgetCategory, type CategoryBudgets } from '../../api/group.ts';
import type { Trip } from '../../api/trips.ts';
import type { FieldErrors } from '../../auth/validation.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { PageError, PageLoading } from '../../components/PageStatus.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { TextField } from '../../components/TextField.tsx';
import { formatMoney, moneyInputValue } from '../../lib/money.ts';
import { primaryButton } from '../../lib/ui.ts';
import { useFocusFirstError } from '../../lib/useFocusFirstError.ts';
import { useCategoryBudgets, useReplaceCategoryBudgets } from '../../trips/groupQueries.ts';
import { CATEGORY_LABELS } from '../../trips/labels.ts';
import { readCategoryBudgets } from '../../trips/validation.ts';

/**
 * The group's estimates of daily spending per person (the API's category budgets). The
 * validator adds them up for every day and adds the planned items' costs (PLAN.md section
 * 8, rule 6). Everyone sees them; only the owner sets them (D20).
 */
export function DailySpendingSection({ trip }: { trip: Trip }) {
  const budgets = useCategoryBudgets(trip.id);
  return (
    <section aria-labelledby="spending-heading" className="flex flex-col gap-4">
      <h2 id="spending-heading" className="text-xl font-bold">
        Estimated daily spending per person
      </h2>
      <p className="max-w-prose">
        What each person is expected to spend a day, in {trip.currency}, estimated by the group. For
        every day of the trip these are added to the costs of planned activities, and the total per
        person is compared with the lowest budget in the group.
      </p>
      {budgets.isPending ? (
        <PageLoading label="Loading daily spending…" />
      ) : budgets.isError ? (
        <PageError
          level={2}
          title="Couldn't load daily spending"
          message={budgets.error.message}
          onRetry={() => void budgets.refetch()}
        />
      ) : trip.myRole === 'owner' ? (
        <DailySpendingForm trip={trip} budgets={budgets.data} />
      ) : (
        <DailySpendingList trip={trip} budgets={budgets.data} />
      )}
    </section>
  );
}

function DailySpendingList({ trip, budgets }: { trip: Trip; budgets: CategoryBudgets }) {
  return (
    <>
      <dl className="grid max-w-sm grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        {BUDGET_CATEGORIES.map((category) => {
          const amount = budgets[category];
          return (
            <div key={category} className="contents">
              <dt className="text-muted">{CATEGORY_LABELS[category]}</dt>
              <dd>{amount === null ? 'Not set' : formatMoney(amount, trip.currency)}</dd>
            </div>
          );
        })}
      </dl>
      <p className="text-sm text-muted">Only the trip owner can change these.</p>
    </>
  );
}

function DailySpendingForm({ trip, budgets }: { trip: Trip; budgets: CategoryBudgets }) {
  const save = useReplaceCategoryBudgets(trip.id);
  const [typed, setTyped] = useState<Record<BudgetCategory, string>>(() => ({
    stay: moneyInputValue(budgets.stay),
    food: moneyInputValue(budgets.food),
    local_transport: moneyInputValue(budgets.local_transport),
    other: moneyInputValue(budgets.other),
  }));
  const [errors, setErrors] = useState<FieldErrors<BudgetCategory>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { formRef, requestFocus } = useFocusFirstError();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setFormError(null);
    setSaved(false);
    const read = readCategoryBudgets(typed);
    if (!read.ok) {
      setErrors(read.errors);
      requestFocus();
      return;
    }
    setErrors({});
    save.mutate(read.budgets, {
      onSuccess: () => setSaved(true),
      onError: (error) => {
        const fromServer = error instanceof ApiError ? error.fieldErrors() : {};
        const fields: FieldErrors<BudgetCategory> = {};
        for (const category of BUDGET_CATEGORIES) {
          if (fromServer[category]) fields[category] = fromServer[category];
        }
        if (Object.keys(fields).length > 0) {
          setErrors(fields);
          requestFocus();
        } else {
          setFormError(error.message);
        }
      },
    });
  }

  return (
    <>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-6">
        <div className="grid max-w-lg gap-5 sm:grid-cols-2">
          {BUDGET_CATEGORIES.map((category) => (
            <TextField
              key={category}
              label={`${CATEGORY_LABELS[category]} (${trip.currency} a day)`}
              name={category}
              inputMode="decimal"
              autoComplete="off"
              value={typed[category]}
              onChange={(event) => {
                setSaved(false);
                setTyped((current) => ({ ...current, [category]: event.target.value }));
              }}
              error={errors[category]}
            />
          ))}
        </div>
        <p className="text-sm text-muted">Leave a field empty if it does not apply.</p>
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-4">
            <button type="submit" className={primaryButton} disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save daily spending'}
            </button>
            <p role="status" className="font-semibold">
              {saved ? 'Saved.' : null}
            </p>
          </div>
          <SlowNotice pending={save.isPending} />
        </div>
      </form>
    </>
  );
}
