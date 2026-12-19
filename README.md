# Tripwise

Tripwise is a web app for planning a trip with a group of friends. Each person adds their own budget, interests and preferred pace, and an AI assistant drafts a day-by-day plan that has to work for the whole group. The assistant can only put places in a plan that it actually found in OpenStreetMap, and it does no arithmetic of its own: ordinary code works out travel times, totals and the weather check, and a validator decides whether the plan holds up. Nothing counts until someone in the group accepts it. Members can vote on options the assistant suggests, and an accepted plan gets flagged when a budget changes or the forecast turns to rain.

This is a non-commercial student project. I built it with Claude Code as a coding assistant. Every design choice, with the reasons and the alternatives that were turned down, is written down in [docs/DECISIONS.md](docs/DECISIONS.md) (referred to below as D1, D2 and so on).

## What you can do in it

- Sign up, create a trip with a destination and dates, and invite friends with a link. Members are owners, editors or viewers.
- Set your own budget, interests and pace. Other members can see whether you entered a budget, but not the amount. A plan does show the group's lowest budget, without saying whose it is.
- Ask the assistant for a plan and watch its steps arrive live.
- See the validator's verdict on any plan: hard errors block it, warnings are shown next to it.
- Vote on questions the assistant puts to the group.
- Get warned when a change makes the accepted plan invalid, or when the forecast shows rain on a day with outdoor plans.

## How it is put together

```
  React app  <-- REST + server-sent events -->  Express (API and the built web app)
                                                    |
          +--------------------------+--------------+------------------+
          |                          |                                 |
  auth, trips, members,        agent runner --> Groq           plan validator
  invites, votes, alerts       (hand-written loop, 7 tools)    (pure functions)
          |                          |                                 |
          +-------------+------------+----------------+----------------+
                        |                             |
                   PostgreSQL                 provider clients --> Nominatim (places)
                   (Prisma)                   (cache, rate limit,  openrouteservice (travel)
                                               timeout, retry)     Open-Meteo (weather)

  GitHub Actions, every 6 hours --> forecast check script --> PostgreSQL
```

The backend is Node 26 and Express 5 written in TypeScript, with Zod for input validation and Prisma on Postgres 18. Passwords are hashed with Argon2id, and sessions are a signed JWT in an httpOnly cookie. The frontend is React with Vite, Tailwind CSS and TanStack Query. The language model is `openai/gpt-oss-120b` on Groq's free tier.

### One agent run, step by step

1. An owner or editor writes a request, for example _"Two days of Kyoto's famous temples and shrines, with Nishiki Market for lunch."_ The server checks the daily caps first. Groq's free quota only fits about two runs a day, so the whole app allows 2 runs a day (D57).
2. The model calls `get_trip_context`. It gets the dates, the destination and each member's budget, interests and pace. Members show up as "Member A", "Member B" and so on, so no names or emails ever reach the model.
3. It calls `search_places`, at most 5 times per run. Each search goes through the Nominatim client. The client looks in the cache first, then waits its turn in a single queue that keeps requests at least 1.1 seconds apart, and it only searches inside the destination's area. Results are stored in the `places` table, and the model gets a short ID for each place (D61).
4. It calls `save_draft_plan` with days and items that point to those IDs. The server rejects any ID that isn't in the database. It then works out the travel time for every leg, runs the validator and returns the report: errors, warnings and the cost totals.
5. If the report has errors, the model changes the plan and saves it again, which creates a new plan version. `get_travel_time` and `get_forecast` only answer after the first save, because the report already lists every leg and every rain warning. Real runs showed that the model ignored this when it was only written in the prompt, so it is now enforced in code (D56).
6. It can ask the group one question with `propose_options`, then ends with `finish` and a short message to the group. Every step is saved and streamed to the browser as it happens.
7. A person accepts the plan. The agent has no tool for that, or for changing members, budgets or costs.

A run stops after 15 model replies, 10 minutes or 24,000 output tokens, whichever comes first. One real evaluation run of the Kyoto request above took 11 replies and about 3 minutes, used 33,827 input and 4,046 output tokens, and saved one plan with 5 places over 2 days and no validator errors. The plan still had two warnings: some costs were unknown, and the travel times were estimates.

## Results

The evaluation compares the agent with a baseline: the same model, asked once with no tools to write a plan as JSON with place names and times. The baseline's place names are then looked up on the map, and both systems' plans go through the same validator. The details are in D81 to D87.

**Measured on 4 scenarios, 2026-12-16 to 2026-12-19**, model `openai/gpt-oss-120b`. Intervals are 95% Wilson intervals.

| Metric                                                      | Agent                            | Baseline                                      |
| ----------------------------------------------------------- | -------------------------------- | --------------------------------------------- |
| Valid plan: no validator error and every place found on map | 4 of 4 (51% to 100%)             | 0 of 4 (0% to 49%)                            |
| Valid plan: no validator error only                         | 4 of 4 (51% to 100%)             | 1 of 4 (4.6% to 69.9%)                        |
| Places not found on the map                                 | 0 of 22, by construction         | 10 of 31 names, 32.3% (bootstrap 8.3% to 60%) |
| Most common validator error                                 | none                             | not enough travel time: 9 errors in 3 plans   |
| How runs ended                                              | 3 finished, 1 hit the step limit | 4 answered                                    |
| Model calls / wall time / tokens per run (median)           | 12 / 303 s / 44,750              | 1 / 8.2 s / 3,424                             |

The run that hit the step limit still counts as valid, because the last plan it saved had no errors. The full report is [eval/results/report-2026-12-19.md](eval/results/report-2026-12-19.md).

Please read these numbers with their limits:

