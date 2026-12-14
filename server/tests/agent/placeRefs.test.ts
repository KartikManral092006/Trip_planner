import { describe, expect, it } from 'vitest';
import { createPlaceRefs, PLACE_REF_MAX_BASE, placeRefBase } from '../../src/agent/placeRefs.ts';

/*
 * The short place IDs the model sees (D61). Expected values are worked out by hand from the
 * rules: lowercase ASCII words joined by "-", whole words up to 32 characters, accents
 * dropped, the kind of place when the name has no Latin letters, "-2" for a repeat.
 */

const museum = (id: string, name: string) => ({ id, name, category: 'tourism:museum' });

describe('placeRefBase', () => {
  it.each([
    ['City Palace', 'city-palace'],
    ['S R C Museum of indology', 's-r-c-museum-of-indology'],
    ['SUE SARASA MUSEUM of ART', 'sue-sarasa-museum-of-art'],
    ['Pump House Museum & Cafe', 'pump-house-museum-cafe'],
    ['Café Nüé', 'cafe-nue'],
    ['Jal Mahal (जल महल)', 'jal-mahal'],
    ['Museum 2', 'museum-2'],
    // 6 + 1 + 7 + 1 + 10 + 1 + 6 = 32 characters: exactly the limit, kept whole.
    ['Maggie rooftop restaurant , Jaipur', 'maggie-rooftop-restaurant-jaipur'],
    // 28 characters, and "-restaurant" would make 39: whole words only.
    ['Rajasthan Craft Plaza Family Restaurant', 'rajasthan-craft-plaza-family'],
    // A first word of 34 letters is cut to 32 rather than dropped.
    ['Supercalifragilisticexpialidocious Hall', 'supercalifragilisticexpialidocio'],
  ])('%s → %s', (name, expected) => {
    expect(placeRefBase({ name, category: 'tourism:attraction' })).toBe(expected);
    expect(expected.length).toBeLessThanOrEqual(PLACE_REF_MAX_BASE);
  });

  it('uses the kind of place when the name has no Latin letters or digits, then "place"', () => {
    expect(placeRefBase({ name: '泉屋博古館', category: 'tourism:museum' })).toBe('museum');
    expect(placeRefBase({ name: '京エコロジーセンター', category: 'tourism:' })).toBe('place');
  });
});

describe('createPlaceRefs', () => {
  it('gives the eight museums of run 6 IDs that share no long prefix', () => {
    // Run 6's search stored these within milliseconds: their UUIDs differ in 1 or 2 digits.
    const found = [
      museum('01a27335-19e3-7531-acf7-5b1f8fc5c15a', 'Albert Hall Museum'),
      museum('01a27335-19e7-743e-b70f-23b73bae0f75', 'Pump House Museum & Cafe'),
      museum('01a27335-19ea-72e3-8942-9353bd867a45', 'amrapali museum'),
      museum('01a27335-19ec-7309-9223-2c917e5d3db5', 'Amrapali Museum'),
      museum('01a27335-19ed-750e-95ce-b9daf291ca6e', 'Turban museum'),
      museum('01a27335-19ee-759a-ac03-ec84340c31b3', 'Alice Garg Seashell Museum'),
      museum('01a27335-19ef-70b9-8d29-f6d5d89819b0', 'S R C Museum of indology'),
      museum('01a27335-19f1-730e-88b5-52a73690b541', 'Anokhi Museum'),
    ];
    const refs = createPlaceRefs();
    expect(found.map((place) => refs.refFor(place))).toEqual([
      'albert-hall-museum',
      'pump-house-museum-cafe',
      'amrapali-museum',
      'amrapali-museum-2',
      'turban-museum',
      'alice-garg-seashell-museum',
      's-r-c-museum-of-indology',
      'anokhi-museum',
    ]);
    for (const place of found) expect(refs.placeIdFor(refs.refFor(place))).toBe(place.id);
  });

  it('gives a place the same ID every time it is shown', () => {
    const refs = createPlaceRefs();
    const palace = { id: 'p1', name: 'City Palace', category: 'historic:castle' };
    expect(refs.refFor(palace)).toBe('city-palace');
    expect(refs.refFor({ ...palace, name: 'Renamed' })).toBe('city-palace');
  });

  it('keeps IDs unique even when a name already ends in a number', () => {
    const refs = createPlaceRefs();
    expect(refs.refFor(museum('a', 'Amrapali Museum 2'))).toBe('amrapali-museum-2');
    expect(refs.refFor(museum('b', 'Amrapali Museum'))).toBe('amrapali-museum');
    expect(refs.refFor(museum('c', 'amrapali museum'))).toBe('amrapali-museum-3');
    expect(refs.refFor(museum('d', 'Amrapali  Museum--2'))).toBe('amrapali-museum-2-2');
    expect(['a', 'b', 'c', 'd'].map((id) => refs.refFor(museum(id, '')))).toEqual([
      'amrapali-museum-2',
      'amrapali-museum',
      'amrapali-museum-3',
      'amrapali-museum-2-2',
    ]);
  });

  it('knows only the IDs it handed out, in this run only', () => {
    const refs = createPlaceRefs();
    const id = '01a27308-d553-7172-a8f7-6b0f3291e867';
    refs.refFor({ id, name: 'City Palace', category: 'historic:castle' });
    expect(refs.placeIdFor('city-palace')).toBe(id);
    expect(refs.placeIdFor('city-palace-2')).toBeUndefined();
    expect(refs.placeIdFor(id)).toBeUndefined();
    expect(createPlaceRefs().placeIdFor('city-palace')).toBeUndefined();
  });
});
