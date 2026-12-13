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
