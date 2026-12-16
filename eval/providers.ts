import { createGroqLlm, GROQ_RULE } from '../server/src/agent/llm.groq.ts';
import type { LlmClient } from '../server/src/agent/llm.ts';
import { AGENT_SETTINGS, type AgentSettings } from '../server/src/agent/settings.ts';
import type { PrismaClient } from '../server/src/db.ts';
import type { Logger } from '../server/src/lib/logger.ts';
import { createLiveProviders, type Providers } from '../server/src/providers/live.ts';
import {
  createLimiter,
  createMemorySlotStore,
  createPostgresSlotStore,
  type Limiter,
  sleep as realSleep,
} from '../server/src/providers/rateLimiter.ts';

/*
 * The evaluation's outside services (D84). They are the app's own clients, with two
 * additions:
 *
 * - Their cache and pacing slots live in the app's main database, not the evaluation's,
 *   so the app and the evaluation share one queue per service (Nominatim's 1 request a
 *   second holds for both together) and reuse each other's cached answers.
 * - The evaluation runs for days, which Nominatim's policy calls bulk use: at most 4
 *   requests a minute (P1). Its own pacer spaces every Nominatim request 15 s apart,
 *   before the shared slot is reserved, so an app request can never squeeze in between.
 *
 * Every HTTP request is counted by host, and the time spent in the 15-second pacer is
 * summed, so the report can show external calls and pacing per run.
 */

/** 4 requests a minute (P1). */
export const EVAL_NOMINATIM_GAP_MS = 15_000;

/**
 * The agent's time limit plus the most the 15-second pacing can take from a run: one wait
 * per search it may make (decided by the human). A real app search waits about 1 s.
 */
export function evalAgentSettings(base: AgentSettings = AGENT_SETTINGS): AgentSettings {
  const searches = base.maxCallsPerRun.search_places ?? 0;
  return { ...base, timeLimitMs: base.timeLimitMs + searches * EVAL_NOMINATIM_GAP_MS };
}

export interface RequestCounter {
  /** HTTP requests sent since the last reset, by host (cache hits send none). */
  byHost(): Record<string, number>;
  total(): number;
  /** Time spent waiting in the evaluation's own Nominatim pacer since the last reset. */
  mapWaitMs(): number;
  reset(): void;
}

export function createRequestCounter(): RequestCounter & {
  countRequest: (host: string) => void;
  addMapWait: (ms: number) => void;
} {
  let hosts = new Map<string, number>();
  let waited = 0;
  return {
    countRequest: (host) => hosts.set(host, (hosts.get(host) ?? 0) + 1),
    addMapWait: (ms) => {
      waited += ms;
    },
    byHost: () => Object.fromEntries([...hosts].sort(([a], [b]) => a.localeCompare(b))),
    total: () => [...hosts.values()].reduce((sum, count) => sum + count, 0),
    mapWaitMs: () => waited,
    reset: () => {
      hosts = new Map();
      waited = 0;
    },
  };
}

/** A fetch that counts each request by host, then sends it unchanged. */
export function countingFetch(
  fetch: typeof globalThis.fetch,
  counter: { countRequest: (host: string) => void },
): typeof globalThis.fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    counter.countRequest(new URL(url).host);
    return fetch(input, init);
  };
}

/**
 * The evaluation's pacer in front of the shared limiter: first 15 s after the previous
 * evaluation request (kept in this process; only one evaluation runs at a time, D84), then
 * the app's shared slot. Blocking still goes to the shared store, so a refusal stops the
 * app too, as the policy asks.
 */
export function withEvalPacing(
  shared: Limiter,
  deps: {
    gapMs: number;
    addMapWait: (ms: number) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Limiter {
  const now = deps.now ?? (() => performance.now());
  const own = createLimiter({
    provider: 'nominatim',
    rule: { gapMs: deps.gapMs },
    store: createMemorySlotStore(),
    // Requests are made one at a time, so a wait never exceeds one gap; more means a bug.
    maxWaitMs: deps.gapMs,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  return {
    async acquire() {
      const started = now();
      await own.acquire();
      deps.addMapWait(Math.round(now() - started));
      await shared.acquire();
    },
    block: (reason) => shared.block(reason),
  };
}

export interface EvalClients {
  providers: Providers;
  llm: LlmClient;
  counter: RequestCounter;
}

export function createEvalClients(deps: {
  /** The app's main database: the shared cache and pacing slots. */
  mainPrisma: PrismaClient;
  logger: Logger;
  userAgent: string;
  groqApiKey: string;
  model: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
}): EvalClients {
  const counter = createRequestCounter();
  const fetch = countingFetch(deps.fetch ?? globalThis.fetch, counter);
  const providers = createLiveProviders({
    prisma: deps.mainPrisma,
    logger: deps.logger,
    userAgent: deps.userAgent,
    // Estimates only, so every scenario runs under the same conditions, even if
    // openrouteservice starts accepting the key halfway through (D89).
    orsApiKey: undefined,
    estimatesOnly: true,
    fetch,
    wrapLimiter: (provider, limiter) =>
      provider === 'nominatim'
        ? withEvalPacing(limiter, {
            gapMs: EVAL_NOMINATIM_GAP_MS,
            addMapWait: counter.addMapWait,
            sleep: deps.sleep ?? realSleep,
          })
        : limiter,
  });
  // As in the app (src/main.ts): the same Groq slot, shared with the app's runs.
  const llm = createGroqLlm({
    apiKey: deps.groqApiKey,
    model: deps.model,
    logger: deps.logger,
    fetch,
    limiter: createLimiter({
      provider: 'groq',
      rule: GROQ_RULE,
      store: createPostgresSlotStore(deps.mainPrisma),
      maxWaitMs: 30_000,
    }),
  });
  return { providers, llm, counter };
}