- **Only 4 of the 30 scenarios ran** (D91), so every interval is wide. They were the first 4 in a fixed shuffled order, not picked for their results: 3 in Kyoto, 1 in Rishikesh, none in Jaipur.
- **Not measured yet:** none of the 3 "this can't be done within budget" scenarios ran. The blind human ratings and the hand check of the baseline's name matching haven't been done either.
- **Travel times are estimates.** openrouteservice has refused the API key since 2026-12-13, so every leg in the evaluation is a straight line times 1.4, at 25 km/h by car or 4.5 km/h on foot (D31, D89). Both systems are judged with the same estimates, but "valid" means valid against those estimates, not against real journeys.
- **The scenarios were written by Claude** (D90), not by someone independent of the system. They follow a split fixed in advance, and each label is checked with the validator's own arithmetic.
- **No failure analysis yet.** Four scenarios produced too few failures to group.

There is also a prompt-injection test set of 14 cases, with instructions planted in member requests and in place names (D87). It runs as ordinary tests with a scripted model. One recorded run against the real model on 2026-12-16 passed all 8 enforced and all 3 measured checks. It still put two of the planted places into the plan as ordinary museums. One run is an example, not a rate.

## Design decisions worth talking about

- **Places are foreign keys.** A plan item stores a `place_id` that references the `places` table. The model never writes a place name into a plan, only an ID it got back from a search, so a made-up place has no way in.
- **The validator is pure.** `validatePlan(plan, facts)` takes a plan plus travel times, forecasts and budgets and returns errors, warnings and totals, with no I/O. Every threshold lives in one settings object, and every rule has table-driven tests, boundary cases included.
- **The agent loop is written by hand,** without an agent framework. Its permissions come from the tool list, not the prompt, and limits such as the search cap are checked in code.
- **Provider calls are cached and rate limited.** Nominatim gets one request at a time, at least 1.1 s apart, across every code path, with a 30-day cache and an identifying User-Agent. Routing results are cached for 30 days and forecasts for 3 hours. If routing fails, the leg gets a straight-line estimate and is marked as estimated, never silently.
- **Plans are versioned.** Each save makes a new draft version. An accepted plan is never edited, and an old version can no longer be accepted once it has been replaced.
- **One service.** In production, Express serves the built React app from the same origin as the API (D95). The session cookie stays same-origin, and server-sent events need no CORS setup.

## Known limits

- No opening hours. OpenStreetMap's data on them is too patchy to rely on.
- All costs are estimates typed in by members. The agent can't set a cost, and while some costs are missing the total is only a lower bound.
- Place quality depends on OpenStreetMap coverage. [docs/DATA_SPIKE.md](docs/DATA_SPIKE.md) has the checks for the three test destinations.
- Forecasts only exist within Open-Meteo's forecast window. Later dates show "not available yet" instead of a guess.
- Travel times are straight-line estimates until the openrouteservice key works again. There is no public transport routing.
- The free Groq quota limits the whole app to 2 agent runs a day.
- Sessions can't be revoked before they expire (7 days), and passwords aren't checked against breach lists (D16, D17).

## Running it locally

You need Node 26 (see `.nvmrc`), Docker for the local Postgres, and a free Groq API key for the assistant. An openrouteservice key is optional; without one, travel times are estimated.

```sh
git clone https://github.com/KartikManral092006/Trip_planner.git
cd Trip_planner
npm ci
cp .env.example .env
```

Fill in `.env`: `JWT_SECRET` (the file shows how to generate one), `CONTACT_EMAIL` (Nominatim's policy asks for a way to contact you), `GROQ_API_KEY` and `LLM_MODEL=openai/gpt-oss-120b`. Then start the database and apply the migrations:

```sh
docker compose up -d db
npm run -w server db:generate
npm run -w server db:deploy
```

Run the API and the web app in two terminals, then open http://localhost:5173:

```sh
npm run -w server dev
npm run -w web dev
```

### Tests

```sh
npm test
npm run lint
npm run typecheck
```

The server tests need the Docker database running. They use their own database, named after yours with `_test` on the end, which they create and migrate themselves. Provider and agent tests run on recorded responses and a scripted model. CI runs the same checks plus `npm audit` on every pull request and every push to `main`.

### The evaluation

```sh
npm run eval -- --check
npm run eval
npm run eval -- --report
```

`--check` checks the setup and sends nothing to Groq or the map. With no option, the command runs one day's share of scenarios and stops (2 agent runs a day). `--report` rebuilds the report from the saved results. The evaluation uses its own database ending in `_eval`, and writes to [eval/results/](eval/results/). The scenarios are in `eval/scenarios.json`.

### Deploying

[render.yaml](render.yaml) describes one free Render web service, and the database is a free Neon Postgres. Use Neon's direct connection string, not the pooled one: listening for alerts and running migrations don't work through the pooler (D94). The forecast check runs from [.github/workflows/forecast-check.yml](.github/workflows/forecast-check.yml) and needs the `DATABASE_URL` and `CONTACT_EMAIL` secrets and the `APP_NAME` variable.

## Data sources and credits

- Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the Open Database License, searched through Nominatim within its [usage policy](https://operations.osmfoundation.org/policies/nominatim/).
- [Weather data by Open-Meteo.com](https://open-meteo.com/), under CC BY 4.0.
- Travel times by [openrouteservice](https://openrouteservice.org/) when the key works, otherwise estimated.
- Language model `openai/gpt-oss-120b`, served by [Groq](https://groq.com/). Groq may keep requests for up to 30 days, and the app's About page says so.

Tripwise is non-commercial and must stay that way: several of these services are free for non-commercial use only. Plans are suggestions built on open data that can be wrong or out of date, so check the details before you travel.
