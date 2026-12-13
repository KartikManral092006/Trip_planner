import { createHash } from 'node:crypto';
import type { PrismaClient } from '../db.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import type { Logger } from '../lib/logger.ts';
import type { ProviderName } from './errors.ts';

/*
 * Response cache for external services, checked before any call (PLAN.md section 10).
 * It stores the service's raw JSON, so parsing (and its shape check) runs on every use,
 * cached or not.
 */

export interface CachedResponse {
  response: unknown;
  fetchedAt: Date;
}

export interface ApiCache {
  get(key: string): Promise<CachedResponse | undefined>;
  set(key: string, provider: ProviderName, response: unknown, ttlMs: number): Promise<void>;
}

/** JSON with object keys sorted, so equal requests always give the same text. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}

/**
 * The cache key for a request: a hash of the service name and what was asked. Callers
 * pass the request's parameters only, never headers or API keys.
 */
export function cacheKey(provider: ProviderName, request: Record<string, unknown>): string {
  return createHash('sha256')
    .update(`${provider}\n${canonicalJson(request)}`)
    .digest('hex');
}

export function createPostgresCache(prisma: PrismaClient): ApiCache {
  return {
    async get(key) {
      const row = await prisma.apiCache.findFirst({
        where: { key, expiresAt: { gt: new Date() } },
        select: { response: true, fetchedAt: true },
      });
      return row ?? undefined;
    },
    async set(key, provider, response, ttlMs) {
      const fetchedAt = new Date();
      const data = {
        provider,
        response: response as Prisma.InputJsonValue,
        fetchedAt,
        expiresAt: new Date(fetchedAt.getTime() + ttlMs),
      };
      // An expired row for the same key is simply overwritten.
      await prisma.apiCache.upsert({ where: { key }, create: { key, ...data }, update: data });
    },
  };
}

/** In-memory cache for unit tests; honours the TTL using Date.now(). */
export function createMemoryCache(): ApiCache & { size: () => number } {
  const entries = new Map<string, CachedResponse & { expiresAt: number }>();
  return {
    size: () => entries.size,
    get(key) {
      const entry = entries.get(key);
      if (!entry || entry.expiresAt <= Date.now()) return Promise.resolve(undefined);
      return Promise.resolve({ response: entry.response, fetchedAt: entry.fetchedAt });
    },
    set(key, _provider, response, ttlMs) {
      const now = Date.now();
      // Stored as JSON text and read back, like the database would, so tests cannot
      // depend on getting the very same object back.
      entries.set(key, {
        response: JSON.parse(JSON.stringify(response)) as unknown,
        fetchedAt: new Date(now),
        expiresAt: now + ttlMs,
      });
      return Promise.resolve();
    },
  };
}

/**
 * Returns the cached response for `key`, or calls `load`, stores its result and returns
 * it. Failures are not cached: the next call tries the service again.
 */
export async function cached(
  cache: ApiCache,
  logger: Logger,
  entry: { provider: ProviderName; key: string; ttlMs: number },
  load: () => Promise<unknown>,
): Promise<CachedResponse> {
  const hit = await cache.get(entry.key);
  if (hit) {
    logger.info('provider cache hit', { provider: entry.provider });
    return hit;
  }
  const response = await load();
  await cache.set(entry.key, entry.provider, response, entry.ttlMs);
  return { response, fetchedAt: new Date() };
}
