import { describe, expect, it } from 'vitest';
import {
  boxAround,
  boxCentre,
  boxSizeKm,
  boxUnion,
  distanceKm,
  searchBox,
} from '../../src/domain/geo.ts';
import { circleAround, inside } from '../helpers/geoPoints.ts';

// One degree of a great circle with the mean Earth radius 6371.0088 km.
const KM_PER_DEGREE = (Math.PI * 6371.0088) / 180;

describe('distanceKm', () => {
  it.each([
    { name: 'same point', a: [26.92, 75.82], b: [26.92, 75.82], km: 0 },
    { name: '1° of latitude', a: [0, 0], b: [1, 0], km: KM_PER_DEGREE },
    { name: '1° of longitude at the equator', a: [0, 0], b: [0, 1], km: KM_PER_DEGREE },
    // Along the 60° parallel a degree of longitude is about half as long.
    { name: '1° of longitude at 60° N', a: [60, 0], b: [60, 1], km: 55.597 },
    {
      name: 'antipodes (rounding must not break asin)',
      a: [0, 0],
      b: [0, 180],
      km: 180 * KM_PER_DEGREE,
    },
  ])('$name', ({ a, b, km }) => {
    const [aLat = 0, aLon = 0] = a;
    const [bLat = 0, bLon = 0] = b;
    expect(distanceKm({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon })).toBeCloseTo(km, 2);
  });

  it('is symmetric', () => {
    const jaipur = { lat: 26.9239, lon: 75.8268 };
    const kyoto = { lat: 35.0395, lon: 135.7295 };
    expect(distanceKm(jaipur, kyoto)).toBe(distanceKm(kyoto, jaipur));
  });
});

describe('searchBox', () => {
  // Rishikesh as geocoded in the data spike: about 9 × 8 km.
  const rishikesh = { south: 30.0686537, north: 30.1486537, west: 78.2516193, east: 78.3316193 };
  // Kyoto: about 50 × 29 km.
  const kyoto = { south: 34.874916, north: 35.3212207, west: 135.559006, east: 135.878442 };

  it('grows a small town box to the minimum on both sides, around the same centre', () => {
    const grown = searchBox(rishikesh, 20);
    const size = boxSizeKm(grown);

    expect(size.heightKm).toBeCloseTo(20, 6);
    expect(size.widthKm).toBeCloseTo(20, 6);
    expect(boxCentre(grown).lat).toBeCloseTo(boxCentre(rishikesh).lat, 9);
    expect(boxCentre(grown).lon).toBeCloseTo(boxCentre(rishikesh).lon, 9);
    // The original box is inside the grown one.
    expect(grown.south).toBeLessThan(rishikesh.south);
    expect(grown.north).toBeGreaterThan(rishikesh.north);
    expect(grown.west).toBeLessThan(rishikesh.west);
    expect(grown.east).toBeGreaterThan(rishikesh.east);
  });

  it('leaves a box that is already large enough unchanged', () => {
    expect(searchBox(kyoto, 20)).toEqual(kyoto);
  });

  it('grows only the side that is too short', () => {
    const tall = { south: 10, north: 10.5, west: 20, east: 20.05 }; // about 55.6 × 5.5 km
    const grown = searchBox(tall, 20);

    expect(grown.south).toBe(10);
    expect(grown.north).toBe(10.5);
    expect(boxSizeKm(grown).widthKm).toBeCloseTo(20, 6);
  });

  it('turns a single point into a box of the minimum size', () => {
    const size = boxSizeKm(searchBox({ south: 1, north: 1, west: 2, east: 2 }, 20));
    expect(size.heightKm).toBeCloseTo(20, 6);
    expect(size.widthKm).toBeCloseTo(20, 6);
  });

  it('never goes past the poles', () => {
    expect(searchBox({ south: 89.99, north: 89.99, west: 0, east: 0.001 }, 20).north).toBe(90);
  });

  it('leaves a side just over the minimum alone, and grows one just under it', () => {
    // Centred on the equator, where a degree of longitude is as long as one of latitude.
    const box = (sideKm: number) => {
      const half = sideKm / 2 / KM_PER_DEGREE;
      return { south: -half, north: half, west: -half, east: half };
    };
    const over = box(20.001);
    const under = box(19.999);

    expect(searchBox(over, 20)).toEqual(over);
    expect(boxSizeKm(searchBox(under, 20)).heightKm).toBeCloseTo(20, 6);
    expect(boxSizeKm(searchBox(under, 20)).widthKm).toBeCloseTo(20, 6);
  });
});

