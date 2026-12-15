import Groq, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from 'groq-sdk';
import { z } from 'zod';
import type { Logger } from '../lib/logger.ts';
import { ProviderError } from '../providers/errors.ts';
import type { Limiter, SlotRule } from '../providers/rateLimiter.ts';
import {
  LlmError,
  type LlmClient,
  type LlmMessage,
  type LlmReply,
  type LlmRequest,
} from './llm.ts';
import { cleanLine } from './prompt.ts';

/*
 * The language model through Groq's official SDK (groq-sdk 1.6.0), read on 2026-12-13
 * (DECISIONS.md P4).
 *
 * - The SDK's own retries are off: it would retry 429 too, quietly spending the free
 *   quota. Here, like every provider client (D33), only timeouts, network errors and 5xx
 *   are retried, at most twice with backoff. A 429 goes back to the loop, which decides
 *   whether the run can afford to wait.
 * - Every request first takes a slot from the shared limiter, below Groq's published
 *   requests per minute and per day.
 * - Calls are paced to Groq's tokens-per-minute limit (D54): its headers say how many tokens
 *   are left, the window refills evenly, and a call that would not fit waits for it instead
 *   of being refused with 429.
 * - Groq counts the output limit as part of a request, so the limit sent is lowered so that
 *   the estimated input plus the limit fits the per-minute limit; otherwise Groq refuses
 *   with 413 even when the window is full (D59).
 * - The names (never the values) of the usage fields Groq sends are logged, to see where it
 *   reports cached tokens (P4).
 * - Replies are parsed with Zod: a changed response shape fails loudly.
 * - One log line per attempt with model, status, timing, token counts and Groq's
 *   rate-limit headers. Never the messages: they contain member text (PLAN.md section 15).
 *   A refused attempt also logs Groq's error type, code and message, trimmed (D58).
 * - No response cache: replies depend on the whole conversation and are not repeatable.
 */

/** 30 requests a minute and 1,000 a day on the free tier (P4); kept a little below both. */
export const GROQ_RULE: SlotRule = { gapMs: 2_100, dailyLimit: 900 };

export const GROQ_DEFAULTS = {
  timeoutMs: 60_000,
  maxRetries: 2,
  backoffMs: 1_000,
  /** Groq's tool-use guide suggests 0.0 to 0.5 for tool calling; its reasoning guide 0.6. */
  temperature: 0.5,
  /** Groq's default for gpt-oss. */
  reasoningEffort: 'medium',
} as const;

const replySchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable(),
        message: z.object({
          content: z.string().nullable().optional(),
          reasoning: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.int().min(0),
    completion_tokens: z.int().min(0),
    prompt_tokens_details: z
      .object({ cached_tokens: z.int().min(0) })
      .nullable()
      .optional(),
    completion_tokens_details: z
      .object({ reasoning_tokens: z.int().min(0) })
      .nullable()
      .optional(),
  }),
});

/**
 * Tokens assumed for the next request beyond the previous one: a tool result and the next
 * reply. A first guess (D54); a request that still does not fit gets a 429, which the loop
 * waits out.
 */
export const PACING_MARGIN_TOKENS = 1_500;

/**
 * Groq counts a request as its input plus `max_completion_tokens`, and refuses with 413 one
 * that exceeds the whole per-minute limit (measured in run 6: "Limit 8000, Requested 9985"
 * for about 5,889 input tokens and a 4,096 cap, D59). So the cap is lowered to fit, leaving
 * this much room for error in the input estimate.
 */
export const TPM_SAFETY_TOKENS = 256;

/**
 * Below this, the request is not sent: a reply that small is likely to be cut off before
 * its tool call (gpt-oss spends hundreds of tokens reasoning first), wasting one of the
 * run's replies. A first guess, not measured.
 */
export const MIN_OUTPUT_TOKENS = 512;

/**
 * The output limit to send: the loop's limit, lowered so that the estimated input plus the
 * limit fits Groq's per-minute token limit. Unchanged until Groq has reported its limit, or
 * when the loop gives no estimate.
 */
