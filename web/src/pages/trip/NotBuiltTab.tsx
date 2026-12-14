import { useTripContext } from '../../trips/tripContext.ts';

/** The Plan and Assistant tabs until their steps of Phase 5 are built. */
export function NotBuiltTab({ name }: { name: 'Plan' | 'Assistant' }) {
  const trip = useTripContext();
  return (
    <div>
      <title>{`${name} | ${trip.title} | Tripwise`}</title>
      <h2 className="sr-only">{name}</h2>
      <p className="text-muted">This tab is not built yet.</p>
    </div>
  );
}
