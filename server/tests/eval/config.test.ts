import { describe, expect, it } from 'vitest';
import { EvalConfigError, loadEvalConfig, requireModel } from '../../../eval/config.ts';

/* The evaluation's settings (D85): derived names, and problems named without values. */

const ENV = {
  DATABASE_URL: 'postgresql://tripwise:secret-password@localhost:5433/tripwise',
  APP_NAME: 'Tripwise',
  CONTACT_EMAIL: 'someone@example.invalid',
  GROQ_API_KEY: 'gsk_not_a_real_key',
  LLM_MODEL: 'openai/gpt-oss-120b',
};

function problem(env: Record<string, string | undefined>): string {
  try {
    loadEvalConfig(env);
  } catch (error) {
    if (error instanceof EvalConfigError) return error.message;
    throw error;
  }
  throw new Error('expected the settings to be refused');
}

describe('loadEvalConfig', () => {
  it('derives the evaluation database from the app’s: same server, name plus "_eval"', () => {
    const config = loadEvalConfig(ENV);
    expect(config.evalDatabaseName).toBe('tripwise_eval');
    expect(config.evalDatabaseUrl).toBe(
      'postgresql://tripwise:secret-password@localhost:5433/tripwise_eval',
    );
    expect(config.mainDatabaseUrl).toBe(ENV.DATABASE_URL);
  });

  it('takes an explicit evaluation database, if its name ends in "_eval"', () => {
    const url = 'postgresql://tripwise:secret-password@localhost:5433/trial_eval';
    expect(loadEvalConfig({ ...ENV, EVAL_DATABASE_URL: url }).evalDatabaseName).toBe('trial_eval');
  });

  it('refuses an evaluation database that could be the app’s, without printing its address', () => {
    const message = problem({ ...ENV, EVAL_DATABASE_URL: ENV.DATABASE_URL });
    expect(message).toMatch(/EVAL_DATABASE_URL: the database name must .* end.* in "_eval"/s);
    expect(message).not.toContain('secret-password');
  });

  it('names a missing or broken variable, never its value', () => {
    const message = problem({
      ...ENV,
      CONTACT_EMAIL: undefined,
      DATABASE_URL: 'mysql://tripwise:secret-password@localhost/tripwise',
    });
    expect(message).toContain('CONTACT_EMAIL');
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('secret-password');
  });

  it('treats an empty key as not set, and asks for the model only to run', () => {
    const config = loadEvalConfig({ ...ENV, GROQ_API_KEY: '', LLM_MODEL: '' });
    expect(config.groqApiKey).toBeUndefined();
    expect(() => requireModel(config)).toThrow('Set GROQ_API_KEY and LLM_MODEL in .env');
    expect(requireModel(loadEvalConfig(ENV))).toEqual({
      groqApiKey: ENV.GROQ_API_KEY,
      model: ENV.LLM_MODEL,
    });
  });
});
