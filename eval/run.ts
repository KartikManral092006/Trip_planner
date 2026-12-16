import { currentRuntime, runtimeProblem } from '../server/src/runtime.ts';

/*
 * `npm run eval` (PLAN.md section 12). Like the server's entry point, it checks the
 * runtime before importing anything that needs it (the evaluation's accounts hash
 * passwords with crypto.argon2), then hands over to cli.ts.
 */

const problem = runtimeProblem(currentRuntime());
if (problem === null) {
  const { main } = await import('./cli.ts');
  process.exitCode = await main(process.argv.slice(2));
} else {
  process.stderr.write(`${problem}\n`);
  process.exitCode = 1;
}