export function outputLimitFor(
  request: Pick<LlmRequest, 'maxOutputTokens' | 'estimatedInputTokens'>,
  tokensPerMinute: number | undefined,
): number {
  if (tokensPerMinute === undefined || request.estimatedInputTokens === undefined) {
    return request.maxOutputTokens;
  }
  const room = tokensPerMinute - request.estimatedInputTokens - TPM_SAFETY_TOKENS;
  return Math.min(request.maxOutputTokens, room);
}

/** Groq's tokens-per-minute window, as its last answer reported it. */
export interface TokenWindow {
  limit: number;
  remaining: number;
  /** When the answer arrived (ms). */
  at: number;
}

export function readTokenWindow(headers: Headers | undefined, at: number): TokenWindow | null {
  const limit = Number(headers?.get('x-ratelimit-limit-tokens') ?? Number.NaN);
  const remaining = Number(headers?.get('x-ratelimit-remaining-tokens') ?? Number.NaN);
  if (!(limit > 0) || !(remaining >= 0)) return null;
  return { limit, remaining, at };
}

/**
 * How long until the window holds `need` tokens. It refills evenly, `limit` tokens a minute:
 * Groq's own reset times matched this to the millisecond (D54).
 */
export function tokenWaitMs(window: TokenWindow, need: number, now: number): number {
  const refilled = ((now - window.at) * window.limit) / 60_000;
  const available = Math.min(window.limit, window.remaining + refilled);
  const target = Math.min(need, window.limit);
  return available >= target ? 0 : Math.ceil(((target - available) * 60_000) / window.limit);
}

/** The names of the usage fields in a reply, without values (P4). */
function usageFieldNames(data: unknown): string[] {
  const names: string[] = [];
  const walk = (value: unknown, path: string, depth: number) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || depth > 3) return;
    for (const [key, child] of Object.entries(value)) {
      const name = `${path}.${key}`;
      if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
        walk(child, name, depth + 1);
      } else {
        names.push(name);
      }
    }
  };
  if (data !== null && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    walk(record.usage, 'usage', 1);
    walk(record.x_groq, 'x_groq', 1);
  }
  return names;
}

const abortedError = () => new LlmError('aborted', 'The request was cancelled.');

/** The body Groq sends with an error: `{ "error": { "message", "type", "code"? } }`. */
const errorBodySchema = z.object({
  error: z.object({
    message: z.string().nullish(),
    code: z.string().nullish(),
    type: z.string().nullish(),
  }),
});

/** The longest Groq error message kept in a log line. */
export const LOGGED_ERROR_MESSAGE_MAX = 300;

/**
 * Groq's own explanation of a refusal, for the log line (D58). Run 5 ended on a 413 that
 * the status alone could not explain. Only these three fields are read: the SDK's
 * Error.message is the whole body as JSON, and a `tool_use_failed` body also carries
 * `failed_generation`, the model's own text, which can repeat member text. The message is
 * cut, its control characters removed, and organization IDs masked.
 */
function groqErrorForLog(error: unknown): Record<string, string> | undefined {
  if (!(error instanceof APIError)) return undefined;
  const body = errorBodySchema.safeParse(error.error);
  if (!body.success) return undefined;
  const { message, type, code } = body.data.error;
  const found: Record<string, string> = {};
  if (type) found.type = cleanLine(type, 60);
  if (code) found.code = cleanLine(code, 60);
  if (message) {
    found.message = cleanLine(message.replace(/\borg_\w+/g, 'org_…'), LOGGED_ERROR_MESSAGE_MAX);
  }
  return Object.keys(found).length > 0 ? found : undefined;
}

/** Groq's rate-limit headers (P4): `-requests` counts per day, `-tokens` per minute. */
function rateLimitHeaders(headers: Headers | undefined): Record<string, string> {
  const found: Record<string, string> = {};
  headers?.forEach((value, name) => {
    if (name.startsWith('x-ratelimit-') || name === 'retry-after') found[name] = value;
  });
  return found;
}

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const value = Number(headers?.get('retry-after'));
  return Number.isFinite(value) && value >= 0 ? Math.ceil(value * 1000) : undefined;
}

