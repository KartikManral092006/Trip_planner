/*
 * The fixed list of interests a member can pick (decided at the start of Phase 1).
 * A fixed list keeps free text away from the agent through this field, and each value
 * can later map to OpenStreetMap categories that the data spike showed work.
 */
export const INTERESTS = [
  'history',
  'museums_art',
  'food',
  'nature',
  'spiritual',
  'shopping',
  'nightlife',
  'adventure',
  'relaxation',
  'architecture',
] as const;

export type Interest = (typeof INTERESTS)[number];
