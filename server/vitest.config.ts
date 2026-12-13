import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Creates and migrates the test database once (needs Postgres running).
    globalSetup: ['tests/setup/globalSetup.ts'],
    // API test files share one database and empty it between tests, so they must not
    // run at the same time.
    fileParallelism: false,
    hookTimeout: 30_000,
  },
});
