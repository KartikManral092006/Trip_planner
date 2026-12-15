import type { ReactNode } from 'react';
import { RouteStops } from '../components/RouteLine.tsx';
import { textLink } from '../lib/ui.ts';

/*
 * What Tripwise does, what it has measured, where its data comes from, who receives what,
 * and its limits (PLAN.md sections 13 and 15, D71). Every statement here must stay true of
 * the running app: when a feature, a provider or a measurement changes, change this page.
 */

const HOW_IT_WORKS = [
  {
    key: 'trip',
    title: 'Start a trip',
    text: 'The owner finds the destination on the map, picks the dates and invites the group with a link.',
  },
  {
    key: 'group',
    title: 'Everyone sets their limits',
    text: 'Each member enters their own budget, pace and interests. The owner sets the expected daily spending per person on stay, food, local transport and other costs.',
  },
  {
    key: 'draft',
    title: 'The assistant drafts a plan',
    text: 'An owner or editor asks for a plan. A language model searches OpenStreetMap for places, looks up travel times and the forecast, and saves a draft. It can only use places it found on the map. Its steps show live on the Assistant tab.',
  },
  {
    key: 'checks',
    title: 'Code checks every draft',
    text: 'The model proposes; it does not judge. Code checks each version for places too far from the destination, items that overlap, too little time to travel between items, days longer than the group’s pace allows, days outside the trip, the same place twice, and a total over the lowest budget in the group. It also warns about rain, missing costs, members with no budget, estimated travel times and days with no forecast yet.',
  },
  {
    key: 'accept',
    title: 'The group decides',
    text: 'Members add cost estimates. When the group has a real choice to make, the assistant can ask it to vote; votes are counted, never shown by name, and the owner closes the vote. A vote does not accept a plan: the owner accepts a version once it has no errors. The assistant cannot accept plans, change members or budgets, or delete anything.',
  },
  {
    key: 'recheck',
    title: 'Plans are checked again',
    text: 'When the dates, the currency, a member’s budget or pace, the daily spending or the group changes, code checks every plan in use again. For trips starting within about 16 days, a scheduled check reads the forecast again about every six hours. If the accepted plan now has errors, or a 60% chance of rain or more during an outdoor item, the Plan tab says so and an owner or editor can ask the assistant to re-plan. Nothing re-plans on its own: each run uses one of the day’s few assistant runs.',
  },
];

const SOURCES: { name: string; href: string; credit: string; text: string }[] = [
  {
    name: 'Places and addresses',
    href: 'https://www.openstreetmap.org/copyright',
    credit: '© OpenStreetMap contributors',
    text: 'Map data under the Open Database License, searched through Nominatim, OpenStreetMap’s search service. Searches run one at a time, at most one a second, never while you type, and answers are kept to avoid asking twice.',
  },
  {
    name: 'Travel times',
    href: 'https://openrouteservice.org/',
    credit: 'openrouteservice',
    text: 'Driving and walking times between places. When it cannot answer, Tripwise uses a straight-line guess and says so.',
  },
  {
    name: 'Weather',
    href: 'https://open-meteo.com/',
    credit: 'Weather data by Open-Meteo.com',
    text: 'Daily forecasts under CC BY 4.0, up to about 16 days ahead.',
  },
];

