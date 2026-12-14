import { Link, useLocation } from 'react-router';
import type { Trip } from '../api/trips.ts';
import { ArrivalNotice } from '../components/ArrivalNotice.tsx';
import { PageError, PageLoading } from '../components/PageStatus.tsx';
import { formatDayCount, formatTripDates, todayLocal, tripLengthDays } from '../lib/tripDates.ts';
import { primaryButton } from '../lib/ui.ts';
import { useTrips, type DeletedTripNotice } from '../trips/queries.ts';

function isDeletedTripNotice(state: unknown): state is DeletedTripNotice {
  return (
    typeof state === 'object' &&
    state !== null &&
    typeof (state as Partial<DeletedTripNotice>).deletedTrip === 'string'
  );
}

/** The signed-in home page: the trips the person belongs to, and a way to start one. */
export function TripsPage() {
  const state: unknown = useLocation().state;
  return (
    <div className="flex flex-col gap-8">
      <title>My trips | Tripwise</title>
      {isDeletedTripNotice(state) ? (
        <ArrivalNotice>Deleted “{state.deletedTrip}”.</ArrivalNotice>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">My trips</h1>
        <Link to="/trips/new" className={primaryButton}>
          Plan a new trip
        </Link>
      </div>
      <TripLists />
    </div>
  );
}

function TripLists() {
  const trips = useTrips();
  if (trips.isPending) return <PageLoading label="Loading your trips…" />;
  if (trips.isError) {
    return (
      <PageError
        level={2}
        title="Couldn't load your trips"
        message={trips.error.message}
        onRetry={() => void trips.refetch()}
      />
    );
  }
  if (trips.data.length === 0) {
    return (
      <p className="max-w-prose text-lg">
        You have no trips yet. Plan one, then invite your group with a link.
      </p>
    );
  }

  // The API lists trips by first day. A trip stays "coming up" until its last day is over.
  const today = todayLocal();
  const comingUp = trips.data.filter((trip) => trip.endDate >= today);
  const past = trips.data.filter((trip) => trip.endDate < today).reverse();

  return (
    <div className="flex flex-col gap-10">
      {comingUp.length > 0 ? (
        <section aria-labelledby="coming-up" className="flex flex-col gap-5">
          <h2 id="coming-up" className="text-xl font-bold">
            Coming up
          </h2>
          <ol className="flex flex-col gap-6">
            {comingUp.map((trip, index) => (
              <TripRow
                key={trip.id}
                trip={trip}
                stop={{ next: index === 0, last: index === comingUp.length - 1 }}
              />
            ))}
          </ol>
        </section>
      ) : null}
      {past.length > 0 ? (
        <section aria-labelledby="past" className="flex flex-col gap-5">
          <h2 id="past" className="text-xl font-bold">
            Past
          </h2>
          <ul className="flex flex-col gap-6">
            {past.map((trip) => (
              <TripRow key={trip.id} trip={trip} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/**
 * One trip. Upcoming trips sit on a route line, as on the sign-in page: the next trip is
 * the filled stop. The line and dots are decoration; the list order carries the meaning.
 * The title link covers the whole row, so the row is one large target.
 */
function TripRow({ trip, stop }: { trip: Trip; stop?: { next: boolean; last: boolean } }) {
  const days = tripLengthDays(trip.startDate, trip.endDate);
  return (
    <li className={'relative flex flex-col gap-1' + (stop ? ' pl-10' : '')}>
      {stop ? (
        <>
          {stop.last ? null : (
            // The leg to the next trip: from this dot's centre (top-4) past the gap (gap-6)
            // to the next dot's centre, where that dot covers its end.
            <span
              aria-hidden="true"
              className="absolute top-4 -bottom-10 left-2.75 w-0.5 bg-mist"
            />
          )}
          <span
            aria-hidden="true"
            className={
              'absolute top-1 left-0 size-6 rounded-full border-[3px] border-marigold ' +
              (stop.next ? 'bg-marigold' : 'bg-paper')
            }
          />
        </>
      ) : null}
      <h3 className="text-xl font-bold">
        <Link
          to={`/trips/${trip.id}`}
          className="text-cobalt underline-offset-4 after:absolute after:inset-0 hover:underline"
        >
          {trip.title}
        </Link>
      </h3>
      <p>{trip.destination.name}</p>
      <p className="text-muted">
        {formatTripDates(trip.startDate, trip.endDate)}, {formatDayCount(days)}
      </p>
      {trip.myRole === 'owner' ? null : <p className="text-muted">Joined as {trip.myRole}</p>}
    </li>
  );
}