describe('boxAround', () => {
  it('reaches the same number of degrees each way at the equator', () => {
    const half = 60 / KM_PER_DEGREE; // 0.539592°
    expect(boxAround({ lat: 0, lon: 0 }, 60)).toEqual({
      south: expect.closeTo(-half, 9) as unknown,
      west: expect.closeTo(-half, 9) as unknown,
      north: expect.closeTo(half, 9) as unknown,
      east: expect.closeTo(half, 9) as unknown,
    });
  });

  it('reaches asin(sin(r / R) / cos lat) east and west, a little more than r per degree', () => {
    // Worked by hand at 60° N: r / R = 0.0094176608, sin = 0.0094175216, divided by
    // cos 60° = 0.0188350432, asin = 0.0188361569 rad = 1.0792323°. Dividing 0.539592° by
    // cos 60° would give 1.0791844°, about 5 m short.
    const box = boxAround({ lat: 60, lon: 10 }, 60);
    expect(box.east - 10).toBeCloseTo(1.07923, 5);
    expect(10 - box.west).toBeCloseTo(1.07923, 5);
    expect(box.north - 60).toBeCloseTo(60 / KM_PER_DEGREE, 9);
  });

  it.each([
    ['Jaipur', { lat: 26.9124, lon: 75.7873 }],
    ['Kyoto', { lat: 35.0116, lon: 135.7681 }],
    ['Tromsø', { lat: 69.6496, lon: 18.956 }],
    ['Ushuaia', { lat: -54.8019, lon: -68.303 }],
  ])('holds every point 60 km from %s, and no more than it needs', (_name, centre) => {
    const box = boxAround(centre, 60);
    // Every half degree of bearing, computed by a formula that shares no code with boxAround.
    const circle = circleAround(centre, 60, 0.5);
    for (const point of circle) expect(inside(box, point)).toBe(true);
    // The furthest points reach the edges (to within 0.0001°, about 11 m or less).
    expect(Math.max(...circle.map((p) => p.lat))).toBeCloseTo(box.north, 4);
    expect(Math.min(...circle.map((p) => p.lat))).toBeCloseTo(box.south, 4);
    expect(Math.max(...circle.map((p) => p.lon))).toBeCloseTo(box.east, 4);
    expect(Math.min(...circle.map((p) => p.lon))).toBeCloseTo(box.west, 4);
  });

  it('spans every longitude when the circle reaches a pole', () => {
    expect(boxAround({ lat: 89.8, lon: 10 }, 60)).toEqual({
      south: expect.closeTo(89.8 - 60 / KM_PER_DEGREE, 9) as unknown,
      west: -180,
      north: 90,
      east: 180,
    });
    expect(boxAround({ lat: -89.8, lon: 10 }, 60)).toMatchObject({ south: -90, west: -180 });
  });

  it('stops at the antimeridian rather than wrapping', () => {
    const box = boxAround({ lat: 0, lon: 179.9 }, 60);
    expect(box.east).toBe(180);
    expect(box.west).toBeCloseTo(179.9 - 60 / KM_PER_DEGREE, 9);
  });
});

describe('boxUnion', () => {
  it('is the smallest box holding both', () => {
    expect(
      boxUnion({ south: 1, west: 5, north: 3, east: 8 }, { south: 2, west: 4, north: 6, east: 7 }),
    ).toEqual({ south: 1, west: 4, north: 6, east: 8 });
  });
});
