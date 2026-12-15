import { AppError } from '../http/errors.ts';
import { ProviderError } from '../providers/errors.ts';
import {
  estimateInputTokens,
  LlmError,
  type LlmMessage,
  type LlmReply,
  type LlmToolCall,
} from './llm.ts';
import type { LlmClient } from './llm.ts';
import { CUT_OFF_NOTE, MALFORMED_TOOL_CALL_NOTE, repliesLeftNote } from './prompt.ts';
import type { AgentSettings } from './settings.ts';
import type { ToolRegistry } from './tools/index.ts';
import type { ArgumentIssue, JsonValue, ToolContext, ToolOutcome } from './tools/tool.ts';

/*
 * The agent loop (PLAN.md section 9), written by hand, no framework:
 *
 *   messages = [system prompt, trip context + member request]
 *   repeat until a stop condition:
 *     reply = model(messages, tools); record it
 *     no tool calls -> the reply is the answer; done
 *     for each tool call: check the arguments against the tool's schema, run the handler,
 *       record it, append the result
 *
 * Stop conditions: finish called, plain-text answer, step limit, output-token limit, time
 * limit, the stop button, server shutdown, or a language model failure.
 *
 * The conversation only ever grows at the end. That keeps each request's start identical
 * to the previous one, so Groq's prompt cache serves it (P4).
 *
 * Everything the loop needs is passed in, so tests drive it with a scripted model and fake
 * tools, and nothing here touches the database.
 */

export type StopReason =
  | 'finished'
  | 'replied'
  | 'step_limit'
  | 'time_limit'
  | 'token_limit'
  | 'user_stop'
  | 'server_shutdown'
  | 'llm_error';

export interface LoopEnd {
  reason: StopReason;
  /** The message to the group (finished, replied). */
  summary?: string;
  /** What went wrong (llm_error). Our own words, never model or member text. */
  error?: string;
}