/** Our message shape to Groq's (OpenAI-compatible) one. Reasoning is not sent back (D45). */
function toGroqMessage(message: LlmMessage): Groq.Chat.ChatCompletionMessageParam {
  switch (message.role) {
    case 'system':
    case 'user':
      return { role: message.role, content: message.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    case 'tool':
      return {
        role: 'tool',
        tool_call_id: message.toolCallId,
        name: message.name,
        content: message.content,
      } as Groq.Chat.ChatCompletionToolMessageParam;
  }
}

// `instanceof APIError` leaves the class's type parameters as `any`; these give them back.
const statusOf = (error: { status: unknown }) =>
  typeof error.status === 'number' ? error.status : undefined;
const headersOf = (error: { headers: unknown }) =>
  error.headers instanceof Headers ? error.headers : undefined;

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof ProviderError) {
    // From our own limiter, before any request was sent.
    const kind = error.kind === 'quota' ? 'quota' : error.kind === 'busy' ? 'busy' : 'server';
    return new LlmError(kind, error.message, { cause: error });
  }
  if (error instanceof APIUserAbortError) {
    return new LlmError('aborted', 'The request was cancelled.', { cause: error });
  }
  if (error instanceof APIConnectionTimeoutError) {
    return new LlmError('timeout', 'Groq did not answer in time.', { cause: error });
  }
  if (error instanceof APIConnectionError) {
    return new LlmError('network', 'Could not reach Groq.', { cause: error });
  }
  if (error instanceof APIError) {
    const status = statusOf(error);
    const options = { status, cause: error };
    if (status === 429) {
      const wait = retryAfterMs(headersOf(error));
      return new LlmError('rate_limited', "Groq's rate limit was reached.", {
        ...options,
        ...(wait === undefined ? {} : { retryAfterMs: wait }),
      });
    }
    if (status === 401 || status === 403) {
      return new LlmError('auth', 'Groq refused the API key.', options);
    }
    if (status === 413) {
      // Groq: "Request too large ... on tokens per minute (TPM)" (D59).
      return new LlmError(
        'too_large',
        "The request is larger than Groq's per-minute token limit.",
        options,
      );
    }
    const body = errorBodySchema.safeParse(error.error);
    if (status === 400 && body.success && body.data.error.code === 'tool_use_failed') {
      return new LlmError(
        'malformed_tool_call',
        'The model wrote a tool call that could not be read.',
        options,
      );
    }
    if (status !== undefined && (status >= 500 || status === 498)) {
      return new LlmError('server', `Groq answered with an error (HTTP ${status}).`, options);
    }
    return new LlmError('bad_request', `Groq refused the request (HTTP ${status}).`, options);
  }
  return new LlmError('network', 'The request to Groq failed.', { cause: error });
}

