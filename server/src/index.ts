import { currentRuntime, runtimeProblem } from './runtime.ts';

/*
 * Entry point. It has no static import of the app, on purpose: Node links every static
 * import before running any code, so on a Node.js too old for the server the process
 * would die with a confusing link error before a check here could explain it. The check
 * runs first; main.ts, and everything it imports, is loaded only once it passes.
 */

const problem = runtimeProblem(currentRuntime());

if (problem === null) {
  await import('./main.ts');
} else {
  process.stderr.write(`${problem}\n`);
  process.exitCode = 1;
}
