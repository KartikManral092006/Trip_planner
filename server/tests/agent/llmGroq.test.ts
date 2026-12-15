import { describe, expect, it, vi } from 'vitest';
import {
  createGroqLlm,
  LOGGED_ERROR_MESSAGE_MAX,
  MIN_OUTPUT_TOKENS,
  outputLimitFor,
  PACING_MARGIN_TOKENS,
  readTokenWindow,
  tokenWaitMs,
  TPM_SAFETY_TOKENS,
} from '../../src/agent/llm.groq.ts';
import { LlmError, type LlmRequest } from '../../src/agent/llm.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import type { Limiter } from '../../src/providers/rateLimiter.ts';
import { fakeFetch, hangingResponse, jsonResponse, type Scripted } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';

/*
 * The Groq client with a fake fetch: nothing here reaches Groq (PLAN.md rule 8). The reply
 * bodies are shaped after Groq's API reference and the SDK's types (DECISIONS.md P4); they
 * are not recordings. A recorded reply can replace them once a real run has been made.
 */

const SECRET_TEXT = 'Member text that must never reach a log line';

const REQUEST: LlmRequest = {
  messages: [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: SECRET_TEXT },
    {
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 'fc_1', name: 'search_places', arguments: '{"category":"museum"}' }],
    },
    { role: 'tool', toolCallId: 'fc_1', name: 'search_places', content: '{"places":[]}' },
  ],
  tools: [
    {
      name: 'search_places',
      description: 'Searches places.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
  maxOutputTokens: 4096,
};

const toolCallReply = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1_800_000_000,
  model: 'openai/gpt-oss-120b',
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content: null,
        reasoning: 'The group likes museums.',
        tool_calls: [
          {
            id: 'fc_2',
            type: 'function',
            function: { name: 'search_places', arguments: '{"category":"park"}' },
          },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
  usage: {
    prompt_tokens: 1200,
    completion_tokens: 80,
    total_tokens: 1280,
    prompt_tokens_details: { cached_tokens: 1024 },
    completion_tokens_details: { reasoning_tokens: 40 },
  },
};

const withHeaders = (response: Response, headers: Record<string, string>) => {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
};

const errorBody = (code: string | null, message = 'error') => ({
  error: { message, type: 'invalid_request_error', ...(code === null ? {} : { code }) },
});

function setup(
  script: Scripted[],
  options: {
    model?: string;
    limiter?: Limiter;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  const fake = fakeFetch(...script);
  const { logger, lines } = recordingLogger();
  const acquire = vi.fn(() => Promise.resolve());
  const limiter: Limiter = options.limiter ?? {
    acquire,
    block: vi.fn(() => Promise.resolve()),
  };
  const sleep = vi.fn(options.sleep ?? (() => Promise.resolve()));
  const llm = createGroqLlm({
    apiKey: 'test-key',
    model: options.model ?? 'openai/gpt-oss-120b',
    limiter,
    logger,
    fetch: fake.fetch,
    sleep,
    now: options.now ?? (() => 0),
  });
  const body = (index: number) => {
    const raw = fake.calls[index]?.init?.body;
    if (typeof raw !== 'string') throw new Error(`Request ${index} has no text body`);
    return JSON.parse(raw) as Record<string, unknown>;
  };
  return { llm, fake, lines, acquire, sleep, body };
}

async function failure(promise: Promise<unknown>): Promise<LlmError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof LlmError)) throw new Error(`Expected an LlmError, got ${String(error)}`);
  return error;
}

