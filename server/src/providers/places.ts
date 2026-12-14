import type { BoundingBox } from '../domain/geo.ts';

/*
 * The place provider interface. Application code depends on this, never on a specific
 * service, so the provider can be swapped (Nominatim's policy requires that apps can
 * switch service on request).
 */

export type { BoundingBox };

export interface GeocodeCandidate {
  /** Stable reference to the source object, e.g. "nominatim:R357794". */
  ref: string;
  name: string;
  displayName: string;
  /** OSM category and type, e.g. "place:city". */
  kind: string;
  /**
   * What kind of place it is, in Nominatim's address words: "city", "town",
   * "state_district", "county"... Null when the answer does not say (D74).
   */
  placeType: string | null;
  lat: number;
  lon: number;
  bbox: BoundingBox;
}

/**
 * What a place search can ask for. Searching by plain keyword matches names, not
 * categories (the data spike found a hotel for "fort"), so categories come from this
 * fixed list and each provider maps them to its own query (data spike proposal 1).
 */
export const PLACE_CATEGORIES = [
  'attraction',
  'museum',
  'place_of_worship',
  'castle',
  'monument',
  'memorial',
  'ruins',
  'viewpoint',
  'park',
  'garden',
  'nature_reserve',
  'beach',
  'waterfall',
  'zoo',
  'theme_park',
  'restaurant',
  'cafe',
  'fast_food',
  'bar',
  'marketplace',
  'mall',
] as const;

export type PlaceCategory = (typeof PLACE_CATEGORIES)[number];

/** Either a name ("Hawa Mahal") or a category, inside a box. Never both. */
export type PlaceSearch = { box: BoundingBox } & (
  { name: string; category?: never } | { category: PlaceCategory; name?: never }
);

export interface PlaceResult {
  provider: string;
  /** The provider's own stable ID, e.g. "N542886858". */
  providerRef: string;
  name: string;
  /** The name in the local language or script, when it differs from `name`. */
  localName: string | null;
  /** Provider category and type, e.g. "tourism:attraction". */
  category: string;
  lat: number;
  lon: number;
  address: string;
  /** The provider's full record, kept for later analysis. */
  raw: unknown;
  /** When the provider sent this data (earlier than now if it came from the cache). */
  fetchedAt: Date;
}

export interface PlaceProvider {
  /** Look up a destination by name. Returns every match, best first; [] when none. */
  geocode(query: string): Promise<GeocodeCandidate[]>;
  /** Places to visit inside the box, best first; [] when none. */
  search(search: PlaceSearch): Promise<PlaceResult[]>;
}

/** "  Kyoto " and "kyoto" are the same query, and get one cache entry. */
export function normaliseQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}
