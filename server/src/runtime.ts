import * as nodeCrypto from 'node:crypto';

/*
 * What the server needs from the Node.js it runs on, checked before anything else loads.
 *
 * Password hashing uses `crypto.argon2` (D15), added in Node.js 24.7.0. On an older Node
 * the named import in auth/passwords.ts is rejected while modules are being linked, before
 * any of our code runs, with "does not provide an export named 'argon2'". That message
 * does not say what to do, so index.ts runs this check first and loads the rest after.
 *
 * It tests for the function itself rather than comparing version numbers, because the
 * function is what the code needs (D28).
 */

export const MIN_NODE_VERSION = '24.7.0';

export interface RuntimeFacts {
  nodeVersion: string;
  hasArgon2: boolean;
}

export function currentRuntime(): RuntimeFacts {
  return {
    nodeVersion: process.versions.node,
    // A namespace import gives undefined for a missing export instead of a link error.
    hasArgon2: typeof (nodeCrypto as { argon2?: unknown }).argon2 === 'function',
  };
}

/** Explains why this runtime cannot run the server, or returns null if it can. */
export function runtimeProblem(facts: RuntimeFacts): string | null {
  if (facts.hasArgon2) return null;
  return (
    `Tripwise needs Node.js ${MIN_NODE_VERSION} or newer: password hashing uses ` +
    `crypto.argon2.\nThis is Node.js ${facts.nodeVersion}. The project's version is in ` +
    `.nvmrc; run "nvm use" in this terminal.`
  );
}