describe('a successful reply', () => {
  it('becomes tool calls, reasoning, finish reason and token counts', async () => {
    const { llm } = setup([jsonResponse(toolCallReply)]);
    expect(await llm.complete(REQUEST)).toEqual({
      content: null,
      reasoning: 'The group likes museums.',
      toolCalls: [{ id: 'fc_2', name: 'search_places', arguments: '{"category":"park"}' }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 1200, outputTokens: 80, cachedTokens: 1024, reasoningTokens: 40 },
    });
  });

  it('reports cached and reasoning tokens as unknown when Groq leaves them out', async () => {
    const usage: Record<string, unknown> = { ...toolCallReply.usage };
    delete usage.prompt_tokens_details;
    delete usage.completion_tokens_details;
    const { llm } = setup([jsonResponse({ ...toolCallReply, usage })]);
    expect((await llm.complete(REQUEST)).usage).toEqual({
      inputTokens: 1200,
      outputTokens: 80,
      cachedTokens: null,
      reasoningTokens: null,
    });
  });

  it("sends Groq's chat format: tools, the output limit, and no reasoning back", async () => {
    const { llm, fake, body } = setup([jsonResponse(toolCallReply)]);
    await llm.complete(REQUEST);

    expect(fake.calls[0]?.url.pathname).toBe('/openai/v1/chat/completions');
    expect(new Headers(fake.calls[0]?.init?.headers).get('authorization')).toBe('Bearer test-key');
    expect(body(0)).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: SECRET_TEXT },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'fc_1',
              type: 'function',
              function: { name: 'search_places', arguments: '{"category":"museum"}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'fc_1', name: 'search_places', content: '{"places":[]}' },
      ],
      tools: [{ type: 'function', function: REQUEST.tools[0] }],
      tool_choice: 'auto',
      max_completion_tokens: 4096,
      temperature: 0.5,
      reasoning_effort: 'medium',
      include_reasoning: true,
    });
  });

  // The evaluation's baseline asks with no tools (D82). Groq's reference: tool_choice
  // defaults to "none" when no tools are present (read 2026-12-15).
  it('leaves out tools and tool_choice when there are none', async () => {
    const { llm, body } = setup([jsonResponse(toolCallReply)]);
    await llm.complete({ ...REQUEST, tools: [] });
    expect(body(0)).not.toHaveProperty('tools');
    expect(body(0)).not.toHaveProperty('tool_choice');
    expect(body(0)).toMatchObject({ max_completion_tokens: 4096, temperature: 0.5 });
  });

  it('sends the gpt-oss reasoning settings only to gpt-oss models', async () => {
    const { llm, body } = setup([jsonResponse(toolCallReply)], { model: 'qwen/qwen3.8-27b' });
    await llm.complete(REQUEST);
    expect(body(0)).not.toHaveProperty('reasoning_effort');
    expect(body(0)).not.toHaveProperty('include_reasoning');
  });

  it('takes a limiter slot before every attempt', async () => {
    const { llm, acquire } = setup([jsonResponse({}, 500), jsonResponse(toolCallReply)]);
    await llm.complete(REQUEST);
    expect(acquire).toHaveBeenCalledTimes(2);
  });

  it('logs model, tokens and rate-limit headers, never the messages', async () => {
    const { llm, lines } = setup([
      withHeaders(jsonResponse(toolCallReply), {
        'x-ratelimit-remaining-tokens': '6800',
        'x-ratelimit-remaining-requests': '950',
      }),
    ]);
    await llm.complete(REQUEST);

    expect(lines).toEqual([
      {
        level: 'info',
        message: 'llm request',
        fields: expect.objectContaining({
          provider: 'groq',
          model: 'openai/gpt-oss-120b',
          status: 200,
          inputTokens: 1200,
          cachedTokens: 1024,
          rateLimit: {
            'x-ratelimit-remaining-requests': '950',
            'x-ratelimit-remaining-tokens': '6800',
          },
        }) as unknown,
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(lines)).not.toContain('group likes museums');
  });
});

