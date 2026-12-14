import { describe, expect, it } from 'vitest';
import { placeTypeLabel } from './labels.ts';

describe('placeTypeLabel (D74)', () => {
  it("turns Nominatim's address types into plain words", () => {
    expect(placeTypeLabel('city')).toBe('city');
    expect(placeTypeLabel('town')).toBe('town');
    expect(placeTypeLabel('state_district')).toBe('district');
    expect(placeTypeLabel('county')).toBe('administrative area');
    expect(placeTypeLabel('city_district')).toBe('part of a city');
  });

  it('gives no word for a type it does not know, or none at all', () => {
    expect(placeTypeLabel('isolated_dwelling')).toBeNull();
    expect(placeTypeLabel(null)).toBeNull();
  });

  it('finds nothing for names an object would inherit (the type is map data)', () => {
    expect(placeTypeLabel('constructor')).toBeNull();
    expect(placeTypeLabel('toString')).toBeNull();
    expect(placeTypeLabel('__proto__')).toBeNull();
  });
});
