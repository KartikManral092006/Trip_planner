import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { estimateInputTokens, LlmError, type LlmMessage } from '../../src/agent/llm.ts';
import {
  runAgentLoop,
  type ModelStepRecord,
  type StepRecorder,
  type ToolStepRecord,
} from '../../src/agent/loop.ts';
import { CUT_OFF_NOTE, MALFORMED_TOOL_CALL_NOTE, repliesLeftNote } from '../../src/agent/prompt.ts';
import { AGENT_SETTINGS, type AgentSettings } from '../../src/agent/settings.ts';
import { finishTool } from '../../src/agent/tools/finish.ts';
import { toolRegistry } from '../../src/agent/tools/index.ts';
import {
  defineTool,
  type JsonValue,
  type ToolContext,
  type ToolOutcome,
} from '../../src/agent/tools/tool.ts';
import { AppError } from '../../src/http/errors.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import { PLACE_CATEGORIES } from '../../src/providers/places.ts';
import { call, hangingLlm, lastToolResult, scriptedLlm, type ScriptStep } from './mockLlm.ts';

/*
 * The agent loop on its own (PLAN.md section 9, "Testing the agent"): a scripted model and
 * fake tools, no database and no network. Every case from PLAN.md's list is here: happy
 * path, invalid tool arguments, unknown tool name, validator errors followed by a revised
 * plan, step limit, time limit, user stop, provider failure.
 */

const START: LlmMessage[] = [
  { role: 'system', content: 'system prompt' },
  { role: 'user', content: 'trip context and request' },
];

// The fake tools never touch their context.
const CONTEXT = {} as ToolContext;

/** A save tool that answers with the next report from a list (first with errors, say). */
function fakeSaveTool(reports: JsonValue[]) {
  return defineTool({
    name: 'save_draft_plan',
    description: 'Fake save.',
    args: z.strictObject({ items: z.array(z.string()).min(1) }),
    run: () => Promise.resolve({ ok: true, result: reports.shift() ?? { errors: [] } }),
  });
}

const searchTool = defineTool({
  name: 'search_places',
  description: 'Fake search.',
  args: z.strictObject({ category: z.enum(['museum', 'park']) }),
  run: (_context, args) =>
    Promise.resolve({ ok: true, result: { places: [{ placeId: `p-${args.category}` }] } }),
});

/** A tool whose handler does whatever the test needs. */
const customTool = (name: string, run: () => Promise<ToolOutcome>) =>
  defineTool({ name, description: 'Fake.', args: z.strictObject({}), run });

function recorder() {
  const model: ModelStepRecord[] = [];
  const tool: ToolStepRecord[] = [];
  const order: string[] = [];
  const recorder: StepRecorder = {
    modelStep: (step) => {
      model.push(step);
      order.push(`${step.stepNo}:model`);
      return Promise.resolve();
    },
    toolStep: (step) => {
      tool.push(step);
      order.push(`${step.stepNo}:${step.toolName}`);
      return Promise.resolve();
    },
  };
  return { recorder, model, tool, order };
}

