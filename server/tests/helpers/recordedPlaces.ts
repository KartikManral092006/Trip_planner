import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  nominatimResultsSchema,
  toGeocodeCandidate,
  toPlaceResult,
} from '../../src/providers/nominatim.schema.ts';
import { NON_VISITABLE_CATEGORIES } from '../../src/providers/places.nominatim.ts';
import { normaliseQuery, type PlaceProvider } from '../../src/providers/places.ts';

/*
 * A place provider that answers from real Nominatim responses recorded in
 * tests/fixtures/nominatim, without any network access. API tests use it so they never
 * call a live service (PLAN.md rule 8). The live client itself is tested in
 * tests/unit/nominatim.test.ts against the same recordings.
 *
 * Geocoding knows Jaipur, Rishikesh and Kyoto (recorded in the Phase 0 data spike).
 * Searches know the recorded names and categories below and ignore the box.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (each record keeps its `licence` field).
 */

const FIXTURES = new URL('../fixtures/nominatim/', import.meta.url);

export function readFixture(file: URL): { request?: unknown; response: unknown } {
  return JSON.parse(readFileSync(file, 'utf8')) as { request?: unknown; response: unknown };
}

const geocodeRecordings = z
  .record(z.string(), nominatimResultsSchema)
  .parse(JSON.parse(readFileSync(new URL('geocode.json', FIXTURES), 'utf8')));

/** Search key ("name:kinkaku-ji" or "category:museum") → recorded fixture file. */
const SEARCH_FIXTURES: Record<string, string> = {
  'name:kinkaku-ji': 'search-kyoto-kinkaku-ji.json',
  'category:museum': 'search-kyoto-museum.json',
  'name:laxman jhula': 'search-rishikesh-laxman-jhula.json',
  'category:waterfall': 'search-rishikesh-waterfall-search-box.json',
};

/** When the recordings were fetched does not matter to the tests; a fixed time keeps them stable. */
export const RECORDED_AT = new Date('2026-12-13T10:11:00.000Z');

export function createRecordedPlaceProvider(): PlaceProvider {
  return {
    geocode(query) {
      const results = geocodeRecordings[normaliseQuery(query)] ?? [];
      return Promise.resolve(results.map(toGeocodeCandidate));
    },
    search(search) {
      const key =
        search.category === undefined
          ? `name:${normaliseQuery(search.name)}`
          : `category:${search.category}`;
      const file = SEARCH_FIXTURES[key];
      if (!file) return Promise.resolve([]);
      const results = nominatimResultsSchema.parse(readFixture(new URL(file, FIXTURES)).response);
      return Promise.resolve(
        results
          .filter((result) => !NON_VISITABLE_CATEGORIES.has(result.category))
          .map((result) => toPlaceResult(result, RECORDED_AT)),
      );
    },
  };
}
