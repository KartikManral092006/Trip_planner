# Decisions

Each entry gives the choice, the alternatives considered and the trade-off. Facts that change
over time cite the source and the date it was read. "Unverified" means the source could not be
read; such values must be confirmed before code depends on them.

---

## Phase 0

### D1. Node.js 26 (current Active LTS)

- **Choice:** Node 26, pinned in `.nvmrc` and `engines` (`26.x`).
- **Alternatives:** Node 24 (Maintenance LTS until 2028-04-30); Node 22 (already installed,
  Maintenance LTS until 2027-04-30).
- **Trade-off:** 26 has the longest support (Active LTS from 2026-10-28, end of life
  2029-04-30). Some hosts lag behind new LTS lines, so Render support for 26 must be confirmed
  in Phase 8. From Node 27 the project moves to one release per year.
- **Source:** https://github.com/nodejs/Release and https://nodejs.org/en/about/previous-releases,
  read 2026-12-13.

### D2. TypeScript 6.0.3, not 7.0

- **Choice:** TypeScript 6.0.3, strict.
- **Why:** TypeScript 7 (the native compiler) is the npm `latest`, but `typescript-eslint`
  8.75.0 declares `typescript: ">=4.8.4 <6.1.0"`. Type-aware lint rules need TypeScript's
  JavaScript API, which 7.0 does not provide.
- **Alternatives:** TypeScript 7 with no type-aware linting; TypeScript 7 for `tsc` plus 6 for
  ESLint (two compilers that can disagree).
- **Trade-off:** slower type checking than 7.0, in exchange for lint rules such as
  `no-floating-promises`, which catch real bugs in async backend code.
- **Revisit when:** `typescript-eslint` supports TypeScript 7.

### D3. ESLint + Prettier (not oxlint)

- **Choice:** one flat `eslint.config.js` at the root with `typescript-eslint`
  `recommendedTypeChecked`, React hooks rules for `web/`, and `eslint-config-prettier`.
- **Alternatives:** oxlint, which the current Vite template uses by default. It is much faster
  but has no type-aware rules.
- **Trade-off:** slower lint runs; PLAN.md asks for ESLint, and type-aware rules matter more
  here than speed.

### D4. npm workspaces with exact versions

- **Choice:** npm workspaces (`server`, `web`), one root `package-lock.json`, and
  `save-exact=true` in `.npmrc`.
- **Alternatives:** pnpm (faster, stricter dependency isolation); separate repositories.
- **Trade-off:** npm ships with Node, so there is one less tool to install and explain. Exact
  versions make installs reproducible; updates become deliberate.

### D5. One Render service serves the API and the built frontend

- **Choice:** as PLAN.md section 4: Express serves `/api` and the Vite build.
- **Why:** the cookie and the API share one origin, so there is no CORS setup, cookies can be
  `sameSite=lax`, and SSE needs no cross-origin handling.
- **Trade-off:** frontend and API deploy together. One instance only, which is what makes the
  in-process event bus acceptable; scaling out would need a shared bus. Free instances sleep
  when idle (confirm current Render limits in Phase 8). Open-Meteo rate-limits per IP, and
  shared hosting IPs may reach its limits sooner (see P3).

### D6. TypeScript settings

- **Choice:** `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`,
  `verbatimModuleSyntax`. Server imports use real `.ts` extensions with
  `rewriteRelativeImportExtensions`.
- **Why:** `noUncheckedIndexedAccess` makes the compiler admit that `array[i]` may be
  `undefined`, which matters in validator code. Erasable-only syntax lets Node run `.ts` files
  directly by stripping types (the data spike runs this way) while keeping a `tsc` build
  possible.
- **Note:** TypeScript 6 no longer loads every `@types` package automatically, so each
  tsconfig lists its `types`.
- **Deferred to Phase 1:** how the server runs in development and production (Node type
  stripping, `tsx`, or a `tsc` build). It depends on what the Prisma generated client needs.

### D7. Local Postgres 18 on 127.0.0.1:5433

- **Choice:** `postgres:18` in Docker Compose, bound to localhost, host port 5433.
- **Why:** Neon's default for new projects is Postgres 18 (it supports 14 to 19), so
  development matches production. PostgreSQL 19 is the newest release (2026-11-19) but is not
  Neon's default. Port 5432 is already used by another local project.
