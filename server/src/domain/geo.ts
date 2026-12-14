/*
 * Small, pure geometry helpers. Accurate enough for trip planning; no projection library.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface BoundingBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Mean Earth radius (IUGG), in kilometres. */
const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEGREE_LAT = (Math.PI * EARTH_RADIUS_KM) / 180; // about 111.2

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle ("straight line") distance in kilometres, by the haversine formula. */
export function distanceKm(a: LatLon, b: LatLon): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function boxCentre(box: BoundingBox): LatLon {
  return { lat: (box.south + box.north) / 2, lon: (box.west + box.east) / 2 };
}

/** Height and width of a box in kilometres, measured through its centre. */
export function boxSizeKm(box: BoundingBox): { heightKm: number; widthKm: number } {
  const centre = boxCentre(box);
  return {
    heightKm: (box.north - box.south) * KM_PER_DEGREE_LAT,
    widthKm: (box.east - box.west) * KM_PER_DEGREE_LAT * Math.cos(toRadians(centre.lat)),
  };
}

/**
 * The box to search for places in: the destination's box, grown around its centre to at
 * least `minSideKm` in each direction. Small towns (Rishikesh's box is about 9 × 8 km)
 * would otherwise miss sights just outside the town boundary (data spike proposal 4).
 * Sides that are already long enough are left alone.
 */
export function searchBox(box: BoundingBox, minSideKm: number): BoundingBox {
  const centre = boxCentre(box);
  const { heightKm, widthKm } = boxSizeKm(box);
  const result = { ...box };

  if (heightKm < minSideKm) {
    const halfDegrees = minSideKm / 2 / KM_PER_DEGREE_LAT;
    result.south = Math.max(-90, centre.lat - halfDegrees);
    result.north = Math.min(90, centre.lat + halfDegrees);
  }
  if (widthKm < minSideKm) {
    const halfDegrees = minSideKm / 2 / (KM_PER_DEGREE_LAT * Math.cos(toRadians(centre.lat)));
    result.west = Math.max(-180, centre.lon - halfDegrees);
    result.east = Math.min(180, centre.lon + halfDegrees);
  }
  return result;
}

/**
 * The smallest box holding every point within `radiusKm` of `centre`. The points furthest
 * east and west lie slightly towards the pole, so the box reaches asin(sin(r / R) / cos lat)
 * of longitude each way, a little more than r divided by the length of a degree. A circle
 * that reaches a pole spans every longitude. Like searchBox, it stops at ±180° rather than
 * wrapping round the antimeridian.
 */
export function boxAround(centre: LatLon, radiusKm: number): BoundingBox {
  const halfLat = radiusKm / KM_PER_DEGREE_LAT;
  const south = Math.max(-90, centre.lat - halfLat);
  const north = Math.min(90, centre.lat + halfLat);
  const ratio = Math.sin(radiusKm / EARTH_RADIUS_KM) / Math.cos(toRadians(centre.lat));
  // ratio ≥ 1 exactly when the circle reaches a pole (sin r ≥ cos lat).
  if (ratio >= 1) return { south, west: -180, north, east: 180 };
  const halfLon = (Math.asin(ratio) * 180) / Math.PI;
  return {
    south,
    west: Math.max(-180, centre.lon - halfLon),
    north,
    east: Math.min(180, centre.lon + halfLon),
  };
}

/** The smallest box holding both boxes. */
export function boxUnion(a: BoundingBox, b: BoundingBox): BoundingBox {
  return {
    south: Math.min(a.south, b.south),
    west: Math.min(a.west, b.west),
    north: Math.max(a.north, b.north),
    east: Math.max(a.east, b.east),
  };
}
