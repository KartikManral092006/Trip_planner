/*
 * The agent's limits (PLAN.md section 9). The step limit is PLAN.md's default. The time
 * limit is longer than PLAN.md's 120 s because runs wait for Groq's 8,000 tokens per minute
 * (D54). The token and daily numbers are first guesses, not measurements (D48).
 */

export interface AgentSettings {
  /** Model replies per run. */
  maxSteps: number;
  /** Wall time per run, including waits for the language model's rate limit. */
  timeLimitMs: number;
  /** Output tokens per run, reasoning included. */
  maxOutputTokensPerRun: number;
  /**
   * Output tokens per model reply. Groq's default for reasoning models (1024) is too small
   * for a plan. The Groq client sends less when the conversation is large, to fit its
   * per-minute token limit (D59).
   */
  maxOutputTokensPerCall: number;
  /** Tool calls handled from one model reply; more are answered with an error. */
  maxToolCallsPerReply: number;
  /**
   * Valid calls per run, for tools that can reach a public service with a usage policy.
   * search_places: Nominatim forbids systematic queries, so one run cannot sweep the 21
   * categories (D50); 5 also keeps replies for saving and fixing the plan (D56).
   * get_travel_time: the save report already lists every leg; this is for comparing walking
   * and driving on a few legs (D57).
   * propose_options: one question to the group per run, so a run cannot fill the Assistant
   * tab with votes (D77).
   */
  maxCallsPerRun: Readonly<Partial<Record<string, number>>>;
  /**
   * Tools refused until `unlockedBy` has worked once (D56): the saved plan's report already
   * gives every leg's travel time and the rain warnings. Prompt guidance alone did not stop
   * the model checking each leg before saving (D55).
   */
  lockedUntilSaved: { readonly tools: readonly string[]; readonly unlockedBy: string };
  /** The only tools answered once 3 or fewer replies are left (D56). */
  toolsWhenRepliesLow: readonly string[];
  /** Runs one member may start per day (UTC). */
  runsPerUserPerDay: number;
  /**
   * Runs for the whole app per day (UTC). Groq allows about 200,000 tokens a day and a run
   * took 50,000 to 74,000 (measured, D48), so only 2 fit with room to spare.
   */
  runsPerDay: number;
  /**
   * Longest wait for the language model's rate limit before the run gives up. Groq's token
   * window refills fully within a minute, so a longer wait means a daily limit (D54).
   */
  maxRateLimitWaitMs: number;
  /** Characters of the model's reasoning kept per step (decided by the human). */
  reasoningCharsKept: number;
}

export const AGENT_SETTINGS: AgentSettings = {
  maxSteps: 15,
  timeLimitMs: 600_000,
  maxOutputTokensPerRun: 24_000,
  maxOutputTokensPerCall: 4_096,
  maxToolCallsPerReply: 4,
  maxCallsPerRun: { search_places: 5, get_travel_time: 3, propose_options: 1 },
  lockedUntilSaved: { tools: ['get_travel_time', 'get_forecast'], unlockedBy: 'save_draft_plan' },
  toolsWhenRepliesLow: ['save_draft_plan', 'finish'],
  runsPerUserPerDay: 2,
  runsPerDay: 2,
  maxRateLimitWaitMs: 65_000,
  reasoningCharsKept: 2_000,
};
