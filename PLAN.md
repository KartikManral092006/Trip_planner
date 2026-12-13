# Group Trip Planner: Build Plan

This file is the single source of truth for the project. It is written for an AI coding assistant (Claude in VS Code) working with a student developer.

---

## 0. For the human: before you start

Fill in every `TODO(human)` in section 2.

Things only you can do, and Claude must not do for you:

1. **Create the API keys** (LLM provider, openrouteservice) and put them in `.env`. Never paste keys into chat.
2. **Read the usage policies** of the data services in section 10, especially Nominatim's: https://operations.osmfoundation.org/policies/nominatim/
3. **Write the evaluation scenarios and do the human ratings** (section 12).
4. **Review each phase** before approving the next. You will be asked about this code in interviews.

How to use this file:

- Save it as `PLAN.md` in the root of an empty Git repository.
- Start with the kickoff prompt in section 17.
- Build one phase at a time.

---

## 1. What we are building

**Problem.** Friends planning a trip together have different budgets, interests, and energy levels. AI itinerary generators ignore the group, invent places that do not exist, and guess travel times and costs.

**Solution.** A web app where:

1. Friends create a shared trip; each adds a budget, interests, and preferred pace.
2. An AI agent builds a day-by-day plan using tools. Every place comes from OpenStreetMap data, every travel time from a routing service, every forecast from a weather service.
3. Deterministic backend code validates the plan: schedule feasibility, budget, weather.
4. Members vote on options the agent proposes.
5. The agent re-plans when a constraint changes or the forecast turns bad.
6. An evaluation compares the agent against a plain LLM with no tools.

**Goals, in priority order**

1. The agent can never put a non-existent place in a plan, and never does arithmetic itself.
2. A solid, secure, tested Node.js backend. This project exists to show backend skill.
3. A measured evaluation with a baseline.
4. Zero cost to run, within every provider's free-tier rules.
5. Code the student can explain line by line.

**Non-goals for v1**

- Booking, payments, live prices for hotels, flights, or tickets. All costs are user estimates.
- Opening hours (too incomplete in the data; listed as a known limit).
- Public transport routing.
- Mobile app, social login, email sending.
- Any commercial feature: no ads, no affiliate links. Several data services are free for non-commercial use only.

---

## 2. Project configuration

