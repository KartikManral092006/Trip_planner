import { z } from 'zod';
import type { PrismaClient } from '../../db.ts';
import type { RoutingProvider } from '../../providers/routing.ts';
import type { WeatherProvider } from '../../providers/weather.ts';
import type { PlaceService } from '../../services/placeService.ts';
import type { PlanService } from '../../services/planService.ts';
import type { ProposalService } from '../../services/proposalService.ts';
import type { LlmToolSpec } from '../llm.ts';
import type { PlaceRefs } from '../placeRefs.ts';

/*
 * What every agent tool is: a name, a description for the model, a Zod schema for its
 * arguments, and a handler. The loop validates arguments against the schema before the
 * handler runs, so handlers only ever see valid input (PLAN.md section 9).
 *
 * Permissions live in the handlers, not in the prompt: every handler is bound to the run's
 * trip and can reach nothing else (D45).
 */

/** What a tool can use. Bound to one run, so a tool cannot touch another trip. */
export interface ToolContext {
  tripId: string;
  runId: string;
  today: Date;
  prisma: PrismaClient;
  placeService: Pick<PlaceService, 'searchPlaces'>;
  planService: Pick<PlanService, 'createDraftPlan' | 'getPlan'>;
  proposalService: Pick<ProposalService, 'createProposal' | 'recentProposals'>;
  routing: RoutingProvider;
  weather: WeatherProvider;
  /** The run's short place IDs: the model never sees or sends a place's UUID (D61). */
  placeRefs: PlaceRefs;
}

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

export interface ToolFailure {
  code: string;
  message: string;
  details?: JsonValue;
}

export type ToolOutcome =
  | { ok: true; result: JsonValue; /** Set by finish: ends the run. */ finishSummary?: string }
  | { ok: false; error: ToolFailure };

export interface ArgumentIssue {
  path: string;
  message: string;
}

/** A tool with its argument type erased, so the registry can hold different tools. */
export interface AgentTool {
  readonly spec: LlmToolSpec;
  parse(raw: unknown): { ok: true; args: unknown } | { ok: false; issues: ArgumentIssue[] };
  run(context: ToolContext, args: unknown): Promise<ToolOutcome>;
}

/**
 * Drops each `pattern` that only restates a `format` (uuid, date). Zod writes a long regular
 * expression for both; the model gains nothing from it, every request pays for it in tokens
 * (D54), and the Zod schema still checks the arguments.
 */
function withoutFormatPatterns(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFormatPatterns);
  if (value === null || typeof value !== 'object') return value;
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) copy[key] = withoutFormatPatterns(child);
  if ('format' in copy) delete copy.pattern;
  return copy;
}

/** The JSON Schema the model sees, from the same Zod schema that checks the arguments. */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  const parameters = withoutFormatPatterns(z.toJSONSchema(schema, { io: 'input' })) as Record<
    string,
    unknown
  >;
  // The model needs the schema itself, not which JSON Schema draft it follows.
  delete parameters.$schema;
  return parameters;
}

export function defineTool<Schema extends z.ZodType>(definition: {
  name: string;
  description: string;
  args: Schema;
  run(context: ToolContext, args: z.output<Schema>): Promise<ToolOutcome>;
}): AgentTool {
  return {
    spec: {
      name: definition.name,
      description: definition.description,
      parameters: toolParameters(definition.args),
    },
    parse(raw) {
      const result = definition.args.safeParse(raw);
      if (result.success) return { ok: true, args: result.data };
      return {
        ok: false,
        issues: result.error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.map(String).join('.') || '(arguments)',
          message: issue.message,
        })),
      };
    },
    // parse() ran first, so the arguments have the schema's output type.
    run: (context, args) => definition.run(context, args as z.output<Schema>),
  };
}

export const failure = (code: string, message: string, details?: JsonValue): ToolOutcome => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});
