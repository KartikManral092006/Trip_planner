import pg from 'pg';
import { z } from 'zod';
import { ALERT_CHANNEL } from '../jobs/forecastCheck.ts';
import type { Logger } from '../lib/logger.ts';
import type { EventBus } from './bus.ts';

/*
 * Weather alerts arriving live (D76, D79). The forecast job runs outside this process and
 * sends a Postgres NOTIFY for each alert it opens or resolves; this listener receives them
 * on its own connection and publishes `alert.created` or `alert.resolved` on the bus.
 *
 * LISTEN belongs to one connection, so this is a dedicated `pg.Client`, not Prisma's pool.
 * node-postgres does not reconnect by itself: after an error or a dropped connection this
 * makes a new client, waiting longer after each failure. Notices sent while it is not
 * connected are missed; the page still shows the alerts when it next loads the trip.
 */

// Sent by our own job, but anyone who can write to the database can NOTIFY: checked.
const noticeSchema = z.strictObject({
  tripId: z.uuid(),
  alertId: z.uuid(),
  kind: z.enum(['created', 'resolved']),
});

export interface AlertListener {
  stop(): Promise<void>;
}

export function startAlertListener(deps: {
  connectionString: string;
  events: Pick<EventBus, 'publish'>;
  logger: Logger;
  /** Wait before the first reconnect; doubled after each failure, up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** Called each time LISTEN succeeds (tests wait for it). */
  onListening?: () => void;
}): AlertListener {
  const { connectionString, events, logger } = deps;
  const retryMs = deps.retryMs ?? 1_000;
  const maxRetryMs = deps.maxRetryMs ?? 60_000;

  let stopped = false;
  let current: pg.Client | null = null;
  let failures = 0;
  let timer: NodeJS.Timeout | undefined;

  function handle(payload: string | undefined) {
    let parsed: z.infer<typeof noticeSchema>;
    try {
      parsed = noticeSchema.parse(JSON.parse(payload ?? ''));
    } catch {
      // The payload is not logged: it did not come from our job.
      logger.warn('ignored a malformed weather alert notice');
      return;
    }
    events.publish(parsed.tripId, {
      type: parsed.kind === 'created' ? 'alert.created' : 'alert.resolved',
      data: { alertId: parsed.alertId },
    });
  }

  /** Drops a failed client and schedules a new one. Safe to call more than once per client. */
  function retry(client: pg.Client, error?: unknown) {
    if (current !== client) return;
    current = null;
    client.removeAllListeners('notification');
    void client.end().catch(() => undefined);
    if (stopped) return;
    const delay = Math.min(maxRetryMs, retryMs * 2 ** failures);
    failures += 1;
    logger.warn('weather alert listener disconnected; retrying', {
      retryInMs: delay,
      ...(error instanceof Error ? { error: { name: error.name, message: error.message } } : {}),
    });
    timer = setTimeout(() => void connect(), delay);
  }

  async function connect() {
    if (stopped) return;
    const client = new pg.Client({ connectionString });
    current = client;
    client.on('notification', (message) => {
      if (message.channel === ALERT_CHANNEL) handle(message.payload);
    });
    // Without an error listener, a dropped connection would crash the process.
    client.on('error', (error) => retry(client, error));
    client.on('end', () => retry(client));
    try {
      await client.connect();
      // The channel is a constant identifier, not input.
      await client.query(`LISTEN ${ALERT_CHANNEL}`);
      if (current !== client) return; // dropped meanwhile; a retry is already scheduled
      failures = 0;
      logger.info('listening for weather alerts');
      deps.onListening?.();
    } catch (error) {
      retry(client, error);
    }
  }

  void connect();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      const client = current;
      current = null;
      if (client) {
        client.removeAllListeners('notification');
        await client.end().catch(() => undefined);
      }
    },
  };
}