export function createGroqLlm(deps: {
  apiKey: string;
  model: string;
  limiter: Limiter;
  logger: Logger;
  /** Tests pass a fake fetch; nothing in tests reaches Groq. */
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  backoffMs?: number;
}): LlmClient {
  const { model, limiter, logger } = deps;
  const now = deps.now ?? Date.now;
  const backoffMs = deps.backoffMs ?? GROQ_DEFAULTS.backoffMs;
  // Shared by every run in this process: they all draw on the same Groq organization.
  let window: TokenWindow | null = null;
  let lastCallTokens: number | null = null;

  /** Waits `ms`, or rejects at once when the run is stopped or out of time. */
  function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortedError());
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        reject(abortedError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      if (deps.sleep) deps.sleep(ms).then(done, reject);
      else timer = setTimeout(done, ms);
    });
  }

  /** Waits until the token window can take a call like the last one, plus a margin. */
  async function paceTokens(signal: AbortSignal | undefined): Promise<number> {
    if (!window || lastCallTokens === null) return 0;
    const waitMs = tokenWaitMs(window, lastCallTokens + PACING_MARGIN_TOKENS, now());
    if (waitMs === 0) return 0;
    logger.info('llm waiting for the token limit', { provider: 'groq', model, waitMs });
    await pause(waitMs, signal);
    return waitMs;
  }

  const client = new Groq({
    apiKey: deps.apiKey,
    maxRetries: 0,
    timeout: GROQ_DEFAULTS.timeoutMs,
    // The SDK must not log anything itself: its debug output would include prompts.
    logLevel: 'off',
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  // gpt-oss takes these; other models may refuse unknown parameters.
  const reasoningParams = model.startsWith('openai/gpt-oss')
    ? { reasoning_effort: GROQ_DEFAULTS.reasoningEffort, include_reasoning: true }
    : {};

  async function attempt(request: LlmRequest, attemptNo: number): Promise<LlmReply> {
    const maxOutputTokens = outputLimitFor(request, window?.limit);
    const fields = {
      provider: 'groq',
      model,
      attempt: attemptNo,
      // Logged to compare with Groq's count afterwards (D59).
      ...(request.estimatedInputTokens === undefined
        ? {}
        : { estimatedInputTokens: request.estimatedInputTokens }),
      maxOutputTokens,
    };
    if (maxOutputTokens < MIN_OUTPUT_TOKENS) {
      // Checked before taking a limiter slot: nothing is sent.
      logger.warn('llm request not sent: too large for the token limit', fields);
      throw new LlmError(
        'too_large',
        "The conversation leaves too little of Groq's per-minute token limit for a reply.",
      );
    }
    await limiter.acquire();
    const started = performance.now();
    try {
      const { data, response } = await client.chat.completions
        .create(
          {
            model,
            messages: request.messages.map(toGroqMessage),
            // With no tools, both are left out: tool_choice then defaults to "none" (P4).
            ...(request.tools.length === 0
              ? {}
              : {
                  tools: request.tools.map((tool) => ({
                    type: 'function' as const,
                    function: {
                      name: tool.name,
                      description: tool.description,
                      parameters: tool.parameters,
                    },
                  })),
                  tool_choice: 'auto' as const,
                }),
            max_completion_tokens: maxOutputTokens,
            temperature: GROQ_DEFAULTS.temperature,
            ...reasoningParams,
          },
          request.signal ? { signal: request.signal } : {},
        )
        .withResponse();

      const parsed = replySchema.safeParse(data);
      if (!parsed.success) {
        throw new LlmError('bad_response', 'Groq sent a reply in an unexpected shape.', {
          cause: parsed.error,
        });
      }
      const choice = parsed.data.choices[0];
      if (!choice) throw new LlmError('bad_response', 'Groq sent no choices.');
      const { usage } = parsed.data;
      window = readTokenWindow(response.headers, now()) ?? window;
      lastCallTokens = usage.prompt_tokens + usage.completion_tokens;
      const reply: LlmReply = {
        content: choice.message.content ?? null,
        reasoning: choice.message.reasoning ?? null,
        toolCalls: (choice.message.tool_calls ?? []).map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
        finishReason: choice.finish_reason ?? 'unknown',
        usage: {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? null,
          reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? null,
        },
      };
      logger.info('llm request', {
        ...fields,
        status: response.status,
        ms: Math.round(performance.now() - started),
        finishReason: reply.finishReason,
        toolCalls: reply.toolCalls.length,
        ...reply.usage,
        usageFields: usageFieldNames(data),
        rateLimit: rateLimitHeaders(response.headers),
      });
      return reply;
    } catch (error) {
      const llmError = toLlmError(error);
      const headers = error instanceof APIError ? headersOf(error) : undefined;
      window = readTokenWindow(headers, now()) ?? window;
      const groqError = groqErrorForLog(error);
      logger.warn('llm request failed', {
        ...fields,
        kind: llmError.kind,
        status: llmError.status,
        ms: Math.round(performance.now() - started),
        rateLimit: rateLimitHeaders(headers),
        ...(groqError ? { groqError } : {}),
      });
      throw llmError;
    }
  }

  return {
    model,
    async complete(request) {
      let waitedMs = 0;
      for (let retry = 0; ; retry += 1) {
        try {
          waitedMs += await paceTokens(request.signal);
          const reply = await attempt(request, retry + 1);
          return waitedMs > 0 ? { ...reply, waitedMs } : reply;
        } catch (error) {
          const llmError = toLlmError(error);
          const canRetry =
            llmError.retryable &&
            retry < GROQ_DEFAULTS.maxRetries &&
            request.signal?.aborted !== true;
          if (!canRetry) throw llmError;
          await pause(backoffMs * 2 ** retry, request.signal);
        }
      }
    },
  };
}