const LIMITS = [
  'No opening hours or entry rules: a plan can visit a place when it is closed.',
  'Costs are estimates the group enters. Tripwise has no live prices and books nothing.',
  'Map data varies by place: a place can be missing, closed, misnamed or out of date.',
  'Travel times are estimates, and straight-line guesses when the routing service is unavailable.',
  'Forecasts reach about 16 days ahead and change. Later days have no forecast yet.',
  'A rain warning can come hours after the forecast changed: the scheduled check runs about every six hours, and can start late.',
  'The assistant can get things wrong. The checks catch only the rules listed above.',
  'The free language model service allows only a few assistant runs a day for the whole app, and a run can take several minutes.',
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <h2 id={id} className="text-2xl font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function AboutPage() {
  return (
    <div className="flex max-w-prose flex-col gap-12">
      <title>About | Tripwise</title>
      <div className="flex flex-col gap-5">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">About Tripwise</h1>
        <p className="text-lg leading-relaxed">
          Tripwise helps a group of friends plan a trip together. A language model drafts the plan
          from real places on the map, code checks every draft, and the group decides.
        </p>
        <p className="border-l-4 border-marigold py-1 pl-4 font-semibold">
          Plans are suggestions built on open data, which can be wrong or out of date. Before you
          travel, check opening hours, prices, routes and the weather yourself.
        </p>
      </div>

      <Section id="how-heading" title="How a plan is made">
        <RouteStops
          tone="paper"
          stops={HOW_IT_WORKS.map((step) => ({
            key: step.key,
            content: (
              <>
                <h3 className="font-bold">{step.title}</h3>
                <p>{step.text}</p>
              </>
            ),
          }))}
        />
      </Section>

      <Section id="results-heading" title="Results">
        <p className="text-lg font-semibold">Not yet measured.</p>
        <p className="leading-relaxed">
          An evaluation will compare the assistant with a simpler approach: the same language model
          asked for a whole plan at once, with no map searches and no checks. On 30 test trips it
          will count how many plans pass every check, how many places can be found on the map, how
          runs end, and how long they take, and people will rate plans without knowing which
          approach made them. Results will appear here with the date they were measured.
        </p>
      </Section>

      <Section id="data-heading" title="Where the data comes from">
        <dl className="flex flex-col gap-4">
          {SOURCES.map((source) => (
            <div key={source.name} className="flex flex-col gap-1">
              <dt className="font-bold">{source.name}</dt>
              <dd className="leading-relaxed">
                <a href={source.href} className={textLink}>
                  {source.credit}
                </a>
                . {source.text}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section id="privacy-heading" title="What is shared, and with whom">
        <ul className="flex list-disc flex-col gap-3 pl-5 leading-relaxed">
          <li>
            Tripwise keeps your email address, display name and trip data. Your password is stored
            only as a one-way hash. No phone number, no location tracking, no ads or analytics; one
            cookie keeps you signed in.
          </li>
          <li>
            You can delete your account on the Account page, and an owner can delete a trip on its
            Group tab. Deleting removes the data; it is not hidden or kept.
          </li>
          <li>
            Other members of a trip see your display name, pace and interests, never your email. The
            plan shows the lowest budget in the group without saying whose it is; still, treat your
            budget as visible to the group. Votes show how many members chose each option, never who
            chose what.
          </li>
          <li>
            For each assistant run, the language model service,{' '}
            <a href="https://groq.com/" className={textLink}>
              Groq
            </a>
            , receives the destination, the dates, the members as “Member A”, “Member B” and so on
            with their budgets, pace and interests, the daily spending, the current plan, the three
            latest votes with their counts but never who voted, and the request as written. When
            someone asks for a re-plan, Tripwise writes the request itself, from numbers only. It
            does not receive members’ names or email addresses, trip titles or item notes. Don’t
            write anything in a request you would not want an outside service to read.
          </li>
          <li>
            <a href="https://console.groq.com/docs/your-data" className={textLink}>
              Groq’s data page
            </a>
            , read on 14 December 2026, says it does not keep requests by default, but may keep them
            for up to 30 days to troubleshoot errors or investigate suspected abuse, stored in the
            United States. Terms of free services can change, so check the page for the current
            version.
          </li>
          <li>
            Nominatim receives the destinations and places searched for; openrouteservice and
            Open-Meteo receive map coordinates. The Tripwise server sends these requests, not your
            browser.
          </li>
        </ul>
      </Section>

      <Section id="limits-heading" title="Limits">
        <ul className="flex list-disc flex-col gap-2 pl-5 leading-relaxed">
          {LIMITS.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </Section>

      <Section id="project-heading" title="A student project">
        <p className="leading-relaxed">
          Tripwise is a non-commercial student project, built for learning. It relies on free
          services that ask for fair use, and stops using any service that asks it to.
        </p>
      </Section>
    </div>
  );
}
