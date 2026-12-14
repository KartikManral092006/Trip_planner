import { z } from 'zod';

/*
 * The place IDs the model sees: short, readable references made from each place's name,
 * such as "city-palace" or "albert-hall-museum", in place of database UUIDs (D61).
 *
 * Why: in run 6, 4 of 12 saved items had a note naming one place and a place ID pointing at
 * another. Places stored by one search get UUIDv7s created in the same millisecond or two,
 * so they differ in one or two hex digits ("01a27335-19ee-…" and "01a27335-19ef-…"), and the
 * model copied the wrong one. A reference that spells the place's name carries what the
 * model means, and a mix-up would have to name the wrong place outright.
 *
 * The references live for one run, in memory: each run starts with an empty list, and only
 * places a tool has shown the model in this run (search results, the current plan) have one.
 * Tools turn them back into UUIDs before anything reaches a service, so plans and legs
 * still store real place IDs (PLAN.md section 9: a plan may use only stored places).
 */

/** The longest reference made from a name, before any "-2" that keeps it unique. */
export const PLACE_REF_MAX_BASE = 32;

/**
 * A place reference as the model sends it. Its form is not checked: a value this run never
 * handed out is refused as an unknown place, which tells the model what to do instead.
 */
export const placeRefSchema = z.string().trim().min(1).max(60);

/** The refusal for a placeId this run never handed out, a UUID included. */
export const UNKNOWN_PLACE_MESSAGE =
  'Unknown placeId. Use only the placeId values that search_places or the current plan gave you in this run.';

/** Lowercase ASCII words joined by "-", whole words only, at most `max` characters. */
function slug(text: string, max: number): string {
  const words = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '') // accents: "Café" becomes "cafe"
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  let joined = '';
  for (const word of words) {
    const next = joined === '' ? word : `${joined}-${word}`;
    if (next.length > max) break;
    joined = next;
  }
  // A first word longer than the limit is cut rather than dropped.
  return joined === '' && words[0] ? words[0].slice(0, max) : joined;
}

/**
 * The reference a place's name gives, before it is made unique. A name with no Latin letters
 * or digits (泉屋博古館) falls back to the kind of place ("museum"), then to "place".
 */
export function placeRefBase(place: { name: string; category: string }): string {
  return (
    slug(place.name, PLACE_REF_MAX_BASE) ||
    slug(place.category.split(':').at(-1) ?? '', PLACE_REF_MAX_BASE) ||
    'place'
  );
}

export interface PlaceRefs {
  /** The place's reference in this run, made the first time the place is shown. */
  refFor(place: { id: string; name: string; category: string }): string;
  /** The place ID behind a reference, or undefined if this run never handed it out. */
  placeIdFor(ref: string): string | undefined;
}

export function createPlaceRefs(): PlaceRefs {
  const refByPlace = new Map<string, string>();
  const placeByRef = new Map<string, string>();
  return {
    refFor(place) {
      const known = refByPlace.get(place.id);
      if (known !== undefined) return known;
      const base = placeRefBase(place);
      let ref = base;
      // Two places with the same name (OpenStreetMap often has duplicates) get -2, -3, ...
      for (let n = 2; placeByRef.has(ref); n += 1) ref = `${base}-${n}`;
      refByPlace.set(place.id, ref);
      placeByRef.set(ref, place.id);
      return ref;
    },
    placeIdFor: (ref) => placeByRef.get(ref),
  };
}
