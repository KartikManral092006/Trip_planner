import { describe, expect, it } from 'vitest';
import type { RunView, StepView } from '../../src/agent/runner.ts';
import { describeRun } from '../../scripts/agent/runReport.ts';

const RUN: RunView = {
  id: 'run-1',
  tripId: 'trip-1',
  trigger: 'user_request',
  triggeredBy: 'user-1',
  status: 'succeeded',
  stopReason: 'finished',
  error: null,
  stepsUsed: 2,
  inputTokens: 3000,
  outputTokens: 400,
  startedAt: '2026-12-13T10:00:00.000Z',
  finishedAt: '2026-12-13T10:00:12.500Z',
};

const step = (fields: Partial<StepView> & Pick<StepView, 'stepNo' | 'kind'>): StepView => ({
  toolName: null,
  ok: true,
  latencyMs: 900,
  args: null,
  result: null,
  reasoning: null,
  createdAt: '2026-12-13T10:00:01.000Z',
  ...fields,
});

const modelStep = step({
  stepNo: 1,
  kind: 'model',
  reasoning: 'Look for\nparks first.',
  result: {
    finishReason: 'tool_calls',
    toolCalls: ['search_places'],
    content: null,
    usage: { inputTokens: 1500, outputTokens: 200, cachedTokens: 1024, reasoningTokens: null },
  },
});

const toolStep = step({
  stepNo: 2,
  kind: 'tool',
  toolName: 'search_places',
  latencyMs: 40,
  args: { category: 'park' },
  result: { ok: true, places: [] },
});

describe('describeRun', () => {
  it('starts with the outcome, counts and duration', () => {
    const lines = describeRun({ ...RUN, steps: [] }).split('\n');
    expect(lines.slice(0, 3)).toEqual([
      'Run run-1 on trip trip-1',
      'succeeded (finished)',
      '2 model replies, 3000 input and 400 output tokens, 12.5 s',
    ]);
  });

  it('shows the error of a failed run and says when a run is still going', () => {
    const failed = describeRun({
      ...RUN,
      status: 'failed',
      stopReason: 'step_limit',
      error: 'Reached the limit of 15 model replies.',
      steps: [],
    });
    expect(failed).toContain('failed (step_limit): Reached the limit of 15 model replies.');

    const running = describeRun({
      ...RUN,
      status: 'running',
      stopReason: null,
      finishedAt: null,
      steps: [],
    });
    expect(running).toContain('running (running)');
    expect(running).toContain('still running');
  });

  it('shows a model step with its tool calls, tokens and reasoning on one line each', () => {
    const text = describeRun({ ...RUN, steps: [modelStep] });
    expect(text).toContain(
      '#1 model  900 ms  tool_calls -> search_places  tokens in 1500 (cached 1024), out 200 (reasoning ?)',
    );
    expect(text).toContain('    reasoning: Look for parks first.');
  });

  it('shows a tool step with its arguments and result', () => {
    const text = describeRun({ ...RUN, steps: [toolStep, { ...toolStep, stepNo: 3, ok: false }] });
    expect(text).toContain('#2 tool   ok      40 ms  search_places');
    expect(text).toContain('#3 tool   FAILED  40 ms  search_places');
    expect(text).toContain('    args: {"category":"park"}');
    expect(text).toContain('    result: {"ok":true,"places":[]}');
  });

  it('shows a failed model call with its error kind', () => {
    const failedCall = step({
      stepNo: 1,
      kind: 'model',
      ok: false,
      result: { error: { kind: 'rate_limited', message: 'Too many requests' } },
    });
    expect(describeRun({ ...RUN, steps: [failedCall] })).toContain(
      '#1 model  FAILED  900 ms  rate_limited: Too many requests',
    );
  });

  it('replaces control characters in model and map text and cuts long values', () => {
    const text = describeRun({
      ...RUN,
      steps: [
        step({
          stepNo: 1,
          kind: 'model',
          result: {
            finishReason: 'stop',
            toolCalls: [],
            content: `Done\u001b[31m ${'x'.repeat(700)}`,
          },
        }),
        { ...toolStep, toolName: 'search\u0007places', result: { name: 'a'.repeat(2000) } },
      ],
    });
    expect(text.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u);
    expect(text).toContain('text: Done?[31m');
    expect(text).toContain('search?places');
    const textLine = text.split('\n').find((line) => line.startsWith('    text:')) ?? '';
    expect(textLine.length).toBeLessThan(620);
    expect(textLine.endsWith('…')).toBe(true);
    const resultLine = text.split('\n').find((line) => line.startsWith('    result:')) ?? '';
    expect(resultLine.length).toBeLessThan(1220);
  });
});