- **Note:** from Postgres 18 the official image stores data under `/var/lib/postgresql/<major>`,
  so the volume is mounted at `/var/lib/postgresql`. Verified 2026-12-13: the running container
  reports `PGDATA=/var/lib/postgresql/18/docker` and `data_checksums = on` (the Postgres 18
  default, which lets Postgres detect corrupted pages).
- **Sources:** https://www.postgresql.org/support/versioning/ and
  https://neon.com/docs/reference/compatibility (page updated 2026-12-04), read 2026-12-13.

### D8. Configuration validated at startup

- **Choice:** `server/src/config.ts` parses environment variables with Zod and throws a
  `ConfigError` listing every problem.
- **Why:** fail fast. Errors name the variable and the rule, never the received value, so a
  mistyped secret never reaches logs (a test proves this). Empty optional values (`KEY=`) count
  as unset.
- **Contact email:** lives only in `.env` (`CONTACT_EMAIL`), not in the repository.

### D9. CI hardening

- **Choice:** GitHub Actions pinned to commit SHAs: `actions/checkout` v7.0.1
  (`3d3c42e5aac5ba805825da76410c181273ba90b1`) and `actions/setup-node` v7.2.0
  (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`). `permissions: contents: read`,
  `persist-credentials: false`, and `npm audit --audit-level=high`.
- **Why:** a tag can be moved to different code; a SHA cannot.
- **Trade-off:** SHA pins must be bumped by hand, or later by Dependabot.
- **Sources:** release pages of both actions, read 2026-12-13.

### D10. The data spike script is an exception to PLAN.md rule 12

- **Choice:** `server/scripts/spike/dataSpike.ts` calls the three services directly.
- **Why:** it is a one-off exploration that runs before the provider clients exist (Phase 2).
  It is never imported by application code. It still applies the safeguards: 2-second gaps,
  identifying User-Agent, on-disk cache, a stop on Nominatim 403/429, no retries.

### D11. Minimal web scaffold

- **Choice:** Vite 8 + React 19 only. Tailwind, React Router and TanStack Query are added in
  Phase 5, when they are first used.
- **Trade-off:** Phase 0 stays small and every dependency arrives with the code that needs it.

---

## Provider rules applied

All three services' documentation was read on 2026-12-13.

### P1. Nominatim (OpenStreetMap)

Sources: https://operations.osmfoundation.org/policies/nominatim/ (no date shown; "may change
without notice"), https://nominatim.org/release-docs/latest/api/Search/ and `.../api/Output/`
(Nominatim 5.3.3 manual).

| Policy rule                                                                                                       | How Tripwise applies it                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Absolute maximum of 1 request per second, summed over all users of the application                                | One global serial queue with at least 1.1 s between requests (Phase 2). **Open question for Phase 2:** an in-memory queue only covers one process; the dev server and the evaluation running together would each have one. Options: a Postgres-backed limiter, or a rule that they never run together. |
| Identify the application with a User-Agent or Referer; stock library User-Agents are refused                      | `Tripwise/<version> (<CONTACT_EMAIL>)`, built by `buildUserAgent` from config                                                                                                                                                                                                                          |
| Results must be cached; repeating the same query can get a client blocked                                         | `api_cache` for 30 days; places stored once by OSM type and ID                                                                                                                                                                                                                                         |
| Autocomplete / search-as-you-type is forbidden                                                                    | Search only when a user submits or the agent calls the tool                                                                                                                                                                                                                                            |
| Systematic queries and "downloading all POIs in an area" are forbidden                                            | `search_places` always starts from a specific query and returns at most 8 results. Nothing sweeps a bounding box or loops over categories to list everything.                                                                                                                                          |
| Periodic requests from apps count as bulk geocoding                                                               | No scheduled job calls Nominatim; the forecast job uses coordinates already stored                                                                                                                                                                                                                     |
| Bulk scripts running longer than a day or at regular intervals: 4 requests per minute, single thread, one machine | The evaluation's baseline name lookups (Phase 7) will use a 4-per-minute limit                                                                                                                                                                                                                         |
| Display attribution                                                                                               | Footer: "© OpenStreetMap contributors" linking to https://www.openstreetmap.org/copyright (ODbL)                                                                                                                                                                                                       |
| Apps must be able to switch service on request                                                                    | All calls go through the `PlaceProvider` interface                                                                                                                                                                                                                                                     |
| Do not submit personal data                                                                                       | Queries contain place terms only; the LLM never receives emails or names                                                                                                                                                                                                                               |
| Code generated by LLMs must follow the policy; an LLM suggesting the service must point the user to it            | Policy link and restrictions given to the human on 2026-12-13; recorded here                                                                                                                                                                                                                           |
| Access can be withdrawn                                                                                           | On 403 or 429: stop calling, surface the error, tell the human. No retry loop.                                                                                                                                                                                                                         |

API facts used:

- Endpoint `https://nominatim.openstreetmap.org/search`. Always send `format=jsonv2`: without
  `format` the public server forwards to its web UI.
- `viewbox=<lon1>,<lat1>,<lon2>,<lat2>` (x is longitude). It only boosts results unless
  `bounded=1`, which makes it a filter.
- `limit` defaults to 10, maximum 40. `layer=poi` restricts results to points of interest.
- `place_id` is internal and not stable; use `osm_type` + `osm_id`.
- `lat`, `lon` and `boundingbox` values are strings. `boundingbox` order is
  `[minLat, maxLat, minLon, maxLon]`.
- Special phrases such as `[museum]` are "not suitable to query all objects of a certain type in
  an area". This is a coverage risk the data spike measures.

### P2. openrouteservice

Sources: https://giscience.github.io/openrouteservice/hosted-api-restrictions (docs 10.2.0),
`.../api-reference/endpoints/directions/`, `.../api-reference/error-codes`, and the published
`openrouteservice-js` 0.4.1 package (2024-07-31).

- **Free plan quotas (per day, per minute): unverified.** The plans and terms pages at
  https://account.heigit.org render with JavaScript and could not be read. The human will read
  them from the account dashboard; the Phase 2 limiter is set below those numbers.
- **Commercial-use terms and attribution text: unverified** (same pages).
- Hosted limits: Directions maximum route distance 6,000 km, 50 waypoints; Matrix 3,500
  origin × destination pairs per request.
- Base URL `https://api.openrouteservice.org`, key sent as a raw `Authorization` header: taken
  from the official JavaScript client's code. To be confirmed by the data spike.
- Profiles: `driving-car` is confirmed by the client README; `foot-walking` is to be confirmed by
  the spike.
- Request: `POST /v2/directions/{profile}` with `{"coordinates": [[lon, lat], [lon, lat]]}`.
  Response: `routes[0].summary.duration` (seconds) and `.distance` (metres).
- Documented errors: 400, 404, 405, 413, 500, 503; internal codes 2009 (no route) and 2010
  (point not found). No 429 is documented, so the client treats 401, 403 and 429 as
  "quota or key problem: fall back to an estimate".

### P3. Open-Meteo

Sources: https://open-meteo.com/en/terms, `/en/pricing`, `/en/docs`, `/en/licence`.

- **Non-commercial use only**, following the Creative Commons NonCommercial interpretation: no
  subscriptions or advertising; educational use is allowed.
- **Limits:** 600 calls per minute, 5,000 per hour, 10,000 per day, 300,000 per month, applied
  per IP and application. One call is one request unless it asks for more than 10 variables or
  more than 2 weeks. Tripwise asks for 3 variables and at most 16 days, so 1 call.
- **No API key** and no client identification requirement. Tripwise still sends its
  User-Agent.
- **Attribution (CC BY 4.0):** a link "Weather data by Open-Meteo.com" to
  https://open-meteo.com/ **next to wherever weather data is shown**. PLAN.md section 13 puts
  attributions only in the footer; for Open-Meteo the link will also sit beside the weather
  display (Phase 5).
- Endpoint `https://api.open-meteo.com/v1/forecast` with
  `daily=precipitation_probability_max,precipitation_sum,temperature_2m_max`. `timezone` is
  required when `daily` is used (`auto` resolves it from the coordinates). `forecast_days`
  ranges 0 to 16, default 7. `start_date` and `end_date` use `YYYY-MM-DD`.
- Errors: HTTP 400 with `{"error": true, "reason": "..."}`. Behaviour for dates beyond the
  16-day horizon is not documented; the data spike probes it.

---

## Open items for the human

- openrouteservice free-plan quotas and terms (P2): read them at https://account.heigit.org.
- Three test destinations and your experience level (PLAN.md section 2).
- An empty GitHub repository, so CI can run.
