import { useTripContext } from '../../trips/tripContext.ts';

/** The Plan tab until its step of Phase 5 is built. */
export function NotBuiltTab({ name }: { name: 'Plan' }) {
  const trip = useTripContext();
  return (
    <div>
      <title>{`${name} | ${trip.title} | Tripwise`}</title>
      <h2 className="sr-only">{name}</h2>
      <p className="text-muted">This tab is not built yet.</p>
    </div>
  );
}
