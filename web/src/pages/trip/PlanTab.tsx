import { useId } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client.ts';
import type { Plan, PlanIssue, PlanSummary } from '../../api/plans.ts';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { PageError, PageLoading } from '../../components/PageStatus.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { formatMoney } from '../../lib/money.ts';
import { primaryButton, textLink } from '../../lib/ui.ts';
import { useAcceptPlan, useForecast, usePlan, usePlans } from '../../trips/planQueries.ts';
import { chooseVersion, PLAN_STATUS_LABELS } from '../../trips/planView.ts';
import { useTripContext } from '../../trips/tripContext.ts';
import { PlanDays } from './PlanDays.tsx';
import { ReplanNotice } from './ReplanNotice.tsx';

// Local time: when the person reading it would have seen the check run.
const CHECKED_AT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The trip's plan: one version at a time (chosen in the address, ?version=N), its checks,
 * its cost per person against the lowest budget, and the days. The owner accepts a version
 * with no errors (PLAN.md section 13).
 */
export function PlanTab() {
  const trip = useTripContext();
  const plans = usePlans(trip.id);
  const [params, setParams] = useSearchParams();
  const chosen = plans.data ? chooseVersion(plans.data, params.get('version')) : null;
  const plan = usePlan(trip.id, chosen?.id ?? null);
  const forecast = useForecast(trip.id);

  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <title>{`Plan | ${trip.title} | Tripwise`}</title>
      <ReplanNotice trip={trip} />
      {plans.isPending ? (
        <PageLoading label="Loading the plan…" />
      ) : plans.isError ? (
        <PageError
          level={2}
          title="Couldn't load the plan"
          message={plans.error.message}
          onRetry={() => void plans.refetch()}
        />
      ) : chosen === null ? (
        <NoPlanYet trip={trip} />
      ) : (
        <>
          <VersionChoice
            plans={plans.data}
            chosen={chosen}
            onChoose={(versionNo) => setParams({ version: String(versionNo) })}
          />
          {plan.isPending ? (
            <PageLoading label={`Loading version ${chosen.versionNo}…`} />
          ) : plan.isError ? (
            <PageError
              level={2}
              title={`Couldn't load version ${chosen.versionNo}`}
              message={plan.error.message}
              onRetry={() => void plan.refetch()}
            />
          ) : (
            <>
              {/* Keyed by version: a refusal or "Accepted." belongs to the version it was for. */}
              <VersionStatus key={plan.data.id} trip={trip} plan={plan.data} plans={plans.data} />
              <Checks plan={plan.data} />
              <CostPerPerson plan={plan.data} />
              <PlanDays trip={trip} plan={plan.data} forecast={forecast.data} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function NoPlanYet({ trip }: { trip: Trip }) {
  return (
    <div className="flex max-w-prose flex-col gap-2">
      <h2 className="text-xl font-bold">No plan yet</h2>
      {trip.myRole === 'viewer' ? (
        <p>The trip owner or an editor can ask the assistant to draft one.</p>
      ) : (
        <p>
          <Link to={`/trips/${trip.id}/assistant`} className={textLink}>
            Ask the assistant for a draft plan
          </Link>
        </p>
      )}
    </div>
  );
}

function versionLabel(plan: PlanSummary): string {
  const errors = plan.errorCount === 0 ? 'no errors' : plural(plan.errorCount, 'error', 'errors');
  return `Version ${plan.versionNo}: ${PLAN_STATUS_LABELS[plan.status].toLowerCase()}, ${errors}`;
}

/** Newest first. Choosing a version changes the address, so Back returns to the last one. */
function VersionChoice({
  plans,
  chosen,
  onChoose,
}: {
  plans: PlanSummary[];
  chosen: PlanSummary;
  onChoose: (versionNo: number) => void;
}) {
  const id = useId();
  if (plans.length < 2) return null;
  return (
    <div className="flex max-w-md flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">
        Version
      </label>
      <select
        id={id}
        value={chosen.versionNo}
        onChange={(event) => onChoose(Number(event.target.value))}
        className="h-12 rounded-md border border-muted bg-white px-3 text-base text-ink"
      >
        {plans.map((plan) => (
          <option key={plan.id} value={plan.versionNo}>
            {versionLabel(plan)}
          </option>
        ))}
      </select>
    </div>
  );
}

const STATUS_NOTES: Record<Plan['status'], string> = {
  draft: 'A draft for the group to look over.',
  proposed: 'Proposed to the group.',
  accepted: "The group's accepted plan.",
  superseded: 'A later version was accepted. This one is kept for reference and cannot change.',
};

function VersionStatus({ trip, plan, plans }: { trip: Trip; plan: Plan; plans: PlanSummary[] }) {
  const accept = useAcceptPlan(trip.id);
  const acceptable = plan.status === 'draft' || plan.status === 'proposed';
  const errors = plan.validation.errors.length;
  const replaces = plans.some((other) => other.status === 'accepted' && other.id !== plan.id);

  return (
    <section aria-labelledby="version-heading" className="flex flex-col gap-3">
      <h2 id="version-heading" className="text-2xl font-bold">
        Version {plan.versionNo}: {PLAN_STATUS_LABELS[plan.status]}
      </h2>
      <p>{STATUS_NOTES[plan.status]}</p>
      {trip.myRole === 'owner' && acceptable ? (
        errors > 0 ? (
          <p className="font-semibold">
            Fix the {plural(errors, 'error', 'errors')} below before accepting this version: ask the
            assistant for a new version, or change item costs.
          </p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <button
              type="button"
              className={primaryButton}
              disabled={accept.isPending}
              onClick={() => accept.mutate(plan.id)}
            >
              {accept.isPending ? 'Accepting…' : `Accept version ${plan.versionNo}`}
            </button>
            <p className="text-sm text-muted">
              Accepting checks the plan again with today's budgets and forecast.
              {replaces ? ' It replaces the plan accepted now.' : ''}
            </p>
            <SlowNotice pending={accept.isPending} />
          </div>
        )
      ) : null}
      {accept.isError ? (
        <FormAlert>
          {accept.error instanceof ApiError && accept.error.code === 'PLAN_HAS_ERRORS'
            ? 'Not accepted: checking again found errors. They are listed below.'
            : accept.error.message}
        </FormAlert>
      ) : null}
      {/* Always there, so screen readers hear it fill; it takes no gap while empty. */}
      <p role="status" className="font-semibold empty:-mt-3">
        {accept.isSuccess && plan.status === 'accepted'
          ? `Accepted. Version ${plan.versionNo} is now the group's plan.`
          : null}
      </p>
    </section>
  );
}

function IssueList({ title, issues }: { title: string; issues: PlanIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-bold">{title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {issues.map((issue, index) => (
          <li key={`${issue.rule}-${index}`} className="break-words">
            {issue.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The validator's findings, in its own words (written for people as well as the model). */
function Checks({ plan }: { plan: Plan }) {
  const { errors, warnings, validatedAt } = plan.validation;
  const summary =
    errors.length === 0 && warnings.length === 0
      ? 'No errors or warnings.'
      : `${errors.length === 0 ? 'No errors' : plural(errors.length, 'error', 'errors')}, ${warnings.length === 0 ? 'no warnings' : plural(warnings.length, 'warning', 'warnings')}.`;
  return (
    <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
      <h2 id="checks-heading" className="text-xl font-bold">
        Checks
      </h2>
      <p className={errors.length > 0 ? 'font-semibold text-danger' : ''}>{summary}</p>
      <IssueList title="Errors" issues={errors} />
      <IssueList title="Warnings" issues={warnings} />
      <p className="text-sm text-muted">
        Checked {CHECKED_AT.format(new Date(validatedAt))}, with the budgets, costs and forecast
        known then.
      </p>
    </section>
  );
}

/** The total per person against the lowest budget in the group (validator rule 6). */
function CostPerPerson({ plan }: { plan: Plan }) {
  const totals = plan.validation.totals;
  const money = (amount: string) => formatMoney(amount, totals.currency);
  const verdict =
    totals.withinBudget === null
      ? 'Not checked: no one has entered a budget yet.'
      : totals.withinBudget
        ? 'Within the lowest budget in the group.'
        : 'Over the lowest budget in the group.';
  return (
    <section aria-labelledby="cost-heading" className="flex flex-col gap-3">
      <h2 id="cost-heading" className="text-xl font-bold">
        Cost per person
      </h2>
      <dl className="grid max-w-md grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1">
        <dt>Daily spending for {plural(totals.tripDays, 'day', 'days')}</dt>
        <dd className="text-right tabular-nums">{money(totals.categoriesPerPerson)}</dd>
        <dt>Costs entered for items</dt>
        <dd className="text-right tabular-nums">{money(totals.knownItemCostsPerPerson)}</dd>
        <dt className="font-bold">Total{totals.isLowerBound ? ' (at least)' : ''}</dt>
        <dd className="text-right font-bold tabular-nums">{money(totals.totalPerPerson)}</dd>
        <dt>Lowest budget in the group</dt>
        <dd className="text-right tabular-nums">
          {totals.lowestMemberBudget === null ? 'None yet' : money(totals.lowestMemberBudget)}
        </dd>
      </dl>
      <p className={'font-semibold ' + (totals.withinBudget === false ? 'text-danger' : '')}>
        {verdict}
        {totals.isLowerBound ? ' Some items have no cost yet, so the total may be higher.' : ''}
      </p>
      <p className="text-sm text-muted">
        Every cost is an estimate entered by the group, not a live price. Daily spending is set on
        the Group tab.
      </p>
    </section>
  );
}