export interface RunTotals {
  stepsUsed: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelStepRecord {
  stepNo: number;
  ok: boolean;
  latencyMs: number;
  reply?: LlmReply;
  error?: { kind: string; message: string };
  totals: RunTotals;
}

export interface ToolStepRecord {
  stepNo: number;
  toolName: string;
  /** The arguments as parsed JSON, or the raw text when they were not JSON. */
  args: JsonValue;
  ok: boolean;
  /** Exactly what the model was shown. */
  result: JsonValue;
  latencyMs: number;
}

/** Where steps go: the runner stores them and tells the browser; tests collect them. */
export interface StepRecorder {
  modelStep(step: ModelStepRecord): Promise<void>;
  toolStep(step: ToolStepRecord): Promise<void>;
}

export interface LoopDeps {
  llm: LlmClient;
  tools: ToolRegistry;
  recorder: StepRecorder;
  settings: AgentSettings;
  /** Aborted by the stop button ("user_stop") or a server shutdown ("server_shutdown"). */
  signal: AbortSignal;
}

/** Used when a 429 does not say how long to wait (the evaluation's baseline uses it too). */
export const DEFAULT_RATE_LIMIT_WAIT_MS = 10_000;

/** Replies left when the model is told to save and finish (D55): a save, a fix, finish. */
const REPLIES_LEFT_WARNING = 3;

class LoopAborted extends Error {
  override name = 'LoopAborted';
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new LoopAborted());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LoopAborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Settles with the promise, or rejects as soon as the signal aborts (the work may go on). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new LoopAborted());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** Keeps a stored value small: the model's text is unbounded. */
function boundedText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function parseArguments(raw: string): { ok: true; value: unknown } | { ok: false } {
  if (raw.trim() === '') return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

const failed = (code: string, message: string, details?: JsonValue): ToolOutcome => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** Per-run limits for some tools, and the calls they have answered (D50, D60). */
interface Allowance {
  limits: AgentSettings['maxCallsPerRun'];
  used: Map<string, number>;
  /** Tool name and arguments of every limited call that worked. */
  answered: Set<string>;
}

/**
 * Runs one tool call: unknown names and invalid arguments become error results the model
 * can read and correct. Expected failures (a data service down, an unknown place) do too;
 * anything else is a bug and ends the run.
 */
async function runToolCall(
  call: LlmToolCall,
  tools: ToolRegistry,
  context: ToolContext,
  signal: AbortSignal,
  allowance: Allowance,
): Promise<{ args: JsonValue; outcome: ToolOutcome }> {
  const parsedJson = parseArguments(call.arguments);
  const args: JsonValue = parsedJson.ok
    ? (JSON.parse(JSON.stringify(parsedJson.value ?? null)) as JsonValue)
    : { unparsed: boundedText(call.arguments, 2000) };

  const tool = tools.get(call.name);
  if (!tool) {
    return {
      args,
      outcome: failed(
        'unknown_tool',
        `There is no tool named "${boundedText(call.name, 60)}". Use one of: ${tools.names.join(', ')}.`,
      ),
    };
  }
  if (!parsedJson.ok) {
    return { args, outcome: failed('invalid_arguments', 'The arguments are not valid JSON.') };
  }
  const parsed = tool.parse(parsedJson.value);
  if (!parsed.ok) {
    const issues: ArgumentIssue[] = parsed.issues;
    return {
      args,
      outcome: failed(
        'invalid_arguments',
        "The arguments do not match the tool's schema. Fix them and call it again.",
        { issues: issues.map((issue) => ({ path: issue.path, message: issue.message })) },
      ),
    };
  }

  // Only valid calls count: an invalid one never reaches a service.
  const limit = allowance.limits[call.name];
  // An exact repeat of a limited call that worked is not run and not counted: its result is
  // already in the conversation, and it would only be a cache hit (D60). Runs 5 and 6 spent
  // 1 and 2 of their 5 searches repeating `castle`. Zod builds the parsed arguments in the
  // schema's key order, so the same arguments give the same text (a test checks this).
  const key = `${call.name}:${JSON.stringify(parsed.args)}`;
  if (limit !== undefined && allowance.answered.has(key)) {
    return {
      args,
      outcome: failed(
        'repeated_call',
        `You already made this exact ${call.name} call in this run; its result is above. It was not counted against the limit. Use different arguments, or continue with what you have.`,
      ),
    };
  }
  const used = allowance.used.get(call.name) ?? 0;
  if (limit !== undefined && used >= limit) {
    return {
      args,
      outcome: failed(
        'tool_limit',
        `${call.name} can be used at most ${limit} times per run. Continue with what you have found.`,
      ),
    };
  }
  allowance.used.set(call.name, used + 1);

  try {
    const outcome = await untilAborted(tool.run(context, parsed.args), signal);
    // Only a call that worked: after a failure, the same call may be worth trying again.
    if (limit !== undefined && outcome.ok) allowance.answered.add(key);
    return { args, outcome };
  } catch (error) {
    if (error instanceof ProviderError) {
      return {
        args,
        outcome: failed(
          'service_unavailable',
          `A data service (${error.provider}) is unavailable right now (${error.kind}). Try again later in the run, or plan without it.`,
        ),
      };
    }
    // Refusals our own services raise for bad input, such as UNKNOWN_PLACE (422).
    if (error instanceof AppError && error.status < 500) {
      return {
        args,
        outcome: failed(
          error.code.toLowerCase(),
          error.message,
          JSON.parse(JSON.stringify(error.details ?? null)) as JsonValue,
        ),
      };
    }
    throw error;
  }
}

export async function runAgentLoop(
  initial: readonly LlmMessage[],
  context: ToolContext,
  deps: LoopDeps,
): Promise<{ end: LoopEnd; totals: RunTotals }> {
  const { llm, tools, recorder, settings } = deps;
  const messages: LlmMessage[] = [...initial];
  const totals: RunTotals = { stepsUsed: 0, inputTokens: 0, outputTokens: 0 };
  const allowance: Allowance = {
    limits: settings.maxCallsPerRun,
    used: new Map(),
    answered: new Set(),
  };
  // The provider's input count for the last answered request, and the messages it held:
  // the base for estimating the next request's size (D59).
  let lastInput: { tokens: number; messageCount: number } | null = null;
  let warnedAboutReplies = false;
  let planSaved = false;
  let stepNo = 0;

  // One signal for everything that can stop the run mid-request: the caller's (stop
  // button, shutdown) and the run's time limit.
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(deps.signal.reason);
  if (deps.signal.aborted) onOuterAbort();
  else deps.signal.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => controller.abort('time_limit'), settings.timeLimitMs);
  const signal = controller.signal;

  const halted = (): LoopEnd | null => {
    if (!signal.aborted) return null;
    const reason: unknown = signal.reason;
    if (reason === 'time_limit' || reason === 'server_shutdown') return { reason };
    return { reason: 'user_stop' };
  };
  const done = (end: LoopEnd) => ({ end, totals: { ...totals } });

  try {
    for (;;) {
      const stop = halted();
      if (stop) return done(stop);
      if (totals.stepsUsed >= settings.maxSteps) return done({ reason: 'step_limit' });
      const outputLeft = settings.maxOutputTokensPerRun - totals.outputTokens;
      if (outputLeft <= 0) return done({ reason: 'token_limit' });
      const repliesLeft = settings.maxSteps - totals.stepsUsed;
      if (!warnedAboutReplies && totals.stepsUsed > 0 && repliesLeft <= REPLIES_LEFT_WARNING) {
        // Appended, never edited in: earlier messages stay as they were (D45).
        messages.push({
          role: 'user',
          content: repliesLeftNote(repliesLeft, settings.toolsWhenRepliesLow),
        });
        warnedAboutReplies = true;
      }

      const started = performance.now();
      const messageCount = messages.length;
      let reply: LlmReply;
      try {
        reply = await llm.complete({
          messages,
          tools: tools.specs,
          maxOutputTokens: Math.min(settings.maxOutputTokensPerCall, outputLeft),
          estimatedInputTokens: estimateInputTokens(messages, tools.specs, lastInput),
          signal,
        });
      } catch (error) {
        const stopped = halted();
        if (stopped) return done(stopped);
        if (!(error instanceof LlmError)) throw error;

        stepNo += 1;
        // A malformed tool call still cost a model reply.
        if (error.kind === 'malformed_tool_call') totals.stepsUsed += 1;
        await recorder.modelStep({
          stepNo,
          ok: false,
          latencyMs: Math.round(performance.now() - started),
          error: { kind: error.kind, message: error.message },
          totals: { ...totals },
        });

        if (error.kind === 'malformed_tool_call') {
          messages.push({ role: 'user', content: MALFORMED_TOOL_CALL_NOTE });
          continue;
        }
        if (error.kind === 'rate_limited') {
          const waitMs = error.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS;
          if (waitMs <= settings.maxRateLimitWaitMs) {
            try {
              await abortableSleep(waitMs, signal);
            } catch {
              return done(halted() ?? { reason: 'user_stop' });
            }
            continue;
          }
        }
        return done({
          reason: 'llm_error',
          error: `The language model service failed (${error.kind}).`,
        });
      }

      lastInput = { tokens: reply.usage.inputTokens, messageCount };
      totals.stepsUsed += 1;
      totals.inputTokens += reply.usage.inputTokens;
      totals.outputTokens += reply.usage.outputTokens;
      stepNo += 1;
      await recorder.modelStep({
        stepNo,
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        reply,
        totals: { ...totals },
      });
      messages.push({ role: 'assistant', content: reply.content, toolCalls: reply.toolCalls });

      if (reply.toolCalls.length === 0) {
        if (reply.finishReason === 'length') {
          messages.push({ role: 'user', content: CUT_OFF_NOTE });
          continue;
        }
        return done({ reason: 'replied', summary: (reply.content ?? '').trim() });
      }

      let finishSummary: string | undefined;
      for (const [index, call] of reply.toolCalls.entries()) {
        const stop = halted();
        if (stop) return done(stop);
        const toolStarted = performance.now();

        let args: JsonValue = null;
        let outcome: ToolOutcome;
        if (index >= settings.maxToolCallsPerReply) {
          outcome = failed(
            'too_many_calls',
            'Too many tool calls in one reply; call fewer at once.',
          );
        } else if (finishSummary !== undefined) {
          outcome = failed('after_finish', 'The run already ended with finish.');
        } else if (warnedAboutReplies && !settings.toolsWhenRepliesLow.includes(call.name)) {
          outcome = failed(
            'replies_running_out',
            `Few replies are left: only ${settings.toolsWhenRepliesLow.join(' and ')} are answered now.`,
          );
        } else if (!planSaved && settings.lockedUntilSaved.tools.includes(call.name)) {
          outcome = failed(
            'save_first',
            `Save a draft with ${settings.lockedUntilSaved.unlockedBy} first: its report gives the travel time of every leg and the rain warnings. Afterwards, use ${call.name} only for a specific doubt.`,
          );
        } else {
          try {
            ({ args, outcome } = await runToolCall(call, tools, context, signal, allowance));
          } catch (error) {
            if (error instanceof LoopAborted) return done(halted() ?? { reason: 'user_stop' });
            throw error;
          }
        }

        const shown: JsonValue = outcome.ok ? outcome.result : { error: { ...outcome.error } };
        stepNo += 1;
        await recorder.toolStep({
          stepNo,
          toolName: call.name,
          args,
          ok: outcome.ok,
          result: shown,
          latencyMs: Math.round(performance.now() - toolStarted),
        });
        // Every call gets an answer, or the provider refuses the next request.
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(shown),
        });
        if (outcome.ok && outcome.finishSummary !== undefined)
          finishSummary = outcome.finishSummary;
        if (outcome.ok && call.name === settings.lockedUntilSaved.unlockedBy) planSaved = true;
      }
      if (finishSummary !== undefined) return done({ reason: 'finished', summary: finishSummary });
    }
  } finally {
    clearTimeout(timer);
    deps.signal.removeEventListener('abort', onOuterAbort);
  }
}
