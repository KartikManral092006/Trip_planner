import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { nominatimResultSchema, toGeocodeCandidate } from './nominatim.schema.ts';
import type { GeocodeCandidate, PlaceProvider } from './places.ts';

/*
 * A place provider that answers from real Nominatim responses recorded in the Phase 0
 * data spike, without any network access. Used by tests, and as the stand-in until the
 * live Nominatim client arrives in Phase 2. It knows only Jaipur, Rishikesh and Kyoto.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (each record keeps its `licence` field).
 */

const recordingsSchema = z.record(z.string(), z.array(nominatimResultSchema));

const DEFAULT_RECORDINGS = new URL('./recorded/nominatim-geocode.json', import.meta.url);

/** "  Kyoto " and "kyoto" are the same query. */
export function normaliseQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function createRecordedPlaceProvider(file: URL = DEFAULT_RECORDINGS): PlaceProvider {
  const recordings = recordingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  return {
    geocode(query: string): Promise<GeocodeCandidate[]> {
      const results = recordings[normaliseQuery(query)] ?? [];
      return Promise.resolve(results.map(toGeocodeCandidate));
    },
  };
}
