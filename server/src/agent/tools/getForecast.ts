import { z } from 'zod';
import { formatDateOnly } from '../../domain/dates.ts';
import { defineTool, failure } from './tool.ts';

export const getForecastTool = defineTool({
  name: 'get_forecast',
  description:
    "The daily weather forecast at the destination for one of the trip's dates. Dates beyond " +
    'the forecast horizon return status "not_available_yet": never guess the weather.',
  args: z.strictObject({ date: z.iso.date().describe('A trip date, YYYY-MM-DD.') }),
  async run(context, args) {
    const trip = await context.prisma.trip.findUniqueOrThrow({
      where: { id: context.tripId },
      select: { startDate: true, endDate: true, destLat: true, destLon: true },
    });
    const start = formatDateOnly(trip.startDate);
    const end = formatDateOnly(trip.endDate);
    // ISO dates compare correctly as strings.
    if (args.date < start || args.date > end) {
      return failure(
        'date_outside_trip',
        `Forecasts are looked up only for the trip's dates, ${start} to ${end}.`,
      );
    }
    const lookup = await context.weather.forecastFor(
      { lat: trip.destLat, lon: trip.destLon },
      args.date,
    );
    switch (lookup.status) {
      case 'available':
        return {
          ok: true,
          result: {
            date: args.date,
            status: 'available',
            rainChancePct: lookup.forecast.precipitationProbabilityMax,
            precipitationMm: lookup.forecast.precipitationSumMm,
            maxTemperatureC: lookup.forecast.temperatureMaxC,
          },
        };
      case 'not_available_yet':
        return {
          ok: true,
          result: {
            date: args.date,
            status: 'not_available_yet',
            lastForecastDate: lookup.lastForecastDate,
          },
        };
      case 'past':
        return { ok: true, result: { date: args.date, status: 'past' } };
    }
  },
});
