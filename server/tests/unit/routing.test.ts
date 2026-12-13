import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/providers/errors.ts';
import {
  ESTIMATE_SETTINGS,
  estimateLeg,
  estimateOnlyRouting,
  withEstimateFallback,
  type RoutingProvider,
} from '../../src/providers/routing.ts';
import { recordingLogger } from '../helpers/logs.ts';

const KM_PER_DEGREE = (Math.PI * 6371.0088) / 180;
const origin = { placeId: 'a', lat: 0, lon: 0 };
// Exactly 1 km north of the origin, in a straight line.
const oneKmNorth = { placeId: 'b', lat: 1 / KM_PER_DEGREE, lon: 0 };

describe('estimateLeg', () => {
  it.each([
    // 1 km × detour 1.4 = 1.4 km; at 25 km/h that is 201.6 s, at 4.5 km/h 1120 s.
    { profile: 'driving', distanceM: 1400, durationS: 202 },
    { profile: 'walking', distanceM: 1400, durationS: 1120 },
  ] as const)('$profile: 1 km straight line', ({ profile, distanceM, durationS }) => {
    expect(estimateLeg(origin, oneKmNorth, profile)).toEqual({
      distanceM,
      durationS,
      estimated: true,
    });
  });

  it('is zero for the same place', () => {
    expect(estimateLeg(origin, origin, 'driving')).toEqual({
      distanceM: 0,
      durationS: 0,
      estimated: true,
    });
  });

  it('uses the documented assumptions', () => {
    expect(ESTIMATE_SETTINGS).toEqual({
      detourFactor: 1.4,
      speedKmh: { driving: 25, walking: 4.5 },
    });
  });
});

describe('withEstimateFallback', () => {
  const realLeg = { durationS: 300, distanceM: 2000, estimated: false };

  it('passes a successful answer through unchanged', async () => {
    const primary: RoutingProvider = { travel: () => Promise.resolve(realLeg) };
    const routing = withEstimateFallback(primary, recordingLogger().logger);

    await expect(routing.travel(origin, oneKmNorth, 'driving')).resolves.toEqual(realLeg);
  });

  it.each(['timeout', 'quota', 'http', 'bad_response'] as const)(
    'falls back to a marked estimate on a %s failure, and logs a warning',
    async (kind) => {
      const primary: RoutingProvider = {
        travel: () => Promise.reject(new ProviderError('ors', kind, 'failed')),
      };
      const { logger, lines } = recordingLogger();
      const routing = withEstimateFallback(primary, logger);

      const leg = await routing.travel(origin, oneKmNorth, 'walking');

      expect(leg).toEqual(estimateLeg(origin, oneKmNorth, 'walking'));
      expect(leg.estimated).toBe(true);
      expect(lines).toMatchObject([{ level: 'warn', fields: { provider: 'ors', kind } }]);
    },
  );

  it('does not hide programming errors', async () => {
    const primary: RoutingProvider = { travel: () => Promise.reject(new TypeError('bug')) };
    const routing = withEstimateFallback(primary, recordingLogger().logger);

    await expect(routing.travel(origin, oneKmNorth, 'driving')).rejects.toThrow('bug');
  });
});

describe('estimateOnlyRouting', () => {
  it('marks every leg as an estimate until the routing client exists', async () => {
    await expect(estimateOnlyRouting.travel(origin, oneKmNorth, 'driving')).resolves.toMatchObject({
      estimated: true,
    });
  });
});
