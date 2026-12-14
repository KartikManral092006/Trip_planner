import { describe, expect, it } from 'vitest';
import { nominatimResultSchema, toGeocodeCandidate } from '../../src/providers/nominatim.schema.ts';
import { normaliseQuery } from '../../src/providers/places.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';

describe('recorded place provider', () => {
  const provider = createRecordedPlaceProvider();

  it('normalises queries', () => {
    expect(normaliseQuery('  New   Delhi ')).toBe('new delhi');
  });

  it('returns the recorded candidates for the three test destinations', async () => {
    expect((await provider.geocode('Kyoto')).map((c) => c.ref)).toEqual(['nominatim:R357794']);
    expect(await provider.geocode(' JAIPUR ')).toHaveLength(3);
    expect(await provider.geocode('rishikesh')).toHaveLength(2);
  });

  it('returns no candidates for anything else, without network access', async () => {
    expect(await provider.geocode('Paris')).toEqual([]);
  });
});

describe('toGeocodeCandidate', () => {
  const result = nominatimResultSchema.parse({
    osm_type: 'node',
    osm_id: 315734346,
    lat: '26.9154576',
    lon: '75.8189817',
    category: 'place',
    type: 'city',
    name: 'Jaipur',
    display_name: 'Jaipur, Jaipur Tehsil, Jaipur District, Rajasthan, India',
    boundingbox: ['26.7554576', '27.0754576', '75.6589817', '75.9789817'],
    licence: 'Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright',
  });

  it('builds a stable ref and maps the [minLat, maxLat, minLon, maxLon] box', () => {
    expect(toGeocodeCandidate(result)).toEqual({
      ref: 'nominatim:N315734346',
      name: 'Jaipur',
      displayName: 'Jaipur, Jaipur Tehsil, Jaipur District, Rajasthan, India',
      kind: 'place:city',
      placeType: 'city',
      lat: 26.9154576,
      lon: 75.8189817,
      bbox: { south: 26.7554576, north: 27.0754576, west: 75.6589817, east: 75.9789817 },
    });
  });

  describe('placeType (D74)', () => {
    const district = {
      ...result,
      category: 'boundary',
      type: 'administrative',
      display_name: 'Jaipur, Rajasthan, India',
    };

    it("prefers Nominatim's addresstype, which also names boundaries", () => {
      expect(toGeocodeCandidate({ ...district, addresstype: 'state_district' }).placeType).toBe(
        'state_district',
      );
      expect(toGeocodeCandidate({ ...result, addresstype: 'town' }).placeType).toBe('town');
    });

    it("falls back to a place tag's own type when addresstype is missing", () => {
      expect(toGeocodeCandidate(result).placeType).toBe('city');
      expect(toGeocodeCandidate({ ...result, addresstype: null }).placeType).toBe('city');
    });

    it('is null when neither says what the place is', () => {
      expect(toGeocodeCandidate(district).placeType).toBeNull();
    });
  });

  it('falls back to the first part of display_name when name is empty', () => {
    expect(toGeocodeCandidate({ ...result, name: '' }).name).toBe('Jaipur');
  });

  it('rejects a result whose shape has changed', () => {
    expect(nominatimResultSchema.safeParse({ ...result, boundingbox: [1, 2, 3, 4] }).success).toBe(
      false,
    );
  });
});
