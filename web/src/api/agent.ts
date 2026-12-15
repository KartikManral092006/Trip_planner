import { apiFetch } from './client.ts';

/*
 * The Assistant tab's calls (server/src/routes/agent.ts, messages.ts). A run is one go of
 * the planning assistant; its steps are the model's replies and the tools it used, in order.
 *
 * Messages, tool arguments and tool results come from members, the language model and map
 * data. All of it is untrusted text: the page shows it as text, never as HTML.
 */

export type RunStatus = 'running' | 'succeeded' | 'stopped' | 'failed';

/** Why a run ended (AgentStopReason in server/prisma/schema.prisma, D46). */
export type StopReason =
  | 'finished'
  | 'replied'
  | 'user_stop'
  | 'step_limit'
  | 'time_limit'
  | 'token_limit'
  | 'llm_error'
  | 'internal_error'
  | 'server_shutdown'
  | 'server_restart';

/** RunView in server/src/agent/runner.ts. */
export interface Run {
  id: string;
  tripId: string;
  trigger: 'user_request' | 'constraint_change' | 'forecast_alert';
  triggeredBy: string | null;
  status: RunStatus;
  /** Null while running. */
  stopReason: StopReason | null;
  error: string | null;
  stepsUsed: number;
  inputTokens: number;
  outputTokens: number;
  startedAt: string;
  finishedAt: string | null;
}

/**
 * StepView in server/src/agent/runner.ts. For a tool step, `args` is what the model sent
 * and `result` what it was shown back; their shapes belong to each tool, so they are read
 * with care (trips/steps.ts).
 */
export interface RunStep {
  stepNo: number;
  kind: 'model' | 'tool';
  toolName: string | null;
  ok: boolean;
  latencyMs: number;
  args: unknown;
  result: unknown;
  reasoning: string | null;
  createdAt: string;
}

export interface RunWithSteps extends Run {
  steps: RunStep[];
}

/** MessageView in server/src/services/messageService.ts. */
export interface TripMessage {
  id: string;
  /** "user": a member's request. "agent": the assistant's summary when a run ends. */
  role: 'user' | 'agent';
  content: string;
  /** Null for the assistant's messages. */
  author: { id: string; displayName: string } | null;
  /** The run a request started, or the run a summary came from. */
  runId: string | null;
  createdAt: string;
}

/** The API's limit on one request to the assistant (multilineText(1000) in routes/agent.ts). */
export const MESSAGE_MAX_LENGTH = 1000;

const tripPath = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;
const runPath = (runId: string) => `/agent/runs/${encodeURIComponent(runId)}`;

export const messagesKey = (tripId: string) => ['trips', tripId, 'messages'] as const;
/** Every run of a trip that the page has read. */
export const runsKey = (tripId: string) => ['trips', tripId, 'runs'] as const;
export const runKey = (tripId: string, runId: string) => [...runsKey(tripId), runId] as const;

/** The newest 100 messages, oldest first. */
export async function listMessages(tripId: string): Promise<TripMessage[]> {
  const path = `${tripPath(tripId)}/messages`;
  return (await apiFetch<{ messages: TripMessage[] }>(path)).messages;
}

/** Owner or editor. The run goes on in the background; its steps arrive as live events. */
export async function startRun(tripId: string, message: string): Promise<Run> {
  const path = `${tripPath(tripId)}/agent/runs`;
  return (await apiFetch<{ run: Run }>(path, { method: 'POST', body: { message } })).run;
}

/**
 * Owner or editor: the Re-plan button (D78). The server writes the request from the reasons
 * and answers 409 REPLAN_NOT_NEEDED when there are none any more.
 */
export async function startReplan(tripId: string): Promise<Run> {
  const path = `${tripPath(tripId)}/agent/runs`;
  return (await apiFetch<{ run: Run }>(path, { method: 'POST', body: { replan: true } })).run;
}

export async function getRun(runId: string): Promise<RunWithSteps> {
  return (await apiFetch<{ run: RunWithSteps }>(runPath(runId))).run;
}

/** Owner or editor. Answers once the run has really stopped. */
export async function stopRun(runId: string): Promise<Run> {
  return (await apiFetch<{ run: Run }>(`${runPath(runId)}/stop`, { method: 'POST' })).run;
}
