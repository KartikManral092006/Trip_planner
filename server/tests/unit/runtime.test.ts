import { describe, expect, it } from 'vitest';
import { currentRuntime, MIN_NODE_VERSION, runtimeProblem } from '../../src/runtime.ts';

describe('runtimeProblem', () => {
  it('accepts a runtime that has crypto.argon2', () => {
    expect(runtimeProblem({ nodeVersion: '26.15.0', hasArgon2: true })).toBeNull();
  });

  it('names the running version, the required one and the fix when argon2 is missing', () => {
    const problem = runtimeProblem({ nodeVersion: '22.23.1', hasArgon2: false });
    expect(problem).toContain('Node.js 22.23.1');
    expect(problem).toContain(`Node.js ${MIN_NODE_VERSION} or newer`);
    expect(problem).toContain('nvm use');
  });
});

describe('currentRuntime', () => {
  it('reports the Node.js running the tests, which must be able to run the server', () => {
    expect(currentRuntime()).toEqual({ nodeVersion: process.versions.node, hasArgon2: true });
  });
});
