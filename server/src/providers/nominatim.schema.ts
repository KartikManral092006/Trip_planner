import { z } from 'zod';
import type { GeocodeCandidate, PlaceResult } from './places.ts';

/*
 * Shape of a Nominatim `format=jsonv2` search result, as observed in the Phase 0 data
 * spike (docs/DATA_SPIKE.md): lat, lon and boundingbox are strings; boundingbox order is
 * [minLat, maxLat, minLon, maxLon]. If Nominatim changes the shape, parsing fails loudly.
 */
export const nominatimResultSchema = z.looseObject({
  osm_type: z.enum(['node', 'way', 'relation']),
  osm_id: z.number().int(),
  lat: z.string(),
  lon: z.string(),
  category: z.string(),
  type: z.string(),
  name: z.string(),
  display_name: z.string(),
  boundingbox: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  // Only with namedetails=1: every name the object has, keyed by OSM tag ("name",
  // "name:en", "name:ja", ...). Older recordings do not have it.
  namedetails: z.record(z.string(), z.string()).nullish(),
  // The kind of place in Nominatim's address words ("city", "state_district"). Every
  // recorded answer has it, but the Output docs page does not list it (D74), so it is
  // optional.
  addresstype: z.string().nullish(),
});

export const nominatimResultsSchema = z.array(nominatimResultSchema);

export type NominatimResult = z.infer<typeof nominatimResultSchema>;

const OSM_TYPE_LETTER = { node: 'N', way: 'W', relation: 'R' } as const;

/** "N542886858": OSM type letter and ID, stable across Nominatim updates (place_id is not). */
export const osmRef = (result: NominatimResult) =>
  `${OSM_TYPE_LETTER[result.osm_type]}${result.osm_id}`;

/** The display name's first part, for objects that have no name tag. */
const fallbackName = (result: NominatimResult) =>
  result.display_name.split(',')[0]?.trim() || result.display_name;

export function toGeocodeCandidate(result: NominatimResult): GeocodeCandidate {
  const [south, north, west, east] = result.boundingbox.map(Number) as [
    number,
    number,
    number,
    number,
  ];
  return {
    ref: `nominatim:${osmRef(result)}`,
    name: result.name || fallbackName(result),
    displayName: result.display_name,
    kind: `${result.category}:${result.type}`,
    // Without addresstype, a place tag's own type ("place:town") still says what it is;
    // a boundary's ("administrative") does not.
    placeType: result.addresstype ?? (result.category === 'place' ? result.type : null),
    lat: Number(result.lat),
    lon: Number(result.lon),
    bbox: { south, west, north, east },
  };
}

export function toPlaceResult(result: NominatimResult, fetchedAt: Date): PlaceResult {
  const name = result.name || fallbackName(result);
  // `name` comes back in English when the map has an English name (we ask for English);
  // the plain "name" tag holds the local name, which may be in another script.
  const local = result.namedetails?.name?.trim();
  return {
    provider: 'nominatim',
    providerRef: osmRef(result),
    name,
    localName: local && local !== name ? local : null,
    category: `${result.category}:${result.type}`,
    lat: Number(result.lat),
    lon: Number(result.lon),
    address: result.display_name,
    raw: result,
    fetchedAt,
  };
}
