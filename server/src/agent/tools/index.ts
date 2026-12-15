import { finishTool } from './finish.ts';
import { getForecastTool } from './getForecast.ts';
import { getTravelTimeTool } from './getTravelTime.ts';
import { getTripContextTool } from './getTripContext.ts';
import { proposeOptionsTool } from './proposeOptions.ts';
import { saveDraftPlanTool } from './saveDraftPlan.ts';
import { searchPlacesTool } from './searchPlaces.ts';
import type { AgentTool } from './tool.ts';

/*
 * The complete allowlist of what the agent can do (PLAN.md section 9). Review it whenever a
 * tool is added (PLAN.md section 15). There is no tool to accept a plan, change members or
 * budgets, delete anything, or message outside the trip. `propose_options` only asks the
 * group to vote; members decide, and the owner still accepts a plan (D45, D77).
 */
export const AGENT_TOOLS: readonly AgentTool[] = [
  getTripContextTool,
  searchPlacesTool,
  getTravelTimeTool,
  getForecastTool,
  saveDraftPlanTool,
  proposeOptionsTool,
  finishTool,
];

export function toolRegistry(tools: readonly AgentTool[] = AGENT_TOOLS) {
  const byName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  return {
    specs: tools.map((tool) => tool.spec),
    names: [...byName.keys()],
    get: (name: string) => byName.get(name),
  };
}

export type ToolRegistry = ReturnType<typeof toolRegistry>;
