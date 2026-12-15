import {
  LlmError,
  type LlmClient,
  type LlmReply,
  type LlmRequest,
  type LlmToolCall,
} from '../../src/agent/llm.ts';

/*
 * A scripted language model (PLAN.md section 9): each request gets the next reply from a
 * fixed list, so agent tests are deterministic and never call Groq. Every request is kept,
 * so tests can check exactly what the model was sent.
 */

export interface ScriptedReply {
  /** Tool calls: arguments as an object (sent as JSON) or as raw text. */
  calls?: { name: string; args?: unknown; id?: string }[];
  content?: string | null;
  reasoning?: string | null;
  finishReason?: string;
  usage?: Partial<LlmReply['usage']>;
  waitedMs?: number;
}

export type ScriptStep =
  | ScriptedReply
  | LlmError
  /** Computes the reply from the request (to read a plan ID from a tool result, say). */
  | ((request: LlmRequest) => ScriptedReply | Promise<ScriptedReply>);

let callCounter = 0;

/** A tool call step: `call('search_places', { category: 'museum' })`. */
export const call = (name: string, args: unknown = {}): ScriptedReply => ({
  calls: [{ name, args }],
});

function toReply(step: ScriptedReply): LlmReply {
  const toolCalls: LlmToolCall[] = (step.calls ?? []).map((scripted) => {
    callCounter += 1;
    return {
      id: scripted.id ?? `call_${callCounter}`,
      name: scripted.name,
      arguments:
        typeof scripted.args === 'string' ? scripted.args : JSON.stringify(scripted.args ?? {}),
    };
  });
  return {
    content: step.content ?? null,
    reasoning: step.reasoning ?? null,
    toolCalls,
    finishReason: step.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
    usage: {
      inputTokens: 100,
      outputTokens: 50,
      cachedTokens: null,
      reasoningTokens: null,
      ...step.usage,
    },
    ...(step.waitedMs === undefined ? {} : { waitedMs: step.waitedMs }),
  };
}

export interface ScriptedLlm extends LlmClient {
  requests: LlmRequest[];
  /** Steps not used yet. */
  remaining(): number;
}

export function scriptedLlm(...script: ScriptStep[]): ScriptedLlm {
  const steps = [...script];
  const requests: LlmRequest[] = [];
  return {
    model: 'scripted-test-model',
    requests,
    remaining: () => steps.length,
    async complete(request) {
      // A copy: the loop keeps appending to its own array.
      requests.push({ ...request, messages: [...request.messages] });
      const step = steps.shift();
      if (step === undefined) throw new Error('scriptedLlm: the script has no more replies');
      if (step instanceof LlmError) throw step;
      const scripted = typeof step === 'function' ? await step(request) : step;
      return toReply(scripted);
    },
  };
}

/** A model that waits until the request is aborted (a slow reply), then fails like the SDK. */
export function hangingLlm(): ScriptedLlm {
  const requests: LlmRequest[] = [];
  return {
    model: 'hanging-test-model',
    requests,
    remaining: () => Infinity,
    complete(request) {
      requests.push(request);
      return new Promise((_resolve, reject) => {
        const abort = () => reject(new LlmError('aborted', 'The request was cancelled.'));
        if (request.signal?.aborted) abort();
        request.signal?.addEventListener('abort', abort, { once: true });
      });
    },
  };
}

/** The JSON a tool returned to the model, from the request after that tool call. */
export function lastToolResult(request: LlmRequest): unknown {
  const message = request.messages.at(-1);
  if (message?.role !== 'tool') throw new Error('The last message is not a tool result');
  return JSON.parse(message.content) as unknown;
}

/** A model that calls finish at once, every time: for tests about routes, not planning. */
export function finishingLlm(): ScriptedLlm {
  const requests: LlmRequest[] = [];
  return {
    model: 'finishing-test-model',
    requests,
    remaining: () => Infinity,
    complete(request) {
      requests.push(request);
      return Promise.resolve(toReply(call('finish', { summary: 'Done.', cannotBeDone: false })));
    },
  };
}
