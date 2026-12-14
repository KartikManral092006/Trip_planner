import type { BoundingBox, LatLon } from '../../src/domain/geo.ts';

/*
 * Geometry for checking the app's boxes from the outside: the standard formula for the point
 * a given distance and bearing from a start point on a sphere. It shares no code with
 * src/domain/geo.ts, so a test built on it does not repeat the code it checks.
 */

const EARTH_RADIUS_KM = 6371.0088;
const rad = (degrees: number) => (degrees * Math.PI) / 180;
const deg = (radians: number) => (radians * 180) / Math.PI;

/** The point `km` from `start` along `bearingDeg` (0 = north, 90 = east). */
export function pointAt(start: LatLon, km: number, bearingDeg: number): LatLon {
  const d = km / EARTH_RADIUS_KM;
  const lat1 = rad(start.lat);
  const theta = rad(bearingDeg);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(theta),
  );
  const lon2 =
    rad(start.lon) +
    Math.atan2(
      Math.sin(theta) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    );
  return { lat: deg(lat2), lon: deg(lon2) };
}

/** Points `km` from `start` every `stepDeg` degrees of bearing, all the way round. */
export function circleAround(start: LatLon, km: number, stepDeg: number): LatLon[] {
  const points: LatLon[] = [];
  for (let bearing = 0; bearing < 360; bearing += stepDeg) points.push(pointAt(start, km, bearing));
  return points;
}

/**
 * Whether the point is in the box, allowing 1e-9° (about 0.1 mm) for floating-point
 * rounding: the point due north of Tromsø, 60 km away, came out 2e-14° past the box's edge
 * computed the other way.
 */
export const inside = (box: BoundingBox, point: LatLon) => {
  const slack = 1e-9;
  return (
    point.lat >= box.south - slack &&
    point.lat <= box.north + slack &&
    point.lon >= box.west - slack &&
    point.lon <= box.east + slack
  );
};
