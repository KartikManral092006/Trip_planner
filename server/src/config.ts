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

// What the API and the forecast job (src/jobs/forecastCheck.ts) both need.
const sharedFields = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  APP_NAME: z.string().trim().min(1),
  CONTACT_EMAIL: z.email(),
};

// Where Vite's dev server runs (web/vite.config.ts); the default outside production.
const DEV_SERVER_ORIGIN = 'http://localhost:5173';

const envSchema = z
  .object({
    ...sharedFields,
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // HS256 needs a key at least as long as its 256-bit output (RFC 7518, section 3.2).
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    // The origin browsers see the app on. State-changing requests from any other origin
    // are refused (CSRF protection), and invite links are built from it. Defaults to the
    // Vite dev server outside production; required in production (below).
    APP_ORIGIN: z
      .url({ protocol: /^https?$/ })
      .transform((value) => new URL(value).origin)
      .optional(),
    // Number of reverse proxies in front of the app (0 locally). Needed so rate limits
    // see the client's IP address rather than the proxy's.
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    // May be left out, in production too (D93): travel times are then straight-line
    // estimates, flagged on every leg. Tests never call the service anyway.
    ORS_API_KEY: optionalNonEmpty,
    // The planning assistant's language model (Groq). Without both, the assistant is off
    // and starting a run answers 503; required in production (below).
    GROQ_API_KEY: optionalNonEmpty,
    // A Groq model ID, such as "openai/gpt-oss-120b" (chosen by the human, D45).
    LLM_MODEL: optionalNonEmpty,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // A deployed app must not run without its assistant, or with the dev server's origin:
    // that would refuse every change and put localhost in invite links. A missing
    // openrouteservice key is allowed (D93).
    for (const key of ['APP_ORIGIN', 'GROQ_API_KEY', 'LLM_MODEL'] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'is required in production' });
      }
    }
  })
  .transform((env) => ({ ...env, APP_ORIGIN: env.APP_ORIGIN ?? DEV_SERVER_ORIGIN }));

export type Config = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

// The forecast job reads the database and asks Open-Meteo, nothing else: it needs no
// session secret or model key, and a GitHub Actions run gets only what it uses.
const jobEnvSchema = z.object(sharedFields);
export type JobConfig = z.infer<typeof jobEnvSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return parseEnv(envSchema, env);
}

export function loadJobConfig(env: Record<string, string | undefined> = process.env): JobConfig {
  return parseEnv(jobEnvSchema, env);
}

function parseEnv<Schema extends z.ZodType>(
  schema: Schema,
  env: Record<string, string | undefined>,
): z.output<Schema> {
  const result = schema.safeParse(env);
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
