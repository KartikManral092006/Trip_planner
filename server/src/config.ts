import { z } from 'zod';

/*
 * Environment configuration, parsed once at startup.
 *
 * Failing fast is deliberate: a missing CONTACT_EMAIL would otherwise surface much
 * later as anonymous requests to Nominatim, which its usage policy forbids.
 */

// A .env file writes an unset value as `KEY=` (an empty string). Treat that as "not set"
// so optional keys can stay in .env.example without breaking validation.
const optionalNonEmpty = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  APP_NAME: z.string().trim().min(1),
  CONTACT_EMAIL: z.email(),
  // Provider keys become required in the phase that first uses them.
  ORS_API_KEY: optionalNonEmpty,
  GROQ_API_KEY: optionalNonEmpty,
  LLM_MODEL: optionalNonEmpty,
});

export type Config = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    // Report variable names and the rule that failed, never the received value:
    // a mistyped secret or database password must not end up in logs.
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new ConfigError(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

/**
 * The User-Agent sent to every external data service. Nominatim's policy requires one
 * that identifies the application; stock HTTP-library User-Agents are rejected.
 */
export function buildUserAgent(
  config: Pick<Config, 'APP_NAME' | 'CONTACT_EMAIL'>,
  version: string,
): string {
  return `${config.APP_NAME}/${version} (${config.CONTACT_EMAIL})`;
}
