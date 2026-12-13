import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, env } from 'prisma/config';

// Prisma 7's CLI does not read .env files itself. Locally the variables live in the
// repository-root .env; in CI they are set in the environment and no file exists.
// Variables already set in the environment win over the file, so tests can point
// DATABASE_URL at the test database.
const rootEnvFile = path.resolve(process.cwd(), '..', '.env');
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') },
});
