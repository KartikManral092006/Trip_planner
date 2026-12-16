import { z } from 'zod';

/*
 * What the evaluation needs from the environment (D85), read from the repository's .env by
 * `npm run eval`. Problems are reported by variable name and rule, never by value, so a
 * mistyped key or password cannot end up on screen.
 */

// An empty value in .env (`KEY=`) means "not set", as in the server's config.
const optionalNonEmpty = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

const evalEnvSchema = z.object({
  // The app's database: the shared cache and pacing slots (D84), and the app's runs today.
  DATABASE_URL: postgresUrl,
  // The evaluation's trips and runs. Default: the app's database name plus "_eval".
  EVAL_DATABASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    postgresUrl.optional(),
  ),
  APP_NAME: z.string().trim().min(1),
  CONTACT_EMAIL: z.email(),
  ORS_API_KEY: optionalNonEmpty,
  // Needed to run, not to check the setup or rebuild the report.
  GROQ_API_KEY: optionalNonEmpty,
  LLM_MODEL: optionalNonEmpty,
});

/** A name only made of lowercase letters, digits and underscores, ending in "_eval". */
const EVAL_DB_NAME = /^[a-z][a-z0-9_]*_eval$/;

export interface EvalConfig {
  mainDatabaseUrl: string;
  evalDatabaseUrl: string;
  /** The evaluation database's name (checked against EVAL_DB_NAME). */
  evalDatabaseName: string;
  appName: string;
  contactEmail: string;
  orsApiKey: string | undefined;
  groqApiKey: string | undefined;
  model: string | undefined;
}

export class EvalConfigError extends Error {
  override name = 'EvalConfigError';
}

export function loadEvalConfig(env: Record<string, string | undefined>): EvalConfig {
  const parsed = evalEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new EvalConfigError(
      `Invalid environment for the evaluation:\n  ${problems.join('\n  ')}`,
    );
  }
  const values = parsed.data;
  const main = new URL(values.DATABASE_URL);
  const evalUrl = new URL(values.EVAL_DATABASE_URL ?? values.DATABASE_URL);
  if (values.EVAL_DATABASE_URL === undefined) evalUrl.pathname = `${main.pathname}_eval`;
  const name = evalUrl.pathname.slice(1);
  if (!EVAL_DB_NAME.test(name))
    throw new EvalConfigError(
      'EVAL_DATABASE_URL: the database name must be lowercase letters, digits and ' +
        'underscores, ending in "_eval", so the evaluation can never write to the app’s data.',
    );
  return {
    mainDatabaseUrl: main.toString(),
    evalDatabaseUrl: evalUrl.toString(),
    evalDatabaseName: name,
    appName: values.APP_NAME,
    contactEmail: values.CONTACT_EMAIL,
    orsApiKey: values.ORS_API_KEY,
    groqApiKey: values.GROQ_API_KEY,
    model: values.LLM_MODEL,
  };
}

/** The model settings a run needs; throws naming whichever is missing. */
export function requireModel(config: EvalConfig): { groqApiKey: string; model: string } {
  const missing = [
    ...(config.groqApiKey === undefined ? ['GROQ_API_KEY'] : []),
    ...(config.model === undefined ? ['LLM_MODEL'] : []),
  ];
  if (config.groqApiKey === undefined || config.model === undefined)
    throw new EvalConfigError(`Set ${missing.join(' and ')} in .env to run the evaluation.`);
  return { groqApiKey: config.groqApiKey, model: config.model };
}
