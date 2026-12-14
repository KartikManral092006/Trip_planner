import type { BudgetCategory, Interest, InviteRole, Pace } from '../api/group.ts';
import type { MemberRole } from '../api/trips.ts';

/** Words people see for the API's values. */

export const INTEREST_LABELS: Record<Interest, string> = {
  history: 'History',
  museums_art: 'Museums and art',
  food: 'Food',
  nature: 'Nature',
  spiritual: 'Spiritual places',
  shopping: 'Shopping',
  nightlife: 'Nightlife',
  adventure: 'Adventure',
  relaxation: 'Relaxation',
  architecture: 'Architecture',
};

/** Hours per day from VALIDATION_SETTINGS.paceLimitHours (server/src/planning/settings.ts). */
export const PACE_OPTIONS: Record<Pace, { label: string; description: string }> = {
  relaxed: { label: 'Relaxed', description: 'Up to 6 hours of sights and travel a day.' },
  normal: { label: 'Normal', description: 'Up to 8 hours a day.' },
  packed: { label: 'Packed', description: 'Up to 10 hours a day.' },
};

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
};

/** What each role may do (PLAN.md section 11, D20). */
export const INVITE_ROLE_OPTIONS: Record<InviteRole, { label: string; description: string }> = {
  viewer: {
    label: 'Viewer',
    description: 'Sees the trip, sets their own preferences and votes.',
  },
  editor: {
    label: 'Editor',
    description: 'Can also ask the assistant for plans and edit costs and notes.',
  },
};

export const CATEGORY_LABELS: Record<BudgetCategory, string> = {
  stay: 'Stay',
  food: 'Food',
  local_transport: 'Getting around',
  other: 'Other',
};

/**
 * Plain words for the kinds of place a destination can be, from Nominatim's address types
 * (D74). A Map, not an object: the type comes from map data, and "constructor" must not find
 * anything. Types not listed get no word; the full address under each place still tells
 * them apart. `county` is not called a county: in India it is a sub-district.
 */
const PLACE_TYPE_LABELS = new Map<string, string>([
  ['country', 'country'],
  ['state', 'state'],
  ['region', 'region'],
  ['state_district', 'district'],
  ['county', 'administrative area'],
  ['municipality', 'municipality'],
  ['city', 'city'],
  ['town', 'town'],
  ['village', 'village'],
  ['hamlet', 'hamlet'],
  ['city_district', 'part of a city'],
  ['district', 'district'],
  ['borough', 'borough'],
  ['suburb', 'suburb'],
  ['quarter', 'neighbourhood'],
  ['neighbourhood', 'neighbourhood'],
]);

export function placeTypeLabel(placeType: string | null): string | null {
  return placeType === null ? null : (PLACE_TYPE_LABELS.get(placeType) ?? null);
}
