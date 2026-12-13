import { describe, expect, it } from 'vitest';
import { boxCentre, boxSizeKm, distanceKm, searchBox } from '../../src/domain/geo.ts';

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
