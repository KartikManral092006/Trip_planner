# Data spike (Phase 0)

Run on 2026-12-13 to answer PLAN.md section 10: is OpenStreetMap place coverage good enough,
which query styles work, and what the responses look like.

Map data © OpenStreetMap contributors, ODbL. Weather data by
[Open-Meteo.com](https://open-meteo.com/).

> **Checkpoint decision (human, 2026-12-13):** coverage is good enough to build on for all
> three destinations. Rishikesh stays as the sparse-data destination.
>
> **Proposals decided (human, 2026-12-13, Phase 2 planning):** 1, 2, 3, 4 and 6 adopted;
> 5 belongs to Phase 7. What the Phase 2 live checks found is at the end of this report.

## Method

- **Destinations:** Jaipur (large Indian city), Rishikesh (small Indian town), Kyoto (outside
  India; many local names in Japanese script). Claude chose them at the human's request.
- **Script:** `server/scripts/spike/dataSpike.ts`. To reproduce, run from `server/`:
  `npm run spike -- "Jaipur" "Rishikesh" "Kyoto"`. Responses are cached in
  `server/scripts/spike/cache/` (gitignored), so a re-run sends nothing already asked.
- **Requests sent:** 45 to Nominatim and 4 to Open-Meteo, in two rounds. Within a run they were
  at least 2 s apart; between runs there was a 3 s pause. There were no errors, no 403/429
  responses and no retries.
- **Searches:** restricted to the destination's bounding box (`viewbox` + `bounded=1`) with
  `limit=20`. **A count of 20 means "20 or more".**
- **openrouteservice: not tested yet.** `ORS_API_KEY` is not set. See the last section.

## Round 1: plain keywords

| Query                               | Jaipur                                  | Rishikesh                    | Kyoto                                                   |
| ----------------------------------- | --------------------------------------- | ---------------------------- | ------------------------------------------------------- |
| `museum`                            | 14                                      | 2                            | 19                                                      |
| `[museum]`                          | 14                                      | 2                            | 16                                                      |
| `temple`                            | 2, both places literally named "Temple" | 1, a building named "Temple" | **0**                                                   |
| `fort`                              | 1, **a hotel named "Fort"**             | 0                            | 4: one ruin, three bicycle-rental points named "J'fort" |
| `market`                            | 0                                       | 0                            | 0                                                       |
| `restaurant`                        | 20                                      | 20                           | 20                                                      |
| `cafe`                              | 20                                      | 20                           | 20                                                      |
| `museum in <city>`, no bounding box | 14                                      | 2                            | 20                                                      |

## Round 2: landmark names and category phrases

| Destination       | Query                                                                            | Result                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jaipur            | `Nahargarh Fort`                                                                 | 1: the fort (`tourism=attraction`)                                                                                                                                              |
| Jaipur            | `Amber Fort`                                                                     | 3: the fort (`historic=castle`), **its ticket office** and **a viewpoint**, all named "Amber Fort"                                                                              |
| Jaipur            | `Hawa Mahal`                                                                     | 1: correct                                                                                                                                                                      |
| Jaipur            | `[castle]`                                                                       | 2: City Palace, and a Jain temple tagged as a castle                                                                                                                            |
| Jaipur            | `[attraction]`                                                                   | 20: Jantar Mantar, Nahargarh Fort, Jaigarh Fort (spelled "Jaighar Fort"), Hawa Mahal, Lake Palace, plus noise: a pottery studio, a hotel with a Japanese name, an elephant ride |
| Rishikesh         | `Triveni Ghat`                                                                   | 1: tagged **`man_made=pier`**                                                                                                                                                   |
| Rishikesh         | `Laxman Jhula`                                                                   | 5: a neighbourhood and four road segments                                                                                                                                       |
| Rishikesh         | `[attraction]`                                                                   | 6: three entries named "Aarti", Beatles Ashram sites, Meditation Beach                                                                                                          |
| Rishikesh         | `[place of worship]`                                                             | 20: ashrams and temples; some have no name                                                                                                                                      |
| Kyoto             | `Kinkaku-ji`                                                                     | 1: correct                                                                                                                                                                      |
| Kyoto             | `Fushimi Inari`                                                                  | 2: **a railway station and stop**; the shrine itself was not returned                                                                                                           |
| Kyoto             | `[place of worship]`                                                             | 20: major temples with English names (Nishi-Hongan-ji, Kinkaku-ji), many others in Japanese only                                                                                |
| Kyoto             | `[attraction]`                                                                   | 20: mostly Japanese-only names; one event listed three times                                                                                                                    |
| (no bounding box) | `Nahargarh Fort in Jaipur` / `Triveni Ghat in Rishikesh` / `Kinkaku-ji in Kyoto` | 1 / 1 / **0**                                                                                                                                                                   |

## Findings

### Query styles

1. **Plain keywords match names, not categories.** `temple` found places named "Temple", and
   `fort` found a hotel named "Fort". Kyoto returned 0 temples because its temples are named
   "…-ji" in English. Do not use plain keywords to search by category.
2. **Bracketed category phrases filter by OSM tag and work:** `[attraction]`,
   `[place of worship]`, `[museum]`, `[castle]`. They depend on how local mappers tagged a
   place: Jaipur's forts are tagged `tourism=attraction`, so `[castle]` missed them and
   `[attraction]` found them.
3. **Searching by a landmark's name works for well-known places, with four failure modes:**
   - sibling objects sharing the name (Amber Fort's ticket office and viewpoint)
   - unexpected tags (Triveni Ghat as a pier)
   - roads or neighbourhoods named after the landmark (Laxman Jhula)
   - partial names matching something else (Fushimi Inari → railway station)
4. **"X in City" without a bounding box is unreliable.** It failed for Kinkaku-ji, which the
   bounded name search found. Bounded searches are also what keeps results inside the
   destination.

### Data quality

- **Food is well covered everywhere:** restaurants and cafes reached the 20 cap in all three
  destinations.
- **Rishikesh is thin for sights:** 2 museums and 6 attractions. Its typical sights are tagged
  inconsistently (a ghat as a pier, a bridge as road segments). Places of worship are well
  covered.
- **Opening hours are rare.** Results with `opening_hours`: restaurants 4/20 (Jaipur), 1/20
  (Rishikesh), 7/20 (Kyoto); Rishikesh places of worship 0/20. This confirms opening hours as a
  v1 non-goal.
- **Duplicates and noise:** two separate objects for one museum ("amrapali museum" and
  "Amrapali Museum"), chain branches with identical names, misspellings ("hanuman rastorent"),
  a few unnamed results, and one Kyoto event listed three times.
- **Local-script names:** with `Accept-Language: en`, a place without an English name is
  returned in Japanese.

### Geocoding the destination

| Destination | Result                    | Bounding box | Other matches                                       |
| ----------- | ------------------------- | ------------ | --------------------------------------------------- |
| Jaipur      | `place:city`              | 32 × 36 km   | 2 (Jaipur district; Jaipur in Purulia, West Bengal) |
| Rishikesh   | `place:town`              | **8 × 9 km** | 1                                                   |
| Kyoto       | `boundary:administrative` | 29 × 50 km   | 0                                                   |

- Ambiguous names occur, so PLAN.md's "return the matches and let the user choose" is needed.
- **Untested risk:** Rishikesh's box is small. Places just outside the town boundary would be
  excluded by a bounded search. Phase 2 should test this with a known nearby place.

### Open-Meteo

- All three forecasts returned HTTP 200 with 16 days.
- Requesting a date beyond the horizon returns **HTTP 400**:
  `{"error":true,"reason":"Parameter 'start_date' is out of allowed range from 2026-09-11 to 2026-12-28"}`.
  The allowed window is from 93 days in the past to today + 15 days. The client can map this
  400 to "forecast not available yet".

## Typical response shapes

Nominatim `jsonv2` search result (trimmed; real data for Hawa Mahal). All 49 responses matched
the expected shape. `lat`, `lon` and `boundingbox` are strings; `place_id` and `osm_id` are
numbers.

```json
{
  "place_id": 247637533,
  "osm_type": "node",
  "osm_id": 542886858,
  "lat": "26.9239320",
  "lon": "75.8268652",
  "category": "tourism",
  "type": "attraction",
  "place_rank": 30,
  "importance": 0.36615672375168384,
  "addresstype": "tourism",
  "name": "Hawa Mahal",
  "display_name": "Hawa Mahal, Amer Road, Ramganj, Jaipur, … , Rajasthan, 302001, India",
  "boundingbox": ["26.9238820", "26.9239820", "75.8268152", "75.8269152"],
  "extratags": { "fee": "yes", "access": "yes", "historic": "monument", "wikidata": "Q836531" }
}
```

Open-Meteo daily forecast (Kyoto, first 3 of 16 days; top-level keys also include `latitude`,
`longitude`, `elevation`, `utc_offset_seconds`, `timezone_abbreviation`, `generationtime_ms`):

```json
{
  "timezone": "Asia/Tokyo",
  "daily_units": {
    "time": "iso8601",
    "precipitation_probability_max": "%",
    "precipitation_sum": "mm",
    "temperature_2m_max": "°C"
  },
  "daily": {
    "time": ["2026-12-13", "2026-12-14", "2026-12-15"],
    "precipitation_probability_max": [97, 100, 2],
    "precipitation_sum": [2.6, 19, 0],
    "temperature_2m_max": [12.6, 12.4, 9.9]
  }
}
```

## Proposals for later phases (for the human to approve)

1. **`search_places` takes a `category` from a fixed list, and/or a `name`.** Each category maps
   to a bracketed phrase (`attraction → [attraction]`, `place_of_worship → [place of worship]`,
   and so on). The agent never sends plain keywords as category searches. (Phase 2 / 4)
2. **Always search inside the bounding box**; never use unbounded "X in City" queries.
3. **Return `category:type` with every result**, and by default drop results that are not
   places to visit (`highway`, `place`, `boundary`), so the agent can tell a fort from its
   ticket office.
4. **Test a minimum search-box size** for small towns such as Rishikesh (see the untested risk
   above).
5. **Phase 7 baseline scoring:** matching plain-LLM place names has all four failure modes
   above. Matching should prefer visitable categories, and the human's spot-check of 30 places
   is essential.
6. **Names:** show local-script names as returned; test `namedetails=1` in Phase 2 to also show
   an English name when one exists.

## Coverage verdict (Claude's reading; the decision is the human's)

- **Jaipur:** adequate. Major sights are found through `[attraction]` and by name; museums
  and food are well covered.
- **Kyoto:** adequate counts. Many names are in Japanese only; temples come through
  `[place of worship]`.
- **Rishikesh:** workable but thin. Food and places of worship are good; museums and attractions
  are sparse and tagged inconsistently. It could serve as the evaluation's "sparse data"
  destination, or be swapped.

If coverage is judged too thin, the main alternative is the Overpass API, which queries OSM by
tag inside an area. It has its own usage policy, which must be read first.

## Not yet tested: openrouteservice

This needs `ORS_API_KEY` in `.env`. A re-run then sends only the route requests (everything
else is cached) and checks the base URL, the `Authorization` header, the `driving-car` and
`foot-walking` profile names, and any rate-limit response headers.

## Follow-up in Phase 2 (2026-12-13)

Recorded through the live client with `npm run fixtures:record`; details in DECISIONS.md D30.

- **Minimum search box (proposal 4):** `[waterfall]` in Rishikesh's town box found 0 places;
  in a 20 × 20 km box around the same centre it found 4, all outside the town box.
- **English names (proposal 6):** with `accept-language=en`, `name` is English when one
  exists ("Kinkaku-ji") and `namedetails` gives the local name ("金閣寺").
- **Non-visitable filter (proposal 3):** "Laxman Jhula" returned only a neighbourhood and
  four road segments, so a search for it now returns nothing.
- **Name with no match:** "Neelkanth Mahadev Temple" returned no results in either box.
- **openrouteservice (D36):** with `ORS_API_KEY` set, the old host `api.openrouteservice.org`
  answered 410 (it was removed on 2026-11-24). The new host `api.heigit.org` answered every
  request with `403 {"error":"Access to this API has been disallowed"}`. No route has been
  recorded yet, so the base URL is known but the header format, the `foot-walking` profile and
  the rate-limit headers are still unchecked.
