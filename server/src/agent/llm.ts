/*
 * The language model as the agent loop sees it (PLAN.md section 9). The loop depends on
 * this interface only, so tests drive it with a scripted mock (tests/agent/mockLlm.ts)
 * and the provider can be swapped. The Groq implementation is in llm.groq.ts.
 */

/** A tool call exactly as the model wrote it. `arguments` is raw text that may not even be JSON. */
export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

/** A tool as offered to the model: a name, what it does, and a JSON Schema for its arguments. */
export interface LlmToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from the provider's prompt cache; null when it did not say. */
  cachedTokens: number | null;
  /** Output tokens spent on reasoning; null when it did not say. */
  reasoningTokens: number | null;
}

export interface LlmReply {
  content: string | null;
  /** The model's reasoning text, when the model gives one. */
  reasoning: string | null;
  toolCalls: LlmToolCall[];
  /** "stop", "tool_calls", "length" (cut off by the output limit), ... */
  finishReason: string;
  usage: LlmUsage;
  /** Time spent waiting for the provider's token limit before sending, when there was any. */
  waitedMs?: number;
}

export interface LlmRequest {
  messages: readonly LlmMessage[];
  tools: readonly LlmToolSpec[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface LlmClient {
  /** Which model answers, for the run record. */
  readonly model: string;
  complete(request: LlmRequest): Promise<LlmReply>;
}

export type LlmErrorKind =
  /** The provider's rate limit (HTTP 429). `retryAfterMs` says how long to wait, if known. */
  | 'rate_limited'
  /** Our own daily request quota for the provider is used up. */
  | 'quota'
  /** So many requests are queued that this one would wait too long. */
  | 'busy'
  /** The key is missing, wrong or not allowed (HTTP 401 or 403). */
  | 'auth'
  /** The model wrote a tool call the provider could not parse (Groq: `tool_use_failed`). */
  | 'malformed_tool_call'
  /** Any other refused request (HTTP 4xx): a bug in what we sent. */
  | 'bad_request'
  | 'timeout'
  | 'network'
  /** HTTP 5xx, or Groq's 498 "capacity exceeded". */
  | 'server'
  /** The answer was not the shape we expect: the API may have changed. */
  | 'bad_response'
  /** We cancelled the request (stop button or time limit). */
  | 'aborted';

export class LlmError extends Error {
  override name = 'LlmError';
  readonly kind: LlmErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: LlmErrorKind,
    message: string,
    options: { status?: number; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }

  /** Worth trying the same request again: the failure may be temporary. */
  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network' || this.kind === 'server';
  }
}
