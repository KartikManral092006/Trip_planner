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

## Phase 1

### D12. Prisma 7.10.1, not the 8.0 release candidate

- **Choice:** Prisma ORM 7.10.1 (PLAN.md section 4) with the `prisma-client` generator, the
  `@prisma/adapter-pg` driver adapter, and the datasource URL in `server/prisma.config.ts`.
- **Why:** npm's `latest` tag points at an 8.0.0 release candidate; the Prisma docs describe 7
  as the fully supported line. A release candidate is the wrong base for a project that must
  keep working through Phase 8.
- **Details:** the client is generated into `server/src/generated/` and gitignored (CI runs
  `prisma generate`). It uses `.ts` import extensions and plain `const` objects for enums, so
  Node can run it without a build step (D14). The CLI does not read `.env` itself;
  `prisma.config.ts` loads the root `.env`, and variables already set in the environment win.
- **Install scripts denied** (`allowScripts` in the root `package.json`): `prisma`
  (environment check) and `@prisma/engines` (downloads engine binaries). With the driver
  adapter neither is needed: generate, migrate and every test run without them.
- **Revisit when:** Prisma 8 is stable.

### D13. `effect` overridden to 3.22.6

- **Why:** `npm audit` reported a high-severity ReDoS (GHSA-7589-6fvf-x4pw) in `effect`
  3.20.0, which `@prisma/config` 7.10.1 pins. `overrides` in the root `package.json` forces the
  fixed 3.22.6; `npm audit` then reports 0 vulnerabilities.
- **Trade-off:** Prisma was not tested by its authors against 3.22.6. Generate, migrate and the
  full test suite pass with it.
- **Revisit when:** Prisma ships a version that depends on a fixed `effect`; then remove the
  override.

### D14. The server runs TypeScript directly