describe('failures', () => {
  it("turns 429 into rate_limited with Groq's retry-after, and does not retry it", async () => {
    const { llm, fake, lines } = setup([
      withHeaders(jsonResponse(errorBody('rate_limit_exceeded'), 429), { 'retry-after': '7' }),
    ]);
    const error = await failure(llm.complete(REQUEST));

    expect(error).toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs: 7000 });
    expect(fake.calls).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'warn',
      fields: { kind: 'rate_limited', rateLimit: { 'retry-after': '7' } },
    });
  });

  it('retries 5xx twice with backoff, then succeeds', async () => {
    const { llm, fake, sleep } = setup([
      jsonResponse({}, 500),
      jsonResponse({}, 503),
      jsonResponse(toolCallReply),
    ]);
    expect((await llm.complete(REQUEST)).finishReason).toBe('tool_calls');
    expect(fake.calls).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);
  });

  it('gives up after two retries', async () => {
    const { llm, fake } = setup([
      jsonResponse({}, 500),
      jsonResponse({}, 502),
      jsonResponse({}, 503),
    ]);
    expect(await failure(llm.complete(REQUEST))).toMatchObject({ kind: 'server', status: 503 });
    expect(fake.calls).toHaveLength(3);
  });

  it('retries 498, which Groq uses when a tier is over capacity', async () => {
    const { llm, fake } = setup([
      jsonResponse(errorBody(null, 'capacity exceeded'), 498),
      jsonResponse(toolCallReply),
    ]);
    expect((await llm.complete(REQUEST)).finishReason).toBe('tool_calls');
    expect(fake.calls).toHaveLength(2);
  });

  it('retries network failures', async () => {
    const { llm, fake } = setup([new TypeError('fetch failed'), jsonResponse(toolCallReply)]);
    await llm.complete(REQUEST);
    expect(fake.calls).toHaveLength(2);
  });

  it.each([401, 403])('turns %i into auth, without retrying', async (status) => {
    const { llm, fake } = setup([jsonResponse(errorBody('invalid_api_key'), status)]);
    expect(await failure(llm.complete(REQUEST))).toMatchObject({ kind: 'auth', status });
    expect(fake.calls).toHaveLength(1);
  });

  it('recognises a tool call Groq could not parse (tool_use_failed)', async () => {
    const { llm } = setup([
      jsonResponse(
        {
          error: {
            message: 'Failed to call a function.',
            type: 'invalid_request_error',
            code: 'tool_use_failed',
            failed_generation: '<function=search_places>{"category": }',
          },
        },
        400,
      ),
    ]);
    expect(await failure(llm.complete(REQUEST))).toMatchObject({
      kind: 'malformed_tool_call',
      status: 400,
    });
  });

  it('treats any other refusal as a bad request', async () => {
    const { llm } = setup([jsonResponse(errorBody(null, 'messages: bad'), 400)]);
    expect(await failure(llm.complete(REQUEST))).toMatchObject({ kind: 'bad_request' });
  });

  it("logs Groq's error type, code and message, with organization IDs masked (D58)", async () => {
    // A made-up body in Groq's error shape (P4), not a recording: run 5's 413 was not kept.
    const { llm, fake, lines } = setup([
      jsonResponse(
        {
          error: {
            message: 'Request too large for organization org_01abcXYZ: Limit 8000, Requested 9400.',
            type: 'tokens',
            code: 'rate_limit_exceeded',
          },
        },
        413,
      ),
    ]);
    const error = await failure(llm.complete(REQUEST));

    expect(error).toMatchObject({ kind: 'too_large', status: 413 });
    expect(fake.calls).toHaveLength(1);
    expect(lines).toEqual([
      {
        level: 'warn',
        message: 'llm request failed',
        fields: expect.objectContaining({
          status: 413,
          groqError: {
            type: 'tokens',
            code: 'rate_limit_exceeded',
            message: 'Request too large for organization org_…: Limit 8000, Requested 9400.',
          },
        }) as unknown,
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('org_01abcXYZ');
  });

  it("never logs the model's failed generation, only Groq's message about it", async () => {
    const { llm, lines } = setup([
      jsonResponse(
        {
          error: {
            message: 'Failed to call a function.',
            type: 'invalid_request_error',
            code: 'tool_use_failed',
            failed_generation: `<function=search_places>{"name": "${SECRET_TEXT}"`,
          },
        },
        400,
      ),
    ]);
    await failure(llm.complete(REQUEST));

    expect(lines[0]?.fields.groqError).toEqual({
      type: 'invalid_request_error',
      code: 'tool_use_failed',
      message: 'Failed to call a function.',
    });
    expect(JSON.stringify(lines)).not.toContain(SECRET_TEXT);
  });

  it('cuts a long error message and removes its control characters', async () => {
    const message = `line one\u001b[31m\nline two ${'x'.repeat(500)}`;
    const { llm, lines } = setup([jsonResponse(errorBody(null, message), 400)]);
    await failure(llm.complete(REQUEST));

    const logged = (lines[0]?.fields.groqError as { message: string }).message;
    expect(logged).toHaveLength(LOGGED_ERROR_MESSAGE_MAX);
    expect(logged).toMatch(/^line one \[31m line two x+…$/);
  });

  it("adds no Groq error when the body is not in Groq's error shape", async () => {
    const { llm, lines } = setup([
      jsonResponse({}, 500),
      jsonResponse({ detail: 'busy' }, 502),
      jsonResponse({}, 503),
    ]);
    await failure(llm.complete(REQUEST));

    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.fields).not.toHaveProperty('groqError');
  });

  it('fails loudly when the reply has an unexpected shape', async () => {
    const { llm } = setup([jsonResponse({ ...toolCallReply, choices: [] })]);
    expect(await failure(llm.complete(REQUEST))).toMatchObject({ kind: 'bad_response' });
  });

  it('stops at once when the request is cancelled', async () => {
    const controller = new AbortController();
    const { llm, fake } = setup([hangingResponse]);
    const pending = failure(llm.complete({ ...REQUEST, signal: controller.signal }));
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    controller.abort('user_stop');

    expect(await pending).toMatchObject({ kind: 'aborted' });
    expect(fake.calls).toHaveLength(1);
  });

  it('reports our own daily quota without sending anything', async () => {
    const { llm, fake } = setup([], {
      limiter: {
        acquire: () => Promise.reject(new ProviderError('groq', 'quota', 'quota used up')),
        block: () => Promise.resolve(),
      },
    });
    expect(await failure(llm.complete(REQUEST))).toMatchObject({ kind: 'quota' });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('pacing to the tokens-per-minute limit (D54)', () => {
  const window = (remaining: number) => ({
    'x-ratelimit-limit-tokens': '8000',
    'x-ratelimit-remaining-tokens': String(remaining),
  });
  // toolCallReply used 1,200 + 80 tokens; the next call is assumed to need that plus a margin.
  const need = 1280 + PACING_MARGIN_TOKENS;

  it('computes the wait from an evenly refilling window, as Groq reports it', () => {
    // From the first real run: 3,452 tokens short, Groq said full again in 25.89 s.
    expect(tokenWaitMs({ limit: 8000, remaining: 4548, at: 0 }, 8000, 0)).toBe(25_890);
    const start = { limit: 8000, remaining: 500, at: 1_000 };
    expect(tokenWaitMs(start, 2780, 1_000)).toBe(17_100);
    expect(tokenWaitMs(start, 2780, 16_000)).toBe(2_100);
    expect(tokenWaitMs(start, 2780, 18_100)).toBe(0);
    // A call bigger than the whole window waits for a full window, no longer.
    expect(tokenWaitMs({ limit: 8000, remaining: 0, at: 0 }, 20_000, 0)).toBe(60_000);
  });

  it('reads the window only when Groq sends both headers', () => {
    expect(readTokenWindow(new Headers(window(10)), 5)).toEqual({
      limit: 8000,
      remaining: 10,
      at: 5,
    });
    expect(readTokenWindow(new Headers({ 'x-ratelimit-limit-tokens': '8000' }), 5)).toBeNull();
    expect(readTokenWindow(undefined, 5)).toBeNull();
  });

  it('waits before a call that would not fit, and reports the wait', async () => {
    const { llm, fake, sleep, lines } = setup([
      withHeaders(jsonResponse(toolCallReply), window(500)),
      jsonResponse(toolCallReply),
    ]);
    expect((await llm.complete(REQUEST)).waitedMs).toBeUndefined();
    expect(sleep).not.toHaveBeenCalled();

    const second = await llm.complete(REQUEST);
    expect(sleep.mock.calls).toEqual([[((need - 500) * 60_000) / 8000]]);
    expect(second.waitedMs).toBe(17_100);
    expect(fake.calls).toHaveLength(2);
    const waitLine = lines.find((line) => line.message === 'llm waiting for the token limit');
    expect(waitLine?.fields).toMatchObject({ waitMs: 17_100 });
  });

  it('counts the refill since the last answer, and sends at once when there is room', async () => {
    let clock = 0;
    const { llm, sleep } = setup(
      [
        withHeaders(jsonResponse(toolCallReply), window(500)),
        withHeaders(jsonResponse(toolCallReply), window(7000)),
        jsonResponse(toolCallReply),
      ],
      { now: () => clock },
    );
    await llm.complete(REQUEST);
    clock = 15_000; // 2,000 tokens refilled
    await llm.complete(REQUEST);
    expect(sleep.mock.calls).toEqual([[((need - 2500) * 60_000) / 8000]]);
    await llm.complete(REQUEST);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('learns the window from a 429 too', async () => {
    const { llm, sleep } = setup([
      withHeaders(jsonResponse(toolCallReply), window(8000)),
      withHeaders(jsonResponse(errorBody('rate_limit_exceeded'), 429), {
        ...window(0),
        'retry-after': '20',
      }),
      jsonResponse(toolCallReply),
    ]);
    await llm.complete(REQUEST);
    await failure(llm.complete(REQUEST));
    await llm.complete(REQUEST);
    expect(sleep.mock.calls).toEqual([[(need * 60_000) / 8000]]);
  });

  it('gives up the wait at once when the run is stopped', async () => {
    const controller = new AbortController();
    const { llm, fake } = setup([withHeaders(jsonResponse(toolCallReply), window(0))], {
      sleep: () => new Promise(() => undefined),
    });
    await llm.complete(REQUEST);
    const pending = failure(llm.complete({ ...REQUEST, signal: controller.signal }));
    controller.abort('user_stop');
    expect(await pending).toMatchObject({ kind: 'aborted' });
    expect(fake.calls).toHaveLength(1);
  });

  it('logs the names of the usage fields Groq sends, never their values', async () => {
    const { llm, lines } = setup([jsonResponse(toolCallReply)]);
    await llm.complete(REQUEST);
    const line = lines.find((entry) => entry.message === 'llm request');
    expect(line?.fields.usageFields).toEqual([
      'usage.prompt_tokens',
      'usage.completion_tokens',
      'usage.total_tokens',
      'usage.prompt_tokens_details.cached_tokens',
      'usage.completion_tokens_details.reasoning_tokens',
    ]);
  });
});

describe('the output limit fits the per-minute token limit (D59)', () => {
  // Groq counts input plus max_completion_tokens; run 6 was refused with "Limit 8000,
  // Requested 9985" for about 5,889 input tokens and a 4,096 cap.
  const fullWindow = { 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '8000' };

  it('lowers the limit to the per-minute limit minus the input estimate and a margin', () => {
    const request = { maxOutputTokens: 4096, estimatedInputTokens: 6000 };
    expect(outputLimitFor(request, 8000)).toBe(8000 - 6000 - TPM_SAFETY_TOKENS);
    expect(outputLimitFor({ ...request, estimatedInputTokens: 2000 }, 8000)).toBe(4096);
    expect(outputLimitFor({ maxOutputTokens: 4096 }, 8000)).toBe(4096);
    expect(outputLimitFor(request, undefined)).toBe(4096);
  });

  it('sends the lowered limit once Groq has reported its per-minute limit', async () => {
    const { llm, body, lines } = setup([
      withHeaders(jsonResponse(toolCallReply), fullWindow),
      jsonResponse(toolCallReply),
    ]);
    await llm.complete({ ...REQUEST, estimatedInputTokens: 6000 });
    await llm.complete({ ...REQUEST, estimatedInputTokens: 6000 });

    // Before any answer the limit is unknown, so the first request keeps the loop's limit.
    expect(body(0).max_completion_tokens).toBe(4096);
    expect(body(1).max_completion_tokens).toBe(8000 - 6000 - TPM_SAFETY_TOKENS);
    expect(lines[1]?.fields).toMatchObject({
      estimatedInputTokens: 6000,
      maxOutputTokens: 8000 - 6000 - TPM_SAFETY_TOKENS,
    });
  });

  it('sends nothing when too little room is left, and says so', async () => {
    const { llm, fake, acquire, lines } = setup([
      withHeaders(jsonResponse(toolCallReply), fullWindow),
    ]);
    await llm.complete(REQUEST);
    const tooBig = 8000 - TPM_SAFETY_TOKENS - MIN_OUTPUT_TOKENS + 1;
    const error = await failure(llm.complete({ ...REQUEST, estimatedInputTokens: tooBig }));

    expect(error).toMatchObject({ kind: 'too_large' });
    expect(fake.calls).toHaveLength(1);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(lines[1]).toMatchObject({
      level: 'warn',
      message: 'llm request not sent: too large for the token limit',
      fields: { estimatedInputTokens: tooBig, maxOutputTokens: MIN_OUTPUT_TOKENS - 1 },
    });
  });

  it('still sends a request that leaves exactly the minimum', async () => {
    const { llm, fake, body } = setup([
      withHeaders(jsonResponse(toolCallReply), fullWindow),
      jsonResponse(toolCallReply),
    ]);
    await llm.complete(REQUEST);
    const justFits = 8000 - TPM_SAFETY_TOKENS - MIN_OUTPUT_TOKENS;
    await llm.complete({ ...REQUEST, estimatedInputTokens: justFits });

    expect(fake.calls).toHaveLength(2);
    expect(body(1).max_completion_tokens).toBe(MIN_OUTPUT_TOKENS);
  });
});