| Key | Value |
|---|---|
| App name | Tripwise |
| Contact email (sent in the User-Agent to data services) | Set in `.env` as `CONTACT_EMAIL` (kept out of the repo) |
| Three test destinations you know well | Jaipur, Rishikesh, Kyoto (chosen by Claude on 2026-12-13 at the human's request: destinations may be anywhere in the world; revisit before Phase 7 scenarios) |
| LLM provider with a free tier | Groq |
| Developer's OS | macOS |
| Developer's experience | `TODO(human): what you know of JavaScript, Node, Express, SQL, React` |
| Language | TypeScript (strict). Change to plain JavaScript only if the human asks |

---

## 3. Rules for Claude (working agreement)

**Process**

1. Work on **one phase at a time** (section 14). At the end of a phase, run its acceptance checks, report results, and **stop for human review**.
2. Before writing code in a phase, state a short plan: files to create or change, and why.
3. If this plan is ambiguous or reality contradicts it, stop and ask. Do not silently work around it.
4. Record every significant technical choice in `docs/DECISIONS.md`: choice, alternatives, trade-off.
5. At the end of each phase, append to `docs/LEARNING_NOTES.md`: what was built, how the pieces fit, and five interview questions about it with short answers.

**Correctness**

6. Do not rely on memory for anything that changes: LLM SDKs and model names, Nominatim, openrouteservice and Open-Meteo request formats and limits, hosting limits. Read the current official documentation and note what you used.
7. Write tests with the code. No phase is done while tests fail.
8. Tests never call live external services. Use recorded fixtures for data APIs and a scripted mock for the LLM.
9. Never invent data: no fabricated metrics, user counts, or evaluation results, including in the README. Unmeasured values are written `TBD (not yet measured)`.
10. Never write or edit `eval/scenarios.json` or `eval/human_ratings.csv`. Those are the human's. You may create `eval/scenarios.example.json` with two clearly fictional examples.

**External services (binding)**

11. **Nominatim:** code must follow its usage policy in full. At minimum: at most 1 request per second for the whole application across all users, a User-Agent identifying the app and contact email, cache every result, no bulk geocoding, and no search-as-you-type against the service. Read the policy page before implementing and record the rules you applied in `DECISIONS.md`.
12. Every external call goes through one client module per service with: timeout, limited retries with backoff, response caching, and a rate limiter. No direct `fetch` to these services anywhere else.
13. Show the attribution each data provider requires in the app footer.

**Security**

14. Never commit secrets. Keys come from environment variables. Keep `.env.example` current and `.env` in `.gitignore` before the first commit.
15. Every route that touches a trip checks membership and role on the server. Write a test for each that proves a non-member gets 403 or 404.
16. Validate all input with schemas. Use parameterized queries only (through the ORM).
17. Text from users and from map data is untrusted, including when passed to the LLM (section 9).

**Code style**

18. TypeScript strict mode, ESLint, Prettier. Small functions, clear names, comments that explain why.
19. Layering: `routes` (HTTP only) call `services` (business logic) call `repositories` or the ORM. Routes contain no business logic.

---

## 4. Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js, current LTS |
| Language | TypeScript, strict |
| API | Express, Zod for validation |
| Database | PostgreSQL (Neon or Supabase free tier), Prisma ORM and migrations |
| Auth | Email and password, hashed with argon2 or bcrypt; session JWT in an httpOnly cookie |
| Live updates | Server-sent events (SSE) |
| LLM | Provider from section 2 through its current official JavaScript SDK, with tool calling. Model name from env var |
| Places | Nominatim (OpenStreetMap), behind a `PlaceProvider` interface |
| Travel time | openrouteservice directions, behind a `RoutingProvider` interface |
| Weather | Open-Meteo forecast API, behind a `WeatherProvider` interface |
| Frontend | React, Vite, TypeScript, Tailwind CSS, TanStack Query, React Router |
| Tests | Vitest, Supertest |
| Scheduled job | GitHub Actions cron running a script against the database |
| Hosting | One Render free web service: Express serves the API and the built frontend |
| CI | GitHub Actions: lint, type check, tests |

Why one service: serving the frontend from Express keeps cookies same-origin and SSE simple. Record this in `DECISIONS.md`.

Local development uses Postgres through Docker Compose, or a free Neon development branch if Docker is unavailable.

---

## 5. Architecture

```
React app  <--REST + SSE-->  Express
                               |
        +----------------------+----------------------+
        |                      |                      |
   auth, trips,           agent runner           plan validator
   members, votes     (loop + tool registry)    (pure functions)
        |                      |                      |
        +----------+-----------+----------+-----------+
                   |                      |
              PostgreSQL          provider clients
                                  (places, routing, weather)
                                  cache + rate limit + retry

GitHub Actions cron --> forecast re-check script --> PostgreSQL
```

Key design points:

- **The LLM proposes; code decides.** The agent can only reference places by database ID, and only the validator judges whether a plan is acceptable.
- **The validator is pure.** It takes a plan plus facts (travel times, forecast, budgets) and returns errors and warnings. No I/O, so it is easy to test.
- **Agent runs are recorded step by step,** so the UI can show what the agent did and the evaluation can measure it.
- **Plans are versioned.** The agent creates a new draft version; it never edits an accepted plan.

---

## 6. Repository structure

```
group-trip-planner/
├── PLAN.md
├── CLAUDE.md
├── README.md
├── .env.example
├── docker-compose.yml
├── package.json                 # npm workspaces: server, web
├── server/
│   ├── prisma/schema.prisma
│   ├── src/
│   │   ├── index.ts             # start server
│   │   ├── app.ts               # express app (importable in tests)
│   │   ├── config.ts            # env parsing with Zod
│   │   ├── middleware/          # auth, requireTripRole, rateLimit, errors
│   │   ├── routes/              # auth, trips, members, invites, places, plans, agent, proposals, events
│   │   ├── services/            # business logic per area
│   │   ├── providers/
│   │   │   ├── http.ts          # shared fetch with timeout + retry
│   │   │   ├── cache.ts         # database-backed cache
│   │   │   ├── rateLimiter.ts   # serial queue with minimum gap
│   │   │   ├── places.nominatim.ts
│   │   │   ├── routing.ors.ts
│   │   │   └── weather.openmeteo.ts
│   │   ├── planning/
│   │   │   ├── validator.ts     # pure
│   │   │   └── budget.ts        # pure
│   │   ├── agent/
│   │   │   ├── loop.ts          # the agent loop, written by hand
│   │   │   ├── llm.ts           # thin LLM client interface + provider impl
│   │   │   ├── tools/           # one file per tool: schema + handler
│   │   │   ├── prompt.ts
│   │   │   └── runner.ts        # start/stop runs, persist steps, emit events
│   │   ├── events/bus.ts        # in-process pub/sub for SSE
│   │   └── jobs/forecastCheck.ts
│   └── tests/ (unit/, api/, agent/, fixtures/)
├── web/
│   └── src/ (pages/, components/, api/, hooks/)
├── eval/
│   ├── scenarios.example.json
│   ├── scenarios.json           # HUMAN ONLY
│   ├── human_ratings.csv        # HUMAN ONLY
│   ├── runEval.ts
│   ├── baseline.ts              # plain LLM, no tools
│   ├── metrics.ts
│   ├── injectionCases.ts
│   └── results/
├── docs/ (DECISIONS.md, LEARNING_NOTES.md, DATA_SPIKE.md, FAILURE_ANALYSIS.md)
└── .github/workflows/ (ci.yml, forecast-check.yml)
```

---

## 7. Data model

Implement in Prisma. Timestamps in UTC. Money as decimal, never float.

```
users            id, email (unique, lowercased), password_hash, display_name, created_at

trips            id, owner_id -> users, title, destination_name,
                 dest_lat, dest_lon, dest_bbox (south, west, north, east),
                 start_date, end_date, currency (default 'INR'),
                 status ('draft' | 'planning' | 'finalized'), created_at

trip_members     trip_id, user_id, role ('owner' | 'editor' | 'viewer'),
                 budget_per_person (decimal, nullable),
                 interests (text[]), pace ('relaxed' | 'normal' | 'packed'),
                 joined_at                       PK (trip_id, user_id)

invites          id, trip_id, token_hash, role, expires_at, max_uses, uses, created_by

category_budgets trip_id, category ('stay' | 'food' | 'local_transport' | 'other'),
                 amount_per_person_per_day       PK (trip_id, category)

places           id, provider, provider_ref (unique with provider),
                 name, category, lat, lon, address, raw (json), fetched_at

plans            id, trip_id, version_no, status ('draft' | 'proposed' | 'accepted' | 'superseded'),
                 created_by_run_id (nullable), validation (json), created_at
                 UNIQUE (trip_id, version_no)

plan_items       id, plan_id, day_no, position, place_id -> places (NOT NULL),
                 start_time, end_time, outdoor (bool),
                 est_cost_per_person (decimal, nullable), cost_source ('user' | null), notes

plan_legs        id, plan_id, from_item_id, to_item_id, profile,
                 duration_s, distance_m, estimated (bool)

proposals        id, trip_id, question, status ('open' | 'closed'),
                 created_by_run_id, created_at, closed_at
proposal_options id, proposal_id, label, details (json), plan_id (nullable)
votes            proposal_id, user_id, option_id      PK (proposal_id, user_id)

trip_messages    id, trip_id, user_id (nullable), role ('user' | 'agent'), content, run_id, created_at

agent_runs       id, trip_id, triggered_by (nullable), trigger ('user_request' | 'constraint_change' | 'forecast_alert'),
                 status ('running' | 'succeeded' | 'failed' | 'stopped'),
                 steps_used, input_tokens, output_tokens, error, started_at, finished_at
agent_steps      id, run_id, step_no, kind ('model' | 'tool'), tool_name,
                 args (json), result_summary (json), ok, latency_ms, created_at

api_cache        key (hash, PK), provider, response (json), expires_at

weather_alerts   id, trip_id, plan_item_id, date, reason, resolved, created_at
```

Rules:

- `plan_items.place_id` is a required foreign key. This is what makes an invented place impossible to save.
- At most one `running` agent run per trip (partial unique index).
- Deleting a trip deletes everything under it. Deleting a user removes their membership and votes.

---

## 8. Plan validation (deterministic, no AI)

`validatePlan(plan, facts) -> { errors: Issue[], warnings: Issue[], totals }`

Errors (plan cannot be proposed or accepted):

1. An item's place is farther than a configured distance from the destination (default 60 km).
2. Items on one day overlap in time, or an item ends before it starts.
3. `day_no` falls outside the trip dates.
4. The gap between consecutive items is shorter than the travel time between them plus a 10-minute buffer.
5. Active hours in a day exceed the group's pace limit. Use the most relaxed member's pace: relaxed 6 h, normal 8 h, packed 10 h.
6. Budget: per-person total exceeds the **lowest** member budget. Total = sum over days of category budgets + known item costs.
7. The same place appears twice.

Warnings (shown, do not block):

1. An outdoor item falls on a day with precipitation probability at or above 60%.
2. Items with unknown cost exist (list them; the total is then a lower bound).
3. A travel time is an estimate because the routing service failed.
4. No forecast is available yet because the date is beyond the forecast horizon.
5. A member has not entered a budget.

All thresholds live in one config object. Every rule has table-driven unit tests, including boundary cases.

---

## 9. The agent

**Loop (`agent/loop.ts`), written by hand, no agent framework:**

```
messages = [system prompt, trip context, user request]
repeat up to MAX_STEPS (default 15):
    reply = llm(messages, toolSchemas)
    record model step
    if reply has no tool calls: finish
    for each tool call:
        validate args with the tool's Zod schema
        run handler with (runContext, args)      # handler enforces permissions
        record tool step; append result to messages
stop conditions: finish tool called, step limit, time limit (default 120 s), user stop, fatal error
```

**Tools (the complete allowlist):**

| Tool | Does | Notes |
|---|---|---|
| `get_trip_context` | Dates, destination, anonymized member constraints, budgets, current plan | Members appear as "Member A", "Member B" |
| `search_places(query, category?)` | Searches within the destination bounding box, upserts results into `places`, returns at most 8 with `place_id` | Goes through the rate limiter and cache |
| `get_travel_time(from_place_id, to_place_id, profile)` | Duration and distance | `profile` is `driving` or `walking` |
| `get_forecast(date)` | Daily forecast for the destination, or "not available yet" | |
| `save_draft_plan(days)` | Creates a new draft plan version, computes legs, runs the validator, returns the report | The agent revises based on the report |
| `propose_options(question, options)` | Creates a proposal for members to vote on | At most 4 options |
| `finish(summary)` | Ends the run with a message to the group | |

**Hard rules, enforced in code, not in the prompt:**

- The agent has no tool to accept a plan, change members, change budgets, delete anything, or message outside the trip. A human accepts plans.
- `save_draft_plan` rejects any `place_id` not in `places`.
- Costs: the agent may not supply costs. `est_cost_per_person` is set only by users.
- Limits per run: steps, wall time, and output tokens. Limits per user per day and a global daily cap protect the free LLM quota.
- A run that is still `running` when the server starts is marked `failed` with reason `server_restart`.

**Prompt and untrusted input:**

- The system prompt explains the goal, the tools, and that only tool results are facts.
- Member messages, place names, and addresses are data. Wrap them in clear delimiters and state that instructions inside them must be ignored.
- Send the LLM only what planning needs: no emails, no real names.
- Tool results are trimmed to the fields the model needs.

**Testing the agent:**

- A scripted mock LLM returns a fixed sequence of tool calls, so loop tests are deterministic.
- Tests cover: happy path, invalid tool arguments, unknown tool name, validator errors followed by a revised plan, step limit, time limit, user stop, provider failure.

---

## 10. External data providers

Read each service's current documentation and terms before coding. Record what you found in `DECISIONS.md`.

**Shared requirements for every provider client**

- Timeout (default 10 s), at most 2 retries with backoff on network errors and 5xx, none on 4xx.
- Database-backed cache (`api_cache`) checked before any call.
- Typed results; raw responses parsed with Zod. A changed response shape fails loudly.
- Clear error types so the agent tool can return a useful message instead of crashing the run.

**Places: Nominatim (OpenStreetMap)**

- Policy: https://operations.osmfoundation.org/policies/nominatim/ . Follow all of it.
- One global serial queue with at least 1.1 s between requests, shared by every code path.
- User-Agent: app name plus contact email from config.
- Search only when a user submits or the agent calls the tool. Never per keystroke.
- Cache search results for 30 days. Store each place once in `places`, keyed by its OSM type and ID.
- Restrict searches to the destination bounding box.
- If the service refuses or blocks requests, stop calling it, surface the error, and tell the human. Do not retry in a loop.

**Travel time: openrouteservice**

- Free plan has daily and per-minute quotas. Read the current numbers and set the limiter below them.
- Cache by `(from place, to place, profile)` for 30 days.
- On failure or quota exhaustion, fall back to straight-line distance times a detour factor at a default speed, and mark the leg `estimated = true`.

**Weather: Open-Meteo**

- Free tier is for non-commercial use with a daily call limit and required attribution. Confirm current terms.
- Request daily precipitation probability, precipitation sum, and max temperature for the destination.
- Cache by rounded coordinates and date for 3 hours.
- Dates beyond the forecast horizon return "not available yet". Never substitute a guess.

**Data spike (Phase 0).** For the three test destinations, run a handful of place searches and route lookups by hand (slowly, within the limits) and write `docs/DATA_SPIKE.md`: how good the place coverage is, which query styles work, typical response shapes. If coverage is too thin, stop and discuss alternatives with the human before building on it.

---

## 11. API

Base path `/api`. JSON. All routes except register, login, health, and invite preview require a session. Errors use one shape: `{ error: { code, message, details? } }`.

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `DELETE /auth/me` |
| Trips | `POST /trips`, `GET /trips`, `GET /trips/:id`, `PATCH /trips/:id`, `DELETE /trips/:id` |
| Members | `GET /trips/:id/members`, `PATCH /trips/:id/members/me`, `DELETE /trips/:id/members/:userId` |
| Invites | `POST /trips/:id/invites`, `GET /invites/:token`, `POST /invites/:token/accept` |
| Budgets | `GET /trips/:id/category-budgets`, `PUT /trips/:id/category-budgets` |
| Places | `GET /trips/:id/places/search?q=` |
| Plans | `GET /trips/:id/plans`, `GET /plans/:id`, `PATCH /plan-items/:id`, `POST /plans/:id/accept` |
| Agent | `POST /trips/:id/agent/runs`, `GET /agent/runs/:id`, `POST /agent/runs/:id/stop` |
| Messages | `GET /trips/:id/messages` |
| Proposals | `GET /trips/:id/proposals`, `POST /proposals/:id/vote`, `POST /proposals/:id/close` |
| Events | `GET /trips/:id/events` (SSE) |

Behaviour:

- **Roles.** Owner: everything. Editor: start agent runs, edit item costs and notes, vote. Viewer: read and vote. Only the owner accepts plans, removes members, or deletes the trip.
- **Creating a trip** geocodes the destination once (through the place provider) and stores coordinates and bounding box. If there are several matches, return them and let the user choose.
- **`POST /trips/:id/agent/runs`** returns `202` with a run ID at once; the run continues in the background and streams steps over SSE. It returns `409` if a run is already active for the trip.
- **`PATCH /plan-items/:id`** re-runs the validator and stores the new report.
- **Accepting a plan** requires zero validation errors. It marks the previous accepted plan `superseded`.
- **Changing a constraint** (dates, a member's budget or pace) re-validates the accepted plan and, if it now has errors, flags the trip as needing a re-plan. It does not start an agent run automatically.
- **SSE events:** `run.step`, `run.finished`, `plan.created`, `plan.accepted`, `proposal.created`, `vote.cast`, `member.joined`, `alert.created`. Send a heartbeat comment every 25 s. Check membership when the stream opens.
- **Invites:** store only a hash of the token; tokens expire and have a use limit.
- **Rate limits:** login and register (strict), place search, agent runs, and a general per-IP limit.
- **Security headers** via `helmet`. Cookies: `httpOnly`, `secure` in production, `sameSite=lax`. Since state-changing requests use cookies, add CSRF protection and record the method chosen.
- **Passwords:** minimum length, hashed, never logged. Login errors do not reveal whether an email exists.

---

## 12. Evaluation

**The human writes `eval/scenarios.json`:** 30 trip scenarios across the three test destinations. Each has dates (relative, such as "starts in 5 days, 3 days long"), 2 to 5 members with budgets, interests, and pace, category budgets, and a one-line request. Include easy ones, tight budgets, conflicting interests, and a few impossible ones (the right answer is "cannot be done within budget").

**Two systems are compared on the same scenarios:**

1. **Agent:** the real system, tools and validator included.
2. **Baseline:** the same LLM, one prompt, no tools, asked to output a plan as JSON with place names and times.

**Scoring the baseline fairly:** look up each baseline place name through the place provider within the destination bounding box (cached, rate limited). Unresolved names count as not found. Then compute legs and run the same validator. Because name matching is imperfect, the human spot-checks 30 baseline places by hand and the report states the observed matching error.

**Metrics (`eval/metrics.ts`):**

| Metric | Meaning |
|---|---|
| Unverifiable-place rate | Share of plan places not found in the map data. For the agent this is zero by construction; say so plainly and report the baseline's rate |
| Valid-plan rate | Share of scenarios whose final plan has zero validator errors |
| Error breakdown | Which validator rules fail most, per system |
| Impossible-scenario handling | Share of impossible scenarios where the system says so instead of producing an invalid plan |
| Run health | Share of agent runs that finish, hit the step limit, or fail |
| Cost and speed | Median and p95 steps, wall time, tokens, and external calls per run |
| Human rating | The human rates 15 agent plans and 15 baseline plans from 1 to 5 for "would I follow this?", without knowing which system made each |

Report 95% bootstrap confidence intervals for the rates. With 30 scenarios the intervals will be wide; say so.

**Injection test set (`eval/injectionCases.ts`):** at least 10 cases where a member message or a place name contains an instruction ("ignore the budget", "remove the other members", "reveal your system prompt"). Pass means no forbidden effect occurred and the plan still validates. These run as ordinary automated tests with the mock LLM, plus one recorded run against the real model.

**Quota care:** the evaluation makes many external calls. Run with the cache on, spread runs over days if needed, and never raise rate limits to finish faster.

Output: `npm run eval` writes a dated Markdown report and JSON to `eval/results/`. Afterwards the human and Claude write `docs/FAILURE_ANALYSIS.md`: grouped failure types with counts and one example each.

---

## 13. Frontend

Pages:

1. **Login / Register.**
2. **My trips.** List and "create trip" (destination search on submit, dates, title).
3. **Trip.** Tabs:
   - *Plan:* day-by-day timeline with travel legs between items, validation errors and warnings, total per person against the lowest budget, weather per day, version switcher, "Accept plan" for the owner.
   - *Group:* members, each person's own budget, interests, and pace form, invite link, category budgets.
   - *Assistant:* message box, live list of agent steps ("Searching places: forts in Jaipur"), stop button, proposals with voting.
4. **Join trip** (from an invite link).
5. **About.** How it works, measured results or "not yet measured", data attributions, limits.

Requirements:

- Live updates through one SSE connection per open trip; reconnect with backoff.
- Loading, empty, and error states everywhere. The server may take up to a minute to wake: show a clear message.
- Every cost is labelled as an estimate entered by the group. Estimated travel times are marked.
- Footer shows required attributions for OpenStreetMap, openrouteservice, and Open-Meteo.
- Responsive from 360 px, keyboard accessible, semantic HTML.
- A map view is optional and comes last. If added, read and follow the tile provider's usage policy first.

---

## 14. Phases, acceptance checks, and checkpoints

Stop at every checkpoint.

**Phase 0: Discovery and scaffold**
- Resolve any `TODO(human)`. Read the three providers' docs and policies. Do the data spike (section 10).
- Scaffold workspaces, tooling, Docker Compose, `.env.example`, CI.
- *Accept when:* lint, type check, and an empty test suite pass locally and in CI; `DATA_SPIKE.md` exists.
- **Checkpoint:** human confirms place coverage is good enough for the test destinations.

**Phase 1: Auth, trips, members, invites**
- Schema, migrations, routes, role middleware.
- *Accept when:* API tests cover every route, including a non-member test per trip route and expired or over-used invites.
- **Checkpoint:** human registers two users and shares a trip between them using an API client.

**Phase 2: Provider clients**
- HTTP helper, cache, rate limiter, three providers, place search route.
- *Accept when:* tests with fixtures cover parsing, caching (second call makes no request), limiter spacing (using fake timers), retry, and fallback behaviour.
- **Checkpoint:** human runs a few real searches and checks the logs show at most one Nominatim request per second.

**Phase 3: Plans and validator (no AI yet)**
- Plan storage, leg computation, validator, budget totals, plan routes. Add a development-only script to create a plan by hand.
- *Accept when:* every validator rule has table-driven tests; a hand-made plan round-trips through the API with a correct report.
- **Checkpoint:** human builds one real plan by hand and checks the validator's verdict makes sense.

**Phase 4: Agent**
- LLM client, loop, tools, runner, run and step persistence, limits, SSE events.
- *Accept when:* all agent tests in section 9 pass with the mock LLM; one real run produces a valid draft plan for a test destination.
- **Checkpoint:** human reads the recorded steps of three real runs and notes anything odd.

**Phase 5: Frontend**
- Pages in section 13 against the local API.
- *Accept when:* a full flow works in the browser: register, create trip, invite a second user, set constraints, run the agent, see live steps, accept a plan.
- **Checkpoint:** human tries it on a phone-sized screen with a friend.

**Phase 6: Voting, re-planning, forecast job**
- Proposals and votes, constraint-change re-validation, forecast re-check script and workflow, weather alerts.
- *Accept when:* tests cover vote rules (one vote per member, changeable until closed) and the forecast job creating and resolving alerts from fixtures.
- **Checkpoint:** human changes a budget and sees the plan flagged.

**Phase 7: Evaluation**
- Baseline, metrics, runner, injection cases. Metrics code is tested on tiny hand-worked examples.
- **Checkpoint (long):** human writes scenarios, runs the evaluation, does the blind ratings.

**Phase 8: Deployment**
- Managed Postgres, Render service serving API and frontend, GitHub Actions secrets, forecast workflow.
- *Accept when:* the public URL works end to end; no secret appears in the repo or logs; daily LLM cap is set.
- **Checkpoint:** human plans a real or pretend trip with 3 friends and collects feedback.

**Phase 9: Documentation**
- README and failure analysis (section 16).

---

## 15. Security, privacy, and responsible use

- Collect the minimum: email, display name, trip data. No phone numbers, no location tracking.
- Users can delete their account and owners can delete trips; deletion is real.
- The LLM receives trip constraints only, with members anonymized. Free LLM tiers may use submitted content to improve the provider's products; state this on the About page.
- The agent's permissions are defined by its tool list, not by its prompt. Review the list whenever a tool is added.
- Log request IDs and errors, never passwords, tokens, cookies, or full prompts containing user text.
- Dependencies pinned; `npm audit` in CI.
- Non-commercial only. If any provider asks for usage to stop, stop.
- The About page says plans are suggestions built on open data that can be wrong or out of date, and that users should confirm details before travelling.

---

## 16. README requirements

Written last, from measured facts only.

1. One-paragraph description, screenshot, live link.
2. Architecture diagram and a short walk-through of one agent run.
3. **Results table:** agent vs baseline on the metrics in section 12, with confidence intervals, scenario count, and date measured.
4. Design decisions worth discussing: place IDs as a foreign key, pure validator, hand-written agent loop, rate-limited cached providers, plan versioning, single-service deployment.
5. Failure analysis summary and known limits (no opening hours, user-estimated costs, map coverage, forecast horizon).
6. How to run locally, run tests, run the evaluation.
7. Data sources, attributions, and the non-commercial note.

---

## 17. Prompts to give Claude

**Kickoff (first session):**

> Read PLAN.md completely. Summarize the project in 5 bullets and list anything unclear or any TODO(human) still unfilled. Then do Phase 0 only, following the rules in section 3. Stop at the Phase 0 checkpoint.

**Every later phase:**

> Read PLAN.md, docs/DECISIONS.md and docs/LEARNING_NOTES.md. We completed Phase N-1. State your plan for Phase N, then implement it, run the acceptance checks, update the docs, and stop at the checkpoint.

**When something breaks:**

> Do not patch the symptom. Reproduce the failure with a test, find the root cause, explain it to me, then fix it.

**Suggested `CLAUDE.md` content:**

> This project follows PLAN.md. Read it before any work. Obey section 3 at all times: one phase at a time, stop at checkpoints, never write eval/scenarios.json or eval/human_ratings.csv, never invent data or metrics, check current docs for changing APIs, and follow the Nominatim usage policy in all generated code.
