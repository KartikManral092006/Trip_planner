import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, inject, it } from 'vitest';
import { startAlertListener, type AlertListener } from '../../src/events/alertListener.ts';
import { createEventBus, type TripEvent } from '../../src/events/bus.ts';
import { ALERT_CHANNEL } from '../../src/jobs/forecastCheck.ts';
import { recordingLogger } from '../helpers/logs.ts';
import { disconnect, testPrisma } from '../helpers/testApp.ts';

/*
 * The API's side of live weather alerts (D79): a dedicated Postgres connection that
 * LISTENs for the forecast job's notices, on the test database.
 */

let listener: AlertListener | undefined;
afterEach(async () => {
  await listener?.stop();
  listener = undefined;
});
afterAll(disconnect);

const tripId = randomUUID();
const notify = (payload: string) =>
  testPrisma().$executeRaw`SELECT pg_notify(${ALERT_CHANNEL}, ${payload})`;

/** Starts a listener; resolves once it is listening. `listened` counts each LISTEN. */
async function start() {
  const bus = createEventBus();
  const seen: TripEvent[] = [];
  bus.subscribe(tripId, (event) => seen.push(event));
  const log = recordingLogger();
  const state = { listened: 0 };
  await new Promise<void>((resolve) => {
    listener = startAlertListener({
      connectionString: inject('databaseUrl'),
      events: bus,
      logger: log.logger,
      retryMs: 50,
      onListening: () => {
        state.listened += 1;
        resolve();
      },
    });
  });
  return { seen, lines: log.lines, state };
}

async function waitUntil(condition: () => boolean, timeoutMs = 5_000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil: timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('the weather alert listener', () => {
  it("publishes each notice on the trip's bus, with the alert's ID only", async () => {
    const { seen } = await start();
    const created = randomUUID();
    const resolved = randomUUID();

    await notify(JSON.stringify({ tripId, alertId: created, kind: 'created' }));
    await notify(JSON.stringify({ tripId, alertId: resolved, kind: 'resolved' }));

    await waitUntil(() => seen.length === 2);
    expect(seen).toEqual([
      { type: 'alert.created', data: { alertId: created } },
      { type: 'alert.resolved', data: { alertId: resolved } },
    ]);
  });

  it('ignores malformed notices and does not log what they said', async () => {
    const { seen, lines } = await start();
    const bad = [
      'not json at all',
      JSON.stringify({ tripId, alertId: 'not-a-uuid', kind: 'created' }),
      JSON.stringify({ tripId, alertId: randomUUID(), kind: 'deleted' }),
      JSON.stringify({ tripId, alertId: randomUUID(), kind: 'created', note: 'extra' }),
    ];
    for (const payload of bad) await notify(payload);
    // A good one after them shows the listener is still working, and that all arrived.
    await notify(JSON.stringify({ tripId, alertId: randomUUID(), kind: 'created' }));

    await waitUntil(() => seen.length === 1);
    const warnings = lines.filter((line) => line.level === 'warn');
    expect(warnings).toHaveLength(bad.length);
    expect(JSON.stringify(warnings)).not.toMatch(/not json|not-a-uuid|deleted|extra/);
  });

  it('connects again after its connection is cut, and keeps listening', async () => {
    const { seen, lines, state } = await start();

    const cut = await testPrisma().$queryRaw<{ terminated: boolean }[]>`
      SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
      WHERE datname = current_database() AND query = ${`LISTEN ${ALERT_CHANNEL}`}`;
    expect(cut).toEqual([{ terminated: true }]);

    await waitUntil(() => state.listened === 2);
    expect(lines.some((line) => line.message.includes('retrying'))).toBe(true);
    const alertId = randomUUID();
    await notify(JSON.stringify({ tripId, alertId, kind: 'created' }));
    await waitUntil(() => seen.length === 1);
    expect(seen).toEqual([{ type: 'alert.created', data: { alertId } }]);
  });

  it('stops for good: no more notices, no reconnecting', async () => {
    const { seen, state } = await start();
    await listener?.stop();

    await notify(JSON.stringify({ tripId, alertId: randomUUID(), kind: 'created' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(seen).toEqual([]);
    expect(state.listened).toBe(1);
    const listening = await testPrisma().$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() AND query = ${`LISTEN ${ALERT_CHANNEL}`}`;
    expect(listening[0]?.n).toBe(0n);
  });
});