function setup(
  script: ScriptStep[],
  options: {
    tools?: Parameters<typeof toolRegistry>[0];
    settings?: Partial<AgentSettings>;
    signal?: AbortSignal;
  } = {},
) {
  const llm = scriptedLlm(...script);
  const steps = recorder();
  const run = () =>
    runAgentLoop(START, CONTEXT, {
      llm,
      tools: toolRegistry(options.tools ?? [searchTool, fakeSaveTool([]), finishTool]),
      recorder: steps.recorder,
      settings: { ...AGENT_SETTINGS, ...options.settings },
      signal: options.signal ?? new AbortController().signal,
    });
  return { llm, steps, run };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('happy path', () => {
  it('searches, saves and finishes, recording every step in order', async () => {
    const { llm, steps, run } = setup([
      call('search_places', { category: 'museum' }),
      call('save_draft_plan', { items: ['p-museum'] }),
      call('finish', { summary: 'Day 1: the museum.', cannotBeDone: false }),
    ]);

    const { end, totals } = await run();

    expect(end).toEqual({ reason: 'finished', summary: 'Day 1: the museum.' });
    expect(totals).toEqual({ stepsUsed: 3, inputTokens: 300, outputTokens: 150 });
    expect(steps.order).toEqual([
      '1:model',
      '2:search_places',
      '3:model',
      '4:save_draft_plan',
      '5:model',
      '6:finish',
    ]);
    expect(steps.tool[0]).toMatchObject({
      args: { category: 'museum' },
      ok: true,
      result: { places: [{ placeId: 'p-museum' }] },
    });
    // finish ends the run: no fourth request.
    expect(llm.requests).toHaveLength(3);
    expect(llm.remaining()).toBe(0);
  });

  it('only ever appends to the conversation, so every request starts like the last one', async () => {
    const { llm, run } = setup([
      call('search_places', { category: 'museum' }),
      call('search_places', { category: 'park' }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    await run();

    for (let index = 1; index < llm.requests.length; index += 1) {
      const before = llm.requests[index - 1]?.messages ?? [];
      const after = llm.requests[index]?.messages ?? [];
      expect(after.slice(0, before.length)).toEqual(before);
    }
    // The model's tool call and the tool's answer follow each other, linked by ID.
    const [, , assistant, tool] = llm.requests[1]?.messages ?? [];
    expect(assistant).toMatchObject({ role: 'assistant', toolCalls: [{ name: 'search_places' }] });
    expect(tool).toMatchObject({
      role: 'tool',
      name: 'search_places',
      toolCallId: assistant?.role === 'assistant' ? assistant.toolCalls[0]?.id : 'missing',
    });
  });

  it('ends when the model answers in plain text', async () => {
    const { run } = setup([{ content: '  Here is my answer.  ' }]);
    expect((await run()).end).toEqual({ reason: 'replied', summary: 'Here is my answer.' });
  });
});

describe('tool calls the model gets wrong', () => {
  it('answers an unknown tool name with the list of real tools, and goes on', async () => {
    const { llm, steps, run } = setup([
      call('book_hotel', { city: 'Kyoto' }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    const { end } = await run();

    expect(end.reason).toBe('finished');
    expect(lastToolResult(llm.requests[1]!)).toEqual({
      error: {
        code: 'unknown_tool',
        message:
          'There is no tool named "book_hotel". Use one of: search_places, save_draft_plan, finish.',
      },
    });
    expect(steps.tool[0]).toMatchObject({ toolName: 'book_hotel', ok: false });
  });

  it('answers arguments that are not JSON, keeping the raw text in the record', async () => {
    const { llm, steps, run } = setup([
      { calls: [{ name: 'search_places', args: '{"category": "museum"' }] },
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    await run();

    expect(lastToolResult(llm.requests[1]!)).toEqual({
      error: { code: 'invalid_arguments', message: 'The arguments are not valid JSON.' },
    });
    expect(steps.tool[0]?.args).toEqual({ unparsed: '{"category": "museum"' });
  });

  it('answers arguments that break the schema with each problem, and the corrected call works', async () => {
    const { llm, steps, run } = setup([
      call('search_places', { category: 'castle', extra: 1 }),
      call('search_places', { category: 'museum' }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    await run();

    const result = lastToolResult(llm.requests[1]!) as {
      error: { code: string; details: { issues: { path: string }[] } };
    };
    expect(result.error.code).toBe('invalid_arguments');
    expect(result.error.details.issues.map((issue) => issue.path).sort()).toEqual([
      '(arguments)',
      'category',
    ]);
    expect(steps.tool.map((step) => step.ok)).toEqual([false, true, true]);
  });

  it('nudges the model after the provider could not read its tool call, counting the reply', async () => {
    const { llm, steps, run } = setup([
      new LlmError('malformed_tool_call', 'The model wrote a tool call that could not be read.', {
        status: 400,
      }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    const { end, totals } = await run();

    expect(end.reason).toBe('finished');
    expect(totals.stepsUsed).toBe(2);
    expect(llm.requests[1]?.messages.at(-1)).toEqual({
      role: 'user',
      content: MALFORMED_TOOL_CALL_NOTE,
    });
    expect(steps.model[0]).toMatchObject({ ok: false, error: { kind: 'malformed_tool_call' } });
  });

  it('asks again briefly when a reply was cut off before any tool call', async () => {
    const { llm, run } = setup([
      { content: 'Let me think about', finishReason: 'length' },
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    expect((await run()).end.reason).toBe('finished');
    expect(llm.requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: CUT_OFF_NOTE });
  });

  it('answers calls beyond the per-reply limit with an error, but answers every call', async () => {
    const { llm, steps, run } = setup(
      [
        {
          calls: [
            { name: 'search_places', args: { category: 'museum' } },
            { name: 'search_places', args: { category: 'park' } },
            { name: 'search_places', args: { category: 'museum' } },
          ],
        },
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      { settings: { maxToolCallsPerReply: 2 } },
    );
    await run();

    expect(steps.tool.slice(0, 3).map((step) => step.ok)).toEqual([true, true, false]);
    expect(lastToolResult(llm.requests[1]!)).toMatchObject({ error: { code: 'too_many_calls' } });
    expect(llm.requests[1]?.messages.filter((message) => message.role === 'tool')).toHaveLength(3);
  });

  it('tells the model once, when 3 replies are left, to save and finish (D55)', async () => {
    const { llm, run } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'park' }),
        call('save_draft_plan', { items: ['p-museum'] }),
        call('save_draft_plan', { items: ['p-park'] }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      { settings: { maxSteps: 5 } },
    );
    expect((await run()).end.reason).toBe('finished');

    const notes = llm.requests.map(
      (request) =>
        request.messages.filter(
          (message) => message.role === 'user' && message.content.includes('replies left'),
        ).length,
    );
    expect(notes).toEqual([0, 0, 1, 1, 1]);
    expect(llm.requests[2]?.messages.at(-1)).toEqual({
      role: 'user',
      content: repliesLeftNote(3, AGENT_SETTINGS.toolsWhenRepliesLow),
    });
  });

  it('answers travel and forecast lookups only after a plan was saved (D56)', async () => {
    const forecast = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: { rain: 10 } }));
    const { llm, steps, run } = setup(
      [
        call('get_forecast'),
        call('save_draft_plan', { items: ['p-museum'] }),
        call('get_forecast'),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      { tools: [customTool('get_forecast', forecast), fakeSaveTool([]), finishTool] },
    );
    expect((await run()).end.reason).toBe('finished');

    expect(forecast).toHaveBeenCalledTimes(1);
    expect(steps.tool.map((step) => step.ok)).toEqual([false, true, true, true]);
    expect(lastToolResult(llm.requests[1]!)).toMatchObject({
      error: { code: 'save_first', message: expect.stringContaining('Save a draft') },
    });
  });

  it('keeps the lock when the save itself failed', async () => {
    const forecast = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: {} }));
    const { steps, run } = setup(
      [
        call('save_draft_plan', 'not json'),
        call('get_forecast'),
        call('finish', { summary: 'x', cannotBeDone: false }),
      ],
      { tools: [customTool('get_forecast', forecast), fakeSaveTool([]), finishTool] },
    );
    await run();
    expect(forecast).not.toHaveBeenCalled();
    expect(steps.tool.map((step) => step.ok)).toEqual([false, false, true]);
  });

  it('answers only save and finish once 3 replies are left (D56)', async () => {
    const { llm, steps, run } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'park' }),
        call('search_places', { category: 'museum' }),
        call('save_draft_plan', { items: ['p-museum'] }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      { settings: { maxSteps: 5 } },
    );
    expect((await run()).end.reason).toBe('finished');

    expect(steps.tool.map((step) => [step.toolName, step.ok])).toEqual([
      ['search_places', true],
      ['search_places', true],
      ['search_places', false],
      ['save_draft_plan', true],
      ['finish', true],
    ]);
    expect(lastToolResult(llm.requests[3]!)).toMatchObject({
      error: { code: 'replies_running_out' },
    });
  });

  it('refuses a tool past its per-run limit, counting only valid calls', async () => {
    const run = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: { places: [] } }));
    const limited = defineTool({
      name: 'search_places',
      description: 'Fake search.',
      args: z.strictObject({ category: z.enum(['museum', 'park', 'zoo']) }),
      run,
    });
    const {
      llm,
      steps,
      run: runLoop,
    } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'castle' }),
        call('search_places', { category: 'park' }),
        call('search_places', { category: 'zoo' }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      { tools: [limited, finishTool], settings: { maxCallsPerRun: { search_places: 2 } } },
    );
    expect((await runLoop()).end.reason).toBe('finished');

    expect(run).toHaveBeenCalledTimes(2);
    expect(steps.tool.map((step) => step.ok)).toEqual([true, false, true, false, true]);
    expect(lastToolResult(llm.requests[4]!)).toMatchObject({
      error: { code: 'tool_limit', message: expect.stringContaining('at most 2 times') },
    });
  });

  it('lets one run search fewer than half the place categories (Nominatim policy, D50)', () => {
    const limit = AGENT_SETTINGS.maxCallsPerRun.search_places;
    expect(limit).toBeDefined();
    expect(limit).toBeLessThan(PLACE_CATEGORIES.length / 2);
  });

  it('asks the group at most one question per run (D77)', () => {
    expect(AGENT_SETTINGS.maxCallsPerRun.propose_options).toBe(1);
  });

  it('ends at finish, answering later calls in the same reply without running them', async () => {
    const { steps, run } = setup([
      {
        calls: [
          { name: 'finish', args: { summary: 'Done.', cannotBeDone: false } },
          { name: 'search_places', args: { category: 'park' } },
        ],
      },
    ]);
    expect((await run()).end).toEqual({ reason: 'finished', summary: 'Done.' });
    expect(steps.tool[1]).toMatchObject({
      toolName: 'search_places',
      ok: false,
      result: { error: { code: 'after_finish' } },
    });
  });
});

describe('validator errors followed by a revised plan', () => {
  it('shows the model the report, and it saves a corrected version', async () => {
    const reportWithError = {
      planId: 'plan-1',
      verdict: '1 error: change the plan and save it again.',
      errors: [{ rule: 'not_enough_travel_time', message: 'Day 1: item 2 starts too soon.' }],
    };
    const { llm, steps, run } = setup(
      [
        call('save_draft_plan', { items: ['a', 'b'] }),
        (request) => {
          // The model reads the report it was sent, and fixes the plan.
          const report = lastToolResult(request) as typeof reportWithError;
          expect(report.errors[0]?.rule).toBe('not_enough_travel_time');
          return call('save_draft_plan', { items: ['a', 'c'] });
        },
        call('finish', { summary: 'Fixed the travel time on day 1.', cannotBeDone: false }),
      ],
      {
        tools: [
          fakeSaveTool([reportWithError, { planId: 'plan-2', verdict: 'No errors.', errors: [] }]),
          finishTool,
        ],
      },
    );

    const { end } = await run();
    expect(end.reason).toBe('finished');
    expect(steps.tool.map((step) => step.result)).toMatchObject([
      { planId: 'plan-1' },
      { planId: 'plan-2', errors: [] },
      { ended: true },
    ]);
    expect(llm.requests).toHaveLength(3);
  });
});

describe('limits', () => {
  it('stops at the step limit, counting model replies', async () => {
    const { steps, run } = setup(
      Array.from({ length: 5 }, () => call('search_places', { category: 'park' })),
      { settings: { maxSteps: 3 } },
    );
    const { end, totals } = await run();

    expect(end).toEqual({ reason: 'step_limit' });
    expect(totals.stepsUsed).toBe(3);
    expect(steps.model).toHaveLength(3);
    expect(steps.tool).toHaveLength(3);
  });

  it('stops at the output-token limit, and never asks for more than is left', async () => {
    const { llm, run } = setup(
      Array.from({ length: 5 }, () => ({
        ...call('search_places', { category: 'park' }),
        usage: { outputTokens: 600 },
      })),
      { settings: { maxOutputTokensPerRun: 1000, maxOutputTokensPerCall: 800 } },
    );
    const { end, totals } = await run();

    expect(end).toEqual({ reason: 'token_limit' });
    expect(totals.outputTokens).toBe(1200);
    expect(llm.requests.map((request) => request.maxOutputTokens)).toEqual([800, 400]);
  });

  it('stops at the time limit, cancelling the slow model request', async () => {
    vi.useFakeTimers();
    const llm = hangingLlm();
    const steps = recorder();
    const result = runAgentLoop(START, CONTEXT, {
      llm,
      tools: toolRegistry([searchTool, finishTool]),
      recorder: steps.recorder,
      settings: { ...AGENT_SETTINGS, timeLimitMs: 120_000 },
      signal: new AbortController().signal,
    });

    await vi.advanceTimersByTimeAsync(119_999);
    expect(llm.requests[0]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect((await result).end).toEqual({ reason: 'time_limit' });
    expect(llm.requests[0]?.signal?.aborted).toBe(true);
    expect(steps.model).toHaveLength(0);
  });
});

describe('stopping', () => {
  it('stops when a member presses stop during a model request', async () => {
    const controller = new AbortController();
    const llm = hangingLlm();
    const result = runAgentLoop(START, CONTEXT, {
      llm,
      tools: toolRegistry([finishTool]),
      recorder: recorder().recorder,
      settings: AGENT_SETTINGS,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(llm.requests).toHaveLength(1));
    controller.abort('user_stop');

    expect((await result).end).toEqual({ reason: 'user_stop' });
  });

  it('stops during a slow tool without waiting for it', async () => {
    const controller = new AbortController();
    let started = false;
    const { steps, run } = setup([call('slow_tool')], {
      tools: [
        customTool('slow_tool', () => {
          started = true;
          return new Promise<ToolOutcome>(() => undefined); // never settles
        }),
      ],
      signal: controller.signal,
    });
    const result = run();
    await vi.waitFor(() => expect(started).toBe(true));
    controller.abort('user_stop');

    expect((await result).end).toEqual({ reason: 'user_stop' });
    expect(steps.tool).toHaveLength(0);
  });

  it('reports a server shutdown as such, not as a member stopping it', async () => {
    const controller = new AbortController();
    controller.abort('server_shutdown');
    const { llm, run } = setup([call('finish', { summary: 'x', cannotBeDone: false })], {
      signal: controller.signal,
    });

    expect((await run()).end).toEqual({ reason: 'server_shutdown' });
    expect(llm.requests).toHaveLength(0);
  });
});

describe('failures', () => {
  it('tells the model when a data service fails, and the run goes on', async () => {
    const { llm, steps, run } = setup(
      [
        call('search_places'),
        call('finish', { summary: 'Planned without new places.', cannotBeDone: false }),
      ],
      {
        tools: [
          customTool('search_places', () =>
            Promise.reject(new ProviderError('nominatim', 'timeout', 'Nominatim timed out')),
          ),
          finishTool,
        ],
      },
    );
    expect((await run()).end.reason).toBe('finished');
    expect(lastToolResult(llm.requests[1]!)).toEqual({
      error: {
        code: 'service_unavailable',
        message:
          'A data service (nominatim) is unavailable right now (timeout). Try again later in the run, or plan without it.',
      },
    });
    expect(steps.tool[0]?.ok).toBe(false);
  });

  it('passes our own refusals (such as an unknown place) to the model as errors', async () => {
    const { llm, run } = setup(
      [call('save_draft_plan'), call('finish', { summary: 'Done.', cannotBeDone: false })],
      {
        tools: [
          customTool('save_draft_plan', () =>
            Promise.reject(
              new AppError(
                422,
                'UNKNOWN_PLACE',
                'Some place IDs do not belong to any known place.',
                {
                  placeIds: ['x'],
                },
              ),
            ),
          ),
          finishTool,
        ],
      },
    );
    await run();
    expect(lastToolResult(llm.requests[1]!)).toEqual({
      error: {
        code: 'unknown_place',
        message: 'Some place IDs do not belong to any known place.',
        details: { placeIds: ['x'] },
      },
    });
  });

  it('lets a bug in a tool end the run (the runner records it as an internal error)', async () => {
    const { run } = setup([call('broken')], {
      tools: [customTool('broken', () => Promise.reject(new TypeError('a bug')))],
    });
    await expect(run()).rejects.toThrow('a bug');
  });

  it('ends with llm_error when the model service refuses the key, recording the attempt', async () => {
    const { steps, run } = setup([
      new LlmError('auth', 'Groq refused the API key.', { status: 401 }),
    ]);
    const { end, totals } = await run();

    expect(end).toEqual({
      reason: 'llm_error',
      error: 'The language model service failed (auth).',
    });
    expect(totals.stepsUsed).toBe(0);
    expect(steps.model[0]).toMatchObject({ stepNo: 1, ok: false, error: { kind: 'auth' } });
  });

  it('waits out a short rate limit and goes on, without counting it as a step', async () => {
    vi.useFakeTimers();
    const { llm, run } = setup([
      new LlmError('rate_limited', "Groq's rate limit was reached.", {
        status: 429,
        retryAfterMs: 2_000,
      }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    const result = run();

    await vi.advanceTimersByTimeAsync(1_999);
    expect(llm.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    const { end, totals } = await result;
    expect(end.reason).toBe('finished');
    expect(totals.stepsUsed).toBe(1);
  });

  it('gives up when the rate limit asks for a longer wait than the run allows', async () => {
    const { run } = setup(
      [
        new LlmError('rate_limited', "Groq's rate limit was reached.", {
          status: 429,
          retryAfterMs: 60_000,
        }),
      ],
      { settings: { maxRateLimitWaitMs: 30_000 } },
    );
    expect((await run()).end).toEqual({
      reason: 'llm_error',
      error: 'The language model service failed (rate_limited).',
    });
  });
});

describe('the size of each request (D59)', () => {
  it('estimates characters ÷ 2.5 plus 15 per message, on top of a known count', () => {
    const user: LlmMessage = { role: 'user', content: 'x'.repeat(100) };
    // 100 characters + "[]" for no tools = 102 → 41 tokens, plus 15 for the message.
    expect(estimateInputTokens([user], [], null)).toBe(56);

    const added: LlmMessage[] = [
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'c1', name: 'search_places', arguments: '{"category":"castle"}' }],
      },
      { role: 'tool', toolCallId: 'c1', name: 'search_places', content: 'y'.repeat(166) },
    ];
    // Only the messages after the 1 already counted: 13 + 21 + 13 + 166 = 213 characters
    // → 86 tokens, plus 2 × 15.
    expect(estimateInputTokens([user, ...added], [], { tokens: 1000, messageCount: 1 })).toBe(1116);
  });

  it("builds each estimate on the provider's count for the last answered request", async () => {
    const { llm, run } = setup([
      { ...call('search_places', { category: 'park' }), usage: { inputTokens: 1000 } },
      new LlmError('rate_limited', 'slow down', { retryAfterMs: 0 }),
      call('finish', { summary: 'Done.', cannotBeDone: false }),
    ]);
    expect((await run()).end.reason).toBe('finished');

    const [first, second, third] = llm.requests;
    expect(first?.estimatedInputTokens).toBe(estimateInputTokens(START, first!.tools, null));
    const expected = estimateInputTokens(second!.messages, second!.tools, {
      tokens: 1000,
      messageCount: START.length,
    });
    expect(second?.estimatedInputTokens).toBe(expected);
    expect(expected).toBeGreaterThan(1000);
    expect(expected).toBeLessThan(1100);
    // A refused request changes nothing: the retry carries the same estimate.
    expect(third?.estimatedInputTokens).toBe(expected);
  });
});

describe('repeated calls to a limited tool (D60)', () => {
  const limitedSearch = (run: () => Promise<ToolOutcome>) =>
    defineTool({
      name: 'search_places',
      description: 'Fake search.',
      args: z.strictObject({
        category: z.enum(['museum', 'park']),
        near: z.string().optional(),
      }),
      run,
    });

  it('answers an exact repeat without running it or counting it', async () => {
    const run = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: { places: [] } }));
    const {
      llm,
      steps,
      run: runLoop,
    } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'park' }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      {
        tools: [limitedSearch(run), finishTool],
        settings: { maxCallsPerRun: { search_places: 2 } },
      },
    );
    expect((await runLoop()).end.reason).toBe('finished');

    // The repeat did not use up the limit of 2: the park search still ran.
    expect(run).toHaveBeenCalledTimes(2);
    expect(steps.tool.map((step) => step.ok)).toEqual([true, false, true, true]);
    expect(lastToolResult(llm.requests[2]!)).toMatchObject({
      error: { code: 'repeated_call', message: expect.stringContaining('not counted') },
    });
  });

  it('treats the same arguments in another order as a repeat', async () => {
    const run = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: { places: [] } }));
    const { steps, run: runLoop } = setup(
      [
        call('search_places', { category: 'museum', near: 'gate' }),
        call('search_places', { near: 'gate', category: 'museum' }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      {
        tools: [limitedSearch(run), finishTool],
        settings: { maxCallsPerRun: { search_places: 5 } },
      },
    );
    await runLoop();
    expect(run).toHaveBeenCalledTimes(1);
    expect(steps.tool[1]?.result).toMatchObject({ error: { code: 'repeated_call' } });
  });

  it('lets a call the tool answered with an error be made again', async () => {
    const run = vi
      .fn<() => Promise<ToolOutcome>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'not_found', message: 'Nothing.' } })
      .mockResolvedValue({ ok: true, result: { places: [] } });
    const { steps, run: runLoop } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'museum' }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      {
        tools: [limitedSearch(run), finishTool],
        settings: { maxCallsPerRun: { search_places: 5 } },
      },
    );
    await runLoop();
    expect(run).toHaveBeenCalledTimes(2);
    expect(steps.tool.map((step) => step.ok)).toEqual([false, true, true]);
  });

  it('lets a call that failed be made again, counting both', async () => {
    const run = vi
      .fn<() => Promise<ToolOutcome>>()
      .mockRejectedValueOnce(new ProviderError('nominatim', 'timeout', 'Nominatim timed out'))
      .mockResolvedValue({ ok: true, result: { places: [] } });
    const { steps, run: runLoop } = setup(
      [
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'museum' }),
        call('search_places', { category: 'park' }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      {
        tools: [limitedSearch(run), finishTool],
        settings: { maxCallsPerRun: { search_places: 2 } },
      },
    );
    await runLoop();

    expect(run).toHaveBeenCalledTimes(2);
    expect(steps.tool.map((step) => step.ok)).toEqual([false, true, false, true]);
    expect(steps.tool[2]?.result).toMatchObject({ error: { code: 'tool_limit' } });
  });

  it('leaves tools without a per-run limit alone: the same save runs twice', async () => {
    const save = vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, result: { errors: [] } }));
    const { run: runLoop } = setup(
      [
        call('save_draft_plan', { items: ['p-museum'] }),
        call('save_draft_plan', { items: ['p-museum'] }),
        call('finish', { summary: 'Done.', cannotBeDone: false }),
      ],
      {
        tools: [
          defineTool({
            name: 'save_draft_plan',
            description: 'Fake save.',
            args: z.strictObject({ items: z.array(z.string()).min(1) }),
            run: save,
          }),
          finishTool,
        ],
      },
    );
    await runLoop();
    expect(save).toHaveBeenCalledTimes(2);
  });
});
