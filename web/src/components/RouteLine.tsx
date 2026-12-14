import type { ReactNode } from 'react';

/*
 * Steps that really happen in order, drawn as a route with stops: an ordered list, with
 * the line and dots as decoration (aria-hidden). The sign-in pages draw it on ink; the
 * About page on paper.
 */

export function RouteStops({
  stops,
  tone,
}: {
  stops: { key: string; content: ReactNode }[];
  tone: 'ink' | 'paper';
}) {
  const onInk = tone === 'ink';
  return (
    <ol className="flex flex-col gap-6">
      {stops.map((stop, index) => {
        const last = index === stops.length - 1;
        return (
          <li key={stop.key} className="relative flex gap-4">
            {last ? null : (
              // The leg to the next stop: from this dot's centre (top-3.5) past the gap
              // (gap-6) to the next dot's centre, where that dot covers its end.
              <span
                aria-hidden="true"
                className={
                  'absolute top-3.5 -bottom-9.5 left-2.75 w-0.5 ' +
                  (onInk ? 'bg-white/30' : 'bg-mist')
                }
              />
            )}
            <span
              aria-hidden="true"
              className={
                'relative mt-0.5 size-6 shrink-0 rounded-full border-[3px] border-marigold ' +
                (last ? 'bg-marigold' : onInk ? 'bg-ink' : 'bg-paper')
              }
            />
            <div className={'min-w-0 leading-relaxed ' + (onInk ? 'text-white' : '')}>
              {stop.content}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const STOPS = [
  'Start a trip and invite your group with a link.',
  'Everyone adds their own budget, pace and interests.',
  'The planner drafts a day-by-day plan from real places on the map.',
  'Each draft is checked for travel time, long days and budget. The trip owner accepts the final plan.',
];

/** How a trip comes together: the one bold element of the sign-in pages. */
export function RouteLine() {
  return (
    <section
      aria-labelledby="route-heading"
      className="rounded-xl bg-ink px-6 py-8 text-white sm:px-8"
    >
      <h2 id="route-heading" className="text-xl font-bold">
        How a trip comes together
      </h2>
      <div className="mt-6">
        <RouteStops tone="ink" stops={STOPS.map((stop) => ({ key: stop, content: stop }))} />
      </div>
    </section>
  );
}
