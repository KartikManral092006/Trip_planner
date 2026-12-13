/*
 * The place provider interface. Application code depends on this, never on a specific
 * service, so the provider can be swapped (Nominatim's policy requires that apps can
 * switch service on request).
 */

export interface BoundingBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface GeocodeCandidate {
  /** Stable reference to the source object, e.g. "nominatim:R357794". */
  ref: string;
  name: string;
  displayName: string;
  /** OSM category and type, e.g. "place:city". */
  kind: string;
  lat: number;
  lon: number;
  bbox: BoundingBox;
}

export interface PlaceProvider {
  /** Look up a destination by name. Returns every match, best first; [] when none. */
  geocode(query: string): Promise<GeocodeCandidate[]>;
}