- **Choice:** `node src/index.ts` (Node's built-in type stripping) for `dev` and `start`, with
  `--env-file-if-exists=../.env`. No compile step for the server.
- **Trade-off:** only erasable syntax is allowed (`erasableSyntaxOnly`): no `enum`,
  `namespace` or constructor parameter properties. In exchange there is no build output to keep
  in sync and stack traces point at the real source lines.

### D15. Password hashing: Node's built-in Argon2id

- **Choice:** `crypto.argon2` (added in Node 24.7.0), Argon2id with the OWASP minimum
  parameters: 19 MiB memory, 2 passes, parallelism 1. Measured at about 28 ms per hash on the
  development machine. Stored as a PHC string, so parameters can be raised later; passwords are
  NFC-normalised first and compared in constant time.
- **Alternatives:** the `argon2` npm package (a native add-on with an install script); bcrypt
  (ignores input past 72 bytes).
- **Sources:** Node.js `crypto` docs; OWASP Password Storage Cheat Sheet; read 2026-12-13.

### D16. Password rules from NIST SP 800-63B-4

- **Choice:** at least 15 characters (password-only sign-in), at most 128, counted as Unicode
  code points after NFC; no composition rules; rejects the email, its local part, the display
  name, passwords built from "tripwise", and one repeated character.
- **Known gap:** NIST also asks for a check against breached passwords. That needs a large
  offline list or an external service (which would need its own client module and usage
  rules), so it is left out of v1.
- **Login timing:** an unknown email is still checked against a dummy hash, so it takes about
  as long as a wrong password, and both get the same 401 answer.
- **Source:** NIST SP 800-63B-4, section 3.1.1; read 2026-12-13.

### D17. Sessions: signed JWT in an httpOnly cookie

- **Choice:** HS256 JWT (library `jose`, algorithm pinned on verify), 7-day lifetime, in a
  cookie that is `httpOnly`, `SameSite=Lax`, `Path=/`, and in production `Secure` with the
  `__Host-` name prefix. Every request reloads the user, so a deleted account loses access
  at once.
- **Alternative:** a session table in Postgres, which can be revoked server-side.
- **Trade-off:** a JWT cannot be revoked before it expires. Logging out deletes the browser's
  cookie only; a copied token stays valid for up to 7 days. Acceptable for a portfolio
  project; a session table is the fix if that changes.

### D18. CSRF: custom header plus Fetch Metadata

- **Method (PLAN.md section 11 asks for it to be recorded):** every POST, PUT, PATCH and DELETE
  must send `X-Tripwise-CSRF: 1`. A page on another site cannot add a custom header to a
  cross-origin request without a CORS preflight, and the server approves none. As defence in
  depth, requests with `Sec-Fetch-Site` other than `same-origin`/`none`, or an `Origin` other
  than `APP_ORIGIN`, are refused. The session cookie is `SameSite=Lax`.
- **Alternatives:** a synchronizer token (needs server state and a token endpoint);
  double-submit cookie.
- **Trade-off:** the protection depends on never enabling CORS for other origins. If that ever
  changes, this must be revisited.
- **Source:** OWASP Cross-Site Request Forgery Prevention Cheat Sheet; read 2026-12-13.

### D19. Non-members get 404, members without the role get 403

- PLAN.md rule 15 allows 403 or 404. A non-member gets the same `404 TRIP_NOT_FOUND` as for a
  trip that does not exist, so trip IDs cannot be probed. A member already knows the trip
  exists, so a 403 tells them nothing new and explains the refusal.

### D20. What each role can do in Phase 1

PLAN.md section 11 lists what editors and viewers can do; anything not listed is owner-only.

| Action                                               | Owner              | Editor | Viewer |
| ---------------------------------------------------- | ------------------ | ------ | ------ |
| Read trip, members, category budgets                 | yes                | yes    | yes    |
| Edit own budget, interests, pace; leave the trip     | yes (cannot leave) | yes    | yes    |
| Edit trip title, dates, currency; delete trip        | yes                | no     | no     |
| Create invites; set category budgets; remove members | yes                | no     | no     |

- The owner cannot leave (409 `OWNER_CANNOT_LEAVE`); they delete the trip instead. A
  "transfer ownership" action is not in PLAN.md and was not built.
- The destination cannot be changed after creation, because everything planned later depends
  on its coordinates.

### D21. Invite links

- **Token:** 32 random bytes (256 bits), base64url. Returned once, with `Cache-Control:
no-store`. Only its SHA-256 hash is stored; a fast hash is enough because the token is random
  and far too long to guess.
- **Limits:** role `editor` or `viewer` (never owner); default 7 days and 10 uses; maximum 30
  days and 50 uses.
- **Claiming a use** is one conditional `UPDATE ... WHERE uses < max_uses AND expires_at > now()
RETURNING`. Postgres locks the row, so two people racing for the last use cannot both get in.
  Someone already in the trip succeeds without spending a use or changing their role.
- **Preview** (no sign-in) shows the trip title, destination, dates, role and the inviter's
  display name. Anyone holding the link sees these; IDs and emails are not shown.
- **Errors:** 404 unknown, 410 `INVITE_EXPIRED`, 410 `INVITE_USED_UP`.
- Invite tokens are replaced by `:token` in logs.

### D22. Account deletion hands trips over (decided by the human)

- Trips the leaving user owns pass to the longest-standing editor, else the longest-standing
  viewer (ties broken by user ID). A trip with no other members is deleted. Everything runs in
  one transaction. The user's memberships and the invites they created are deleted with them.
- Requires the current password.

### D23. Interests are a fixed list (decided by the human)

- `history`, `museums_art`, `food`, `nature`, `spiritual`, `shopping`, `nightlife`,
  `adventure`, `relaxation`, `architecture`.
- A fixed list keeps free text out of a field the agent will read, and each value can map to
  OSM categories in Phase 2.

### D24. Phase 1 geocoding uses recorded data (decided by the human)

- `PlaceProvider` is an interface. Until the live Nominatim client arrives in Phase 2, the app
  answers from real Nominatim responses recorded during the data spike
  (`server/src/providers/recorded/`), so **only Jaipur, Rishikesh and Kyoto can be used as
  destinations**. Nothing calls Nominatim in Phase 1.
- Several matches → `409 DESTINATION_AMBIGUOUS` with the candidates; the client repeats the
  request with `destinationRef` (such as `nominatim:N315734346`), which must be one of them.

### D25. Data rules enforced in the database too

- `CHECK` constraints written by hand into the first migration: lowercase email, end date on or
  after start date, three-letter uppercase currency, non-negative money, `uses <= max_uses`,
  `max_uses > 0`, interests not null. Prisma cannot express `CHECK`; it also does not report
  them as drift (checked with an empty `migrate dev` run).
- Money is `DECIMAL(12,2)` in the database and a decimal string (`"1500.50"`) in the API, never
  a JSON number. Trip dates are `DATE`, at most 30 days. IDs are UUIDv7. Currency must be an
  ISO 4217 code known to the runtime (`Intl.supportedValuesOf('currency')`).

### D26. API tests use a real Postgres test database

- **Choice:** a separate database whose name must end in `_test`, created and migrated by
  `server/tests/setup/globalSetup.ts`, emptied before each test. Test files run one at a time.
- **Alternatives:** mocking Prisma (would not test constraints or the invite race); an
  in-memory Postgres imitation; a container per run (slower).
- **Trade-off:** `npm test` needs Postgres running (`docker compose up -d` locally; a service
  container in CI), even for unit tests.

### D27. Rate limits and logging

- **Rate limits** (`express-rate-limit`, per IP, in memory): 300 requests per 15 minutes for
  the API in general; 10 per 15 minutes for login and register. `/api/health` is mounted before
  the limiter. `TRUST_PROXY` must be set when hosted behind a proxy, or every client would
  share the proxy's IP address.
- **Logs:** one JSON line per request with request ID, method, path (query string dropped,
  invite tokens redacted), status and duration. Bodies, cookies and passwords are never logged.

### D28. Runtime check before the server loads

- **Problem:** on Node 22 the server died at startup with a `SyntaxError` ("does not provide
  an export named 'argon2'"), and under Vitest 128 tests failed with
  `argon2 is not a function`. Neither message says "wrong Node version".
- **Choice:** `src/index.ts` is a bootstrap with no static import of the app. It calls
  `runtimeProblem(currentRuntime())` from `src/runtime.ts` and, only if that passes,
  dynamically imports `src/main.ts` (the former `index.ts`). Otherwise it prints the reason
  and exits with code 1. The test global setup runs the same check, so the test run fails
  once with the reason.
- **Why a bootstrap:** Node links all static imports before running any code, so a check
  inside a file that statically imports the app never gets to run.
- **Checks the feature, not the version:** `typeof crypto.argon2 === 'function'`. The
  function is what the code needs; the message still names the minimum version (24.7.0) and
  the running one.
- **Alternatives:** `node --import ./src/runtime.ts` (a preload flag that every start command,
  including the hosting one, would have to remember); `engine-strict` in `.npmrc` (checks only
  at `npm install`, not at startup); a check on `process.versions.node` against `26.x` (would
  refuse Node 24.7 and 25, which work).
- **Verified:** on Node 22.23.1 the server exits with code 1 and the message; on Node 26.15.0
  it starts, serves `/api/health`, and `--watch` still restarts when `main.ts` changes.

---

## Phase 2

### D29. Rate limiter: time slots in Postgres (decided by the human)

- **Choice:** before every HTTP attempt, a request reserves a slot with one atomic
  `INSERT ... ON CONFLICT DO UPDATE` on `provider_slots`. The next slot is
  `GREATEST(next_slot, now()) + gap`. The request then sleeps until its slot. Postgres locks
  the row, so concurrent reservations from any process get distinct slots. Times come from
  the database clock. Nominatim's gap is 1.1 s; the extra 0.1 s absorbs scheduling jitter
  between processes.
- **Same row, two more jobs:** a per-UTC-day counter for services with a daily quota, and a
  persistent block (`blocked_at`, `blocked_reason`) set when Nominatim answers 403 or 429.
  While blocked, nothing is sent from any process until a human runs
  `npm run providers:unblock -- nominatim`. A CHECK constraint makes a block carry its reason.
- **Queue limit:** a request that would wait more than 30 s is refused as "busy" (503) rather
  than piling up.
- **Alternatives:** PLAN.md's in-memory serial queue plus a rule never to run the server and
  the evaluation together (the human chose against it: the rule is enforced only by
  discipline).
- **Trade-off:** one database round trip per external request (small next to a 1.1 s gap).
  A reserved slot that is not used (a crash, a "busy" refusal) only spaces later requests
  further apart.
- **Fix found by tests:** `next_slot` was first stored with millisecond precision, which
  rounded slots up and added a stray millisecond to waits. A second migration makes it
  `timestamptz(6)`, like `now()`.
- **Tests:** fake timers for the pacing rules (in-memory store with the same rules); against
  the real test database, two Prisma clients stand in for two processes and get 10 distinct
  slots one gap apart.

### D30. Place search (data spike proposals 1, 2, 3, 4 and 6, approved by the human)

- **Name or category, never both.** Categories come from a fixed list of 21. Each maps to a
  bracketed special phrase that was checked word for word against
  https://wiki.openstreetmap.org/wiki/Nominatim/Special_Phrases/EN (revision 2861977, last
  edited 2 June 2025). "Gallery" and "Art Gallery" are not on the page, so there is no
  gallery category. Ruins uses the singular row "Ruin".
- **Always bounded** (`viewbox` + `bounded=1`) to the destination.
- **Non-visitable results dropped:** OSM categories `highway`, `place` and `boundary`.
  Recorded evidence: "Laxman Jhula" (Rishikesh) returned a neighbourhood and four road
  segments, and the bridge itself is not mapped as a sight under that name, so the search
  returns nothing. That is a real gap in the map data, not a bug.
- **Minimum search box 20 × 20 km around the destination's centre.** Live test on
  2026-12-13: `[waterfall]` in Rishikesh's town box (about 9 × 8 km) found 0 places; in the
  grown box it found 4, all outside the town box (Neer Gahr Waterfall, Patna Waterfalls,
  Secret Waterfall, and a viewpoint named "Waterfall"). Large boxes (Kyoto, Jaipur) are not
  changed.
- **Names:** with `accept-language=en`, Nominatim's `name` is English when the map has an
  English name, and `namedetails` holds the local `name` tag. Observed: "Kinkaku-ji", local
  name "金閣寺". A place with no English name keeps its local name (many Kyoto museums).
  `places.local_name` stores the local name when it differs.
- **Results:** Nominatim is asked for 20 (still one request) and the API returns at most 8.
  Every returned place is stored once (`UNIQUE (provider, provider_ref)`, upsert) and
  returned with its database ID.
- **Route:** `GET /api/trips/:tripId/places/search?q=` or `?category=`. Any member may
  search. Per-IP limit of 10 a minute. The query string is never logged.

### D31. Travel times: estimate fallback now, openrouteservice last (decided by the human)

- **Choice:** the `RoutingProvider` interface, a straight-line estimate, and a wrapper that
  turns any provider failure into an estimate marked `estimated: true`. The openrouteservice
  client is built at the end of Phase 2, once `ORS_API_KEY` is in `.env` and the human has
  read the free-plan quotas from the dashboard. Until then every leg is an estimate.
- **Estimate assumptions (not measured):** detour factor 1.4 over the straight line; 25 km/h
  driving (city traffic), 4.5 km/h walking. The validator will label every estimated leg
  (PLAN.md section 8, warning 3).

### D32. Cache: raw answers in Postgres, checked before they are stored

- **Key:** SHA-256 of the service name and the request's parameters (object keys sorted).
  Headers and API keys are never part of it.
- **Stored:** the service's raw JSON, but only after it parses. A garbled or changed answer
  is never cached, and the next request tries the service again. Every read parses again,
  so a cached entry is checked against the current schema.
- **TTL:** Nominatim 30 days; Open-Meteo 3 hours. Expired rows are overwritten on the next
  store; nothing deletes them yet (a clean-up can join the Phase 6 scheduled job).
- **Weather key:** rounded coordinates (2 decimals, about 1 km) only, not the date. One call
  returns all 16 forecast days, so every date at a place shares one entry. PLAN.md says "by
  rounded coordinates and date"; this meets its intent with fewer calls.

### D33. HTTP helper and provider failures

- **One helper** (`providers/http.ts`) for all services: 10 s timeout per attempt, at most 2
  retries with 500 ms then 1,000 ms backoff on network errors, timeouts and 5xx; never on
  4xx. Each attempt reserves its own rate-limit slot, so retries are paced too.
- **Log line per attempt:** service, method, path (no query string, which can carry user
  text), `startedAt`, status, duration. `startedAt` lets a human check the gap between
  requests directly.
- **To users:** any provider failure becomes `503 PROVIDER_UNAVAILABLE` with a plain
  message and `{ provider, kind }`. The technical reason, which can name operator commands,
  goes to the log only.

### D34. Open-Meteo pacing and requests

- One request per place fetches 16 days of `precipitation_probability_max`,
  `precipitation_sum` and `temperature_2m_max` with `timezone=auto`, so dates are local.
- Slots 1 s apart (at most 3,600 an hour, under the 5,000 limit) and a cap of 8,000 a day
  (limit 10,000). A date after the last forecast day returns `not_available_yet` with the
  last date; a date before today returns `past`. Nothing is guessed.
- The live client is built but no route uses it yet (Phase 3 and 4 will).

### D35. Test fixtures are recorded through the live clients

- **Choice:** `npm run fixtures:record` sends real requests through the same clients the
  server uses (shared limiter, cache, User-Agent) and saves the raw answers to
  `server/tests/fixtures/`. Run on 2026-12-13: 7 Nominatim requests (1.1 s or more apart)
  and 1 Open-Meteo request. Already-cached requests are not sent again.
- **Recorded place provider moved to `tests/helpers/`:** since the server now uses the live
  client, the recorded data is only for tests and no longer lives under `src/`.
- **Prettier ignores `server/tests/fixtures/`**, so recordings stay exactly as written.
- **Checked by breaking things:** six protections were removed one at a time (block on
  403/429, `bounded=1`, the non-visitable filter, slot queuing in Postgres, the cache, the
  8-result cap). Each made at least one test fail.

### D36. openrouteservice client: new host, key refused so far

- **Host:** `POST https://api.heigit.org/openrouteservice/v2/directions/{driving-car|foot-walking}`.
  The old host `api.openrouteservice.org` was removed on 2026-11-24 (staff post, forum thread
  8189, 25 Nov 2026); the new path comes from the staff migration table in thread 7912
  (28 Apr 2026). On 2026-12-13 three requests to the old host got HTTP 410 with an HTML page.
- **Key:** sent as a raw `Authorization` header, as the official JavaScript client does. It is
  never part of a URL, cache key or log line (tested).
- **Status on 2026-12-13: the key is refused.** Four requests to the new host each got
  `403 {"error":"Access to this API has been disallowed"}`, with no rate-limit headers. The key
  looks well-formed. No forum thread explains this body on the correct path: thread 8024 was a
  wrong path, 8068 a `Quota exceeded` 403, 7535 an old key format. Live requests were stopped
  rather than trying header variants. The answer is saved as a fixture; until the human fixes
  access, every leg falls back to an estimate marked `estimated: true`.
- **Pacing: provisional.** Slots 3 s apart and 500 a day, deliberately low because the real
  quotas are unverified. Figures in a user's forum post (2,000 a day, 40 a minute) are not
  used. The HTTP helper now logs `x-ratelimit-*` and `retry-after` headers, so the real limits
  can be read from the first successful answers and the rule set below them.
- **Caching:** 30 days per (from place, to place, profile). A→B and B→A are separate entries
  (one-way streets). A leg from a place to itself is zero and sends nothing. "No route" answers
  (codes 2009, 2010) are cached as Tripwise's own `{ noRoute }` record, so the same question is
  not asked again; the caller gets an estimate.
- **Other 4xx (such as this 403): not cached, not retried, and no persistent block.** Unlike
  Nominatim (D29), a refusal here is not a usage-policy warning, and a quota 403 clears the
  next day. **Trade-off:** while the key is refused, each leg would wait for its 3 s slot
  before failing. Phase 3 added a 10-minute pause after a refusal (D44).
- **Configuration:** `ORS_API_KEY` is required when `NODE_ENV=production`. In development a
  missing key logs a warning and every leg is an estimate.
- **Terms (staff post, thread 8079, 12 Oct 2026):** results are licensed CC-BY-SA 4.0. The
  required attribution text is in the Terms of Service at https://account.heigit.org, which
  could not be read (it needs JavaScript). **Unverified until the human reads it.**
- **Tests:** from the recorded 403 only. Parsing a route, cache reuse, "no route" caching and
  header logging stay `it.todo` until real answers are recorded; no answer is made up. Four
  deliberate bugs (swapped lat/lon, key in the URL, caching any 4xx, the old host) each made a
  test fail.

## Phase 3

### D37. Active hours count items and travel, not free time (decided by the human)

- **Choice:** for validator rule 5 (pace), a day's active time is the sum of its items'
  durations plus the travel between them. Gaps with no item, such as a lunch break, are rest.
- **Alternative:** the span from the first start to the last end. Simpler to explain, but a
  relaxed group with a long lunch would be flagged for a day that is not tiring.
- **Trade-off:** a day with items at 08:00 and 21:00 passes even though the group is out for
  13 hours. Rule 4 and the group's own judgement cover that; the rule measures effort.

### D38. The plan states each leg's travel mode (decided by the human)

- **Choice:** every item after a day's first says how the group gets there:
  `"travelFromPrevious": "walking"` or `"driving"`. The development script's file states it
  now; the agent will choose in Phase 4 (it can compare both with `get_travel_time`). A
  first item with a mode, or a later item without one, is refused as invalid input.
- **Alternatives:** automatic by distance (a fixed threshold the group cannot override), or
  always driving (car times for a five-minute walk).

### D39. Members can edit the accepted plan, not superseded ones (decided by the human)

- `PATCH /plan-items/:id` (owner or editor) changes an item's cost estimate or notes on a
  draft, proposed or accepted plan, then re-validates. Superseded versions are history:
  409 `PLAN_READ_ONLY`.
- **Why:** groups learn real costs after they accept a plan, and only the agent creates new
  versions, so freezing the accepted plan would leave nowhere to record them.
- **Consequence:** an edit can give the accepted plan errors (for example over budget). The
  report shows them; flagging the trip for a re-plan is Phase 6.

### D40. Plan storage

- **Times as minutes after midnight** (`start_min`, `end_min`, 0 to 1439), not Postgres
  `TIME`: Prisma maps `TIME` to a JavaScript `Date` on 1 January 1970, which invites
  time-zone mistakes. The API shows `"09:30"`. Times are local at the destination, and an
  item cannot cross midnight. This replaces `start_time` and `end_time` in PLAN.md section 7.
- **Rules in the database:** `place_id` is a required foreign key; at most one `accepted`
  plan per trip (a partial unique index); a cost always has `cost_source = 'user'`, and the
  source is never set without a cost; positions and days start at 1; one leg into and out of
  each item. Prisma does not report the hand-written rules as drift (checked with an empty
  `migrate dev` run).
- **"Ends before it starts" is not a database rule.** It is validator rule 2, so a draft with
  that mistake is saved with a report saying so, and the agent can fix it.
- **Versions:** each new draft takes the next `version_no`. The trip row is locked
  (`SELECT ... FOR UPDATE`) while the number is chosen, so two drafts saved at once get
  different numbers instead of one failing.
- **The report is stored with the plan** (`plans.validation`, with `validatedAt`) and parsed
  through a schema when read. Creating a plan, editing an item and accepting a plan re-run
  the validator; reading a plan does not, so a read never calls a provider.
- **Network calls before transactions:** routing and weather are looked up first, then the
  rows are written in one transaction. No database lock is held while waiting on a service.
- **`created_by_run_id` is deferred to Phase 4**, when the table it points at exists.

### D41. Validator details PLAN.md leaves open

- **Boundaries:** exactly the limit is allowed for distance (60 km), the travel gap (travel
  plus 10 minutes), pace hours and the budget; 60% rain chance already warns. Items that touch
  (one ends at 10:00, the next starts at 10:00) do not overlap, but rule 4 still asks for the
  buffer between them.
- **A zero-length item** (start equals end) is an error under rule 2.
- **Rule 4** compares seconds: 15 minutes 1 second of travel does not fit a 25-minute gap.
  Items out of time order are reported under rule 4; a consecutive pair that overlaps is
  reported once, under rule 2.
- **Rule 6** uses trip days (end − start + 1) × the category budgets, plus the item costs
  members have entered. Unset categories count as 0. With no member budget the rule cannot
  run; warning 5 says so.
- **Weather** is looked up only for trip days with an outdoor item. A failed lookup and a
  missing rain probability give warning 4 with a reason (`service_unavailable`, `no_value`,
  `beyond_horizon`); a day already past gives nothing. After one failure the remaining dates
  are not requested.
- **Messages name items by position** ("day 2, item 3"), never by place name, because place
  names are untrusted map data and the agent will read these reports. Each issue also carries
  item IDs and a stable `rule` code for the interface and the evaluation.
- **Money** is summed in integer minor units (paise), never floats.

### D42. Travel legs are looked up one at a time

- Legs connect consecutive items within a day, never across days. They are requested in
  sequence, not all at once: the routing limiter spaces requests 3 s apart, so a burst would
  queue later legs past the 30 s wait limit and turn them into estimates even when the
  service works. With 12 legs and the current provisional limit (11 gaps of 3 s), saving a
  plan can take about half a minute; the agent runs in the background (Phase 4), so that is
  acceptable.

### D43. No API route creates a plan; costs enter only through PATCH

- PLAN.md section 11 lists no create route: the agent saves drafts in Phase 4. Until then
  `npm run plan:create` (development only; it refuses `NODE_ENV=production`) saves a draft
  from a JSON file through the same `createDraftPlan` the agent will use.
  `npm run plan:places` lists places already stored near the trip, with IDs, without any new
  Nominatim request.
- **The draft input has no cost field.** Costs are set only by members, through
  `PATCH /plan-items/:id`. So "the agent may not supply costs" (PLAN.md section 9) holds by
  construction, not by a check that could be forgotten.
- Unknown place IDs are refused with 422 `UNKNOWN_PLACE` and nothing is saved.
- **Checked by breaking things:** 12 deliberate bugs (four boundaries flipped, the buffer
  dropped, the wrong member's pace, travel left out of active time, the rain threshold, an
  accept that ignores fresh errors, superseded plans made editable, plan routes without the
  membership check) each made at least one test fail.

### D44. Pause openrouteservice after it refuses the key

- After a 401 or 403, the client skips the service for 10 minutes (kind `paused`), so legs
  become estimates at once instead of each waiting for a rate-limit slot first. Cached legs
  are still served. The pause lives in memory: it saves time, it does not enforce a policy,
  so it need not be shared between processes. A 5xx does not start it.

---

## Provider rules applied

All three services' documentation was read on 2026-12-13.

### P1. Nominatim (OpenStreetMap)

Sources: https://operations.osmfoundation.org/policies/nominatim/ (no date shown; "may change
without notice"), https://nominatim.org/release-docs/latest/api/Search/ and `.../api/Output/`
(Nominatim 5.3.3 manual).

| Policy rule                                                                                                       | How Tripwise applies it                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Absolute maximum of 1 request per second, summed over all users of the application                                | Slots at least 1.1 s apart, reserved in Postgres and shared by every process (D29).                                                                           |
| Identify the application with a User-Agent or Referer; stock library User-Agents are refused                      | `Tripwise/<version> (<CONTACT_EMAIL>)`, built by `buildUserAgent` from config                                                                                 |
| Results must be cached; repeating the same query can get a client blocked                                         | `api_cache` for 30 days; places stored once by OSM type and ID                                                                                                |
| Autocomplete / search-as-you-type is forbidden                                                                    | Search only when a user submits or the agent calls the tool                                                                                                   |
| Systematic queries and "downloading all POIs in an area" are forbidden                                            | `search_places` always starts from a specific query and returns at most 8 results. Nothing sweeps a bounding box or loops over categories to list everything. |
| Periodic requests from apps count as bulk geocoding                                                               | No scheduled job calls Nominatim; the forecast job uses coordinates already stored                                                                            |
| Bulk scripts running longer than a day or at regular intervals: 4 requests per minute, single thread, one machine | The evaluation's baseline name lookups (Phase 7) will use a 4-per-minute limit                                                                                |
| Display attribution                                                                                               | Footer: "© OpenStreetMap contributors" linking to https://www.openstreetmap.org/copyright (ODbL)                                                              |
| Apps must be able to switch service on request                                                                    | All calls go through the `PlaceProvider` interface                                                                                                            |
| Do not submit personal data                                                                                       | Queries contain place terms only; the LLM never receives emails or names                                                                                      |
| Code generated by LLMs must follow the policy; an LLM suggesting the service must point the user to it            | Policy link and restrictions given to the human on 2026-12-13; recorded here                                                                                  |
| Access can be withdrawn                                                                                           | On 403 or 429: stop calling, surface the error, tell the human. No retry loop.                                                                                |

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
- **Base URL changed:** `https://api.heigit.org/openrouteservice`; `api.openrouteservice.org`
  was removed on 2026-11-24 (D36). Key sent as a raw `Authorization` header, taken from the
  official JavaScript client's code; not yet confirmed by a successful request.
- Profiles: `driving-car` is confirmed by the client README; `foot-walking` is not yet
  confirmed by a successful request.
- Request: `POST /v2/directions/{profile}` (under the base URL) with
  `{"coordinates": [[lon, lat], [lon, lat]]}`.
  Response: `routes[0].summary.duration` (seconds) and `.distance` (metres).
- Documented errors: 400, 404, 405, 413, 500, 503; internal codes 2009 (no route) and 2010
  (point not found). No 429 is documented, so the client treats 401, 403 and 429 as
  "quota or key problem: fall back to an estimate". A user report (thread 8068) shows quota
  exhaustion also arriving as `403 {"error":"Quota exceeded"}`.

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

- openrouteservice (D36): the key in `.env` is refused with 403. Check the key and plan at
  https://account.heigit.org, or contact HeiGIT support. Also read the Directions quotas (per
  day and per minute) and the attribution text from the Terms of Service.
- Your experience level (PLAN.md section 2).
- An empty GitHub repository, so CI can run.
- Breached-password checking (D16) and revocable sessions (D17) are deliberate v1 gaps.
