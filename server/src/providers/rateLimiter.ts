import type { PrismaClient } from '../db.ts';
import { ProviderError, type ProviderName } from './errors.ts';

/*
 * Request pacing for external services (PLAN.md rule 12, section 10).
 *
 * Each request first reserves a time slot: the next free moment at least `gapMs` after
 * the previous reservation. The caller then waits until its slot. Slots are kept in
 * Postgres (provider_slots), so every process using the database (the server, the
 * evaluation, scripts) shares one queue per service: Nominatim's limit of 1 request per
 * second applies to the whole application, not to each process (D29).
 *
 * A slot is reserved per HTTP attempt, so retries are paced too.
 */

export interface SlotRule {
  /** Minimum time between the starts of two requests. */
  gapMs: number;
  /** Most requests per UTC day, for services with a daily quota. */
  dailyLimit?: number;
}

export interface SlotStore {
  /**
   * Reserves the next slot and returns how long to wait for it. Throws a ProviderError
   * ('blocked' or 'quota') without reserving when no request may be made.
   */
  reserve(provider: ProviderName, rule: SlotRule): Promise<{ waitMs: number }>;
  /** Stops all further requests to the service until a human clears the block. */
  markBlocked(provider: ProviderName, reason: string): Promise<void>;
}

export interface Limiter {
  /** Resolves when this request may start. */
  acquire(): Promise<void>;
  /** Stops all further requests to this service (see SlotStore.markBlocked). */
  block(reason: string): Promise<void>;
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function createLimiter(deps: {
  provider: ProviderName;
  rule: SlotRule;
  store: SlotStore;
  /** Refuse instead of queueing a request that would wait longer than this. */
  maxWaitMs: number;
  sleep?: (ms: number) => Promise<void>;
}): Limiter {
  const { provider, rule, store, maxWaitMs } = deps;
  const wait = deps.sleep ?? sleep;
  return {
    async acquire() {
      const { waitMs } = await store.reserve(provider, rule);
      if (waitMs > maxWaitMs) {
        // The reserved slot goes unused, which only spaces later requests further apart.
        throw new ProviderError(provider, 'busy', `Too many ${provider} requests are queued.`);
      }
      if (waitMs > 0) await wait(waitMs);
    },
    block: (reason) => store.markBlocked(provider, reason),
  };
}

function blockedError(provider: ProviderName, reason: string) {
  return new ProviderError(
    provider,
    'blocked',
    `Requests to ${provider} are stopped because it refused us earlier (${reason}). ` +
      `A human must check the cause, then run: npm run providers:unblock -- ${provider}`,
  );
}

const quotaError = (provider: ProviderName) =>
  new ProviderError(provider, 'quota', `Today's request quota for ${provider} is used up.`);

/**
 * The shared, cross-process store. One statement reserves a slot: Postgres locks the
 * service's row, so concurrent reservations from any process are serialised and each
 * gets a distinct slot. Times come from the database clock, so processes with slightly
 * different clocks still agree.
 */
export function createPostgresSlotStore(prisma: PrismaClient): SlotStore {
  return {
    async reserve(provider, rule) {
      const dailyLimit = rule.dailyLimit ?? null;
      const rows = await prisma.$queryRaw<{ wait_ms: number }[]>`
        INSERT INTO provider_slots AS s (provider, next_slot, day, used_today)
        VALUES (
          ${provider},
          now() + ${rule.gapMs}::int * interval '1 millisecond',
          (now() AT TIME ZONE 'UTC')::date,
          1
        )
        ON CONFLICT (provider) DO UPDATE SET
          next_slot = GREATEST(s.next_slot, now()) + ${rule.gapMs}::int * interval '1 millisecond',
          used_today = CASE WHEN s.day = (now() AT TIME ZONE 'UTC')::date
                            THEN s.used_today + 1 ELSE 1 END,
          day = (now() AT TIME ZONE 'UTC')::date
        WHERE s.blocked_at IS NULL
          AND (${dailyLimit}::int IS NULL
               OR s.day <> (now() AT TIME ZONE 'UTC')::date
               OR s.used_today < ${dailyLimit}::int)
        RETURNING GREATEST(
          0,
          EXTRACT(EPOCH FROM (s.next_slot - now())) * 1000 - ${rule.gapMs}::int
        )::float8 AS wait_ms`;

      const reserved = rows[0];
      if (reserved) return { waitMs: Math.ceil(reserved.wait_ms) };

      // Nothing was reserved: the row is blocked or today's quota is used up.
      const slot = await prisma.providerSlot.findUnique({ where: { provider } });
      if (slot?.blockedAt) throw blockedError(provider, slot.blockedReason ?? 'no reason');
      throw quotaError(provider);
    },

    async markBlocked(provider, reason) {
      const now = new Date();
      await prisma.providerSlot.upsert({
        where: { provider },
        create: {
          provider,
          nextSlot: now,
          day: now,
          usedToday: 0,
          blockedAt: now,
          blockedReason: reason,
        },
        update: { blockedAt: now, blockedReason: reason },
      });
    },
  };
}

/**
 * The same rules in memory, for unit tests (fake timers drive Date.now). Not used by
 * the application: it would not be shared between processes.
 */
export function createMemorySlotStore(): SlotStore & {
  blocked: Map<ProviderName, string>;
} {
  const slots = new Map<ProviderName, { nextSlot: number; day: string; usedToday: number }>();
  const blocked = new Map<ProviderName, string>();
  return {
    blocked,
    reserve(provider, rule) {
      const reason = blocked.get(provider);
      if (reason !== undefined) return Promise.reject(blockedError(provider, reason));

      const now = Date.now();
      const today = new Date(now).toISOString().slice(0, 10);
      const slot = slots.get(provider) ?? { nextSlot: now, day: today, usedToday: 0 };
      if (slot.day !== today) Object.assign(slot, { day: today, usedToday: 0 });
      if (rule.dailyLimit !== undefined && slot.usedToday >= rule.dailyLimit) {
        return Promise.reject(quotaError(provider));
      }

      const start = Math.max(slot.nextSlot, now);
      slots.set(provider, {
        nextSlot: start + rule.gapMs,
        day: today,
        usedToday: slot.usedToday + 1,
      });
      return Promise.resolve({ waitMs: start - now });
    },
    markBlocked(provider, reason) {
      blocked.set(provider, reason);
      return Promise.resolve();
    },
  };
}
