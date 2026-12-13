import { z } from 'zod';
import type { GeocodeCandidate } from './places.ts';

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
});

export type NominatimResult = z.infer<typeof nominatimResultSchema>;

const OSM_TYPE_LETTER = { node: 'N', way: 'W', relation: 'R' } as const;

export function toGeocodeCandidate(result: NominatimResult): GeocodeCandidate {
  const [south, north, west, east] = result.boundingbox.map(Number) as [
    number,
    number,
    number,
    number,
  ];
  return {
    ref: `nominatim:${OSM_TYPE_LETTER[result.osm_type]}${result.osm_id}`,
    name: result.name || result.display_name.split(',')[0] || result.display_name,
    displayName: result.display_name,
    kind: `${result.category}:${result.type}`,
    lat: Number(result.lat),
    lon: Number(result.lon),
    bbox: { south, west, north, east },
  };
}
