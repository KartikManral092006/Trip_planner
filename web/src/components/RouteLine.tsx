/*
 * How a trip comes together, drawn as a route with stops: the one bold element of the
 * sign-in pages. It is an ordered list because the steps really happen in this order.
 * The line and dots are decoration (aria-hidden); the list carries the meaning.
 */

const STOPS = [
  'Start a trip and invite your group with a link.',
  'Everyone adds their own budget, pace and interests.',
  'The planner drafts a day-by-day plan from real places on the map.',
  'Each draft is checked for travel time, long days and budget. The trip owner accepts the final plan.',
];

export function RouteLine() {
  return (
    <section
      aria-labelledby="route-heading"
      className="rounded-xl bg-ink px-6 py-8 text-white sm:px-8"
    >
      <h2 id="route-heading" className="text-xl font-bold">
        How a trip comes together
      </h2>
      <ol className="mt-6 flex flex-col gap-6">
        {STOPS.map((stop, index) => {
          const last = index === STOPS.length - 1;
          return (
            <li key={stop} className="relative flex gap-4">
              {last ? null : (
                // The leg to the next stop: from this dot's centre (top-3.5) past the gap
                // (gap-6) to the next dot's centre, where that dot covers its end.
                <span
                  aria-hidden="true"
                  className="absolute top-3.5 -bottom-9.5 left-2.75 w-0.5 bg-white/30"
                />
              )}
              <span
                aria-hidden="true"
                className={
                  'relative mt-0.5 size-6 shrink-0 rounded-full border-[3px] border-marigold ' +
                  (last ? 'bg-marigold' : 'bg-ink')
                }
              />
              <span className="leading-relaxed text-white">{stop}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
