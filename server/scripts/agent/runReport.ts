import type { RunView, StepView } from '../../src/agent/runner.ts';
import { printable } from '../plans/planTool.ts';

/*
 * A recorded agent run as plain text, for a human to read (the Phase 4 checkpoint). Model
 * output and map text are untrusted: control characters are replaced, long values cut.
 */

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const json = (value: unknown, max: number) => printable(cut(JSON.stringify(value), max));

function seconds(run: RunView): string {
  if (run.finishedAt === null) return 'still running';
  const ms = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  return `${(ms / 1000).toFixed(1)} s`;
}

function modelLine(step: StepView): string[] {
  const summary = (step.result ?? {}) as {
    finishReason?: string;
    toolCalls?: string[];
    content?: string | null;
    usage?: {
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number | null;
      reasoningTokens: number | null;
    };
    error?: { kind: string; message: string };
    waitedMs?: number;
  };
  if (summary.error) {
    return [
      `#${step.stepNo} model  FAILED  ${step.latencyMs} ms  ${summary.error.kind}: ${printable(summary.error.message)}`,
    ];
  }
  const usage = summary.usage;
  const tokens = usage
    ? `tokens in ${usage.inputTokens} (cached ${usage.cachedTokens ?? '?'}), out ${usage.outputTokens} (reasoning ${usage.reasoningTokens ?? '?'})`
    : '';
  const waited = summary.waitedMs
    ? `  (waited ${(summary.waitedMs / 1000).toFixed(1)} s for the token limit)`
    : '';
  const lines = [
    `#${step.stepNo} model  ${step.latencyMs} ms  ${summary.finishReason ?? '?'} -> ${(summary.toolCalls ?? []).join(', ') || 'no tool'}  ${tokens}${waited}`,
  ];
  if (step.reasoning)
    lines.push(`    reasoning: ${printable(cut(step.reasoning.replace(/\s+/g, ' '), 600))}`);
  if (summary.content)
    lines.push(`    text: ${printable(cut(summary.content.replace(/\s+/g, ' '), 600))}`);
  return lines;
}

export function describeRun(run: RunView & { steps: StepView[] }): string {
  const lines = [
    `Run ${run.id} on trip ${run.tripId}`,
    `${run.status} (${run.stopReason ?? 'running'})${run.error ? `: ${printable(run.error)}` : ''}`,
    `${run.stepsUsed} model replies, ${run.inputTokens} input and ${run.outputTokens} output tokens, ${seconds(run)}`,
    '',
  ];
  for (const step of run.steps) {
    if (step.kind === 'model') {
      lines.push(...modelLine(step));
    } else {
      lines.push(
        `#${step.stepNo} tool   ${step.ok ? 'ok    ' : 'FAILED'}  ${step.latencyMs} ms  ${printable(step.toolName ?? '?')}`,
      );
      lines.push(`    args: ${json(step.args, 800)}`);
      lines.push(`    result: ${json(step.result, 1200)}`);
    }
  }
  return lines.join('\n');
}
