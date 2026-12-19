import { describe, expect, it } from 'vitest';
import { buildUserAgent, ConfigError, loadConfig } from '../../src/config.ts';

const validEnv = {
  DATABASE_URL: 'postgresql://tripwise:tripwise_dev@localhost:5433/tripwise',
  APP_NAME: 'Tripwise',
  CONTACT_EMAIL: 'dev@example.com',
  JWT_SECRET: 'a-test-secret-that-is-at-least-32-chars',
};

describe('loadConfig', () => {
  it('parses a minimal valid environment and applies defaults', () => {
    const config = loadConfig(validEnv);

    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3000);
    expect(config.ORS_API_KEY).toBeUndefined();
    expect(config.APP_ORIGIN).toBe('http://localhost:5173');
    expect(config.TRUST_PROXY).toBe(0);
  });

  it('reduces APP_ORIGIN to an origin', () => {
    expect(
      loadConfig({ ...validEnv, APP_ORIGIN: 'https://tripwise.example/app/' }).APP_ORIGIN,
    ).toBe('https://tripwise.example');
  });

  it('coerces PORT from a string', () => {
    expect(loadConfig({ ...validEnv, PORT: '8080' }).PORT).toBe(8080);
  });

  it('treats an empty optional key as unset', () => {
    expect(loadConfig({ ...validEnv, GROQ_API_KEY: '' }).GROQ_API_KEY).toBeUndefined();
  });

  it.each(['DATABASE_URL', 'APP_NAME', 'CONTACT_EMAIL', 'JWT_SECRET'] as const)(
    'fails with the variable name when %s is missing',
    (key) => {
      const env: Record<string, string | undefined> = { ...validEnv };
      delete env[key];

      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(key);
    },
  );

  it.each([
    ['CONTACT_EMAIL', 'not-an-email'],
    ['DATABASE_URL', 'mysql://user:pass@localhost/db'],
    ['PORT', '70000'],
    ['NODE_ENV', 'staging'],
    ['JWT_SECRET', 'too-short'],
    ['APP_ORIGIN', 'ftp://example.com'],
    ['TRUST_PROXY', '-1'],
  ])('rejects an invalid %s', (key, value) => {
    expect(() => loadConfig({ ...validEnv, [key]: value })).toThrow(ConfigError);
  });

  it('never echoes received values in the error message', () => {
    const secret = 'super-secret-password';
    const env = { ...validEnv, DATABASE_URL: `mysql://admin:${secret}@db.example.com/prod` };

    expect(() => loadConfig(env)).toThrow(ConfigError);
    try {
      loadConfig(env);
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});

// Every key production requires beyond validEnv, with placeholder values.
const productionKeys = {
  APP_ORIGIN: 'https://tripwise.example',
  GROQ_API_KEY: 'test-groq-key',
  LLM_MODEL: 'openai/gpt-oss-120b',
};

describe('ORS_API_KEY', () => {
  it('may be left out, in production too (travel times are then estimates, D93)', () => {
    expect(loadConfig({ ...validEnv, NODE_ENV: 'development' }).ORS_API_KEY).toBeUndefined();
    const production = { ...validEnv, ...productionKeys, NODE_ENV: 'production' };
    expect(loadConfig(production).ORS_API_KEY).toBeUndefined();
    expect(loadConfig({ ...production, ORS_API_KEY: '' }).ORS_API_KEY).toBeUndefined();
  });

  it('is accepted in production when set', () => {
    const env = { ...validEnv, ...productionKeys, NODE_ENV: 'production', ORS_API_KEY: 'k' };
    expect(loadConfig(env).ORS_API_KEY).toBe('k');
  });
});

describe('APP_ORIGIN', () => {
  it("defaults to Vite's dev server outside production", () => {
    expect(loadConfig({ ...validEnv, NODE_ENV: 'development' }).APP_ORIGIN).toBe(
      'http://localhost:5173',
    );
  });

  it('is required in production, so the deployed app never uses the default', () => {
    const env: Record<string, string> = { ...validEnv, ...productionKeys, NODE_ENV: 'production' };
    delete env.APP_ORIGIN;
    expect(() => loadConfig(env)).toThrow(/APP_ORIGIN: is required in production/);
  });

  it('is reduced to an origin in production too', () => {
    const env = {
      ...validEnv,
      ...productionKeys,
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://tripwise.onrender.com/',
    };
    expect(loadConfig(env).APP_ORIGIN).toBe('https://tripwise.onrender.com');
  });
});

describe('GROQ_API_KEY and LLM_MODEL', () => {
  it('may be left out outside production (the assistant is then off)', () => {
    const config = loadConfig({ ...validEnv, NODE_ENV: 'development' });
    expect(config.GROQ_API_KEY).toBeUndefined();
    expect(config.LLM_MODEL).toBeUndefined();
  });

  it.each(['GROQ_API_KEY', 'LLM_MODEL'] as const)(
    '%s is required in production, naming the variable but not any value',
    (key) => {
      const env = { ...validEnv, ...productionKeys, NODE_ENV: 'production', [key]: '' };
      expect(() => loadConfig(env)).toThrow(new RegExp(`${key}: is required in production`));
      try {
        loadConfig({ ...env, [key === 'LLM_MODEL' ? 'GROQ_API_KEY' : 'LLM_MODEL']: 'x' });
      } catch (error) {
        expect(String(error)).not.toContain('test-groq-key');
      }
    },
  );

  it('are accepted in production when set', () => {
    const config = loadConfig({ ...validEnv, ...productionKeys, NODE_ENV: 'production' });
    expect(config.LLM_MODEL).toBe('openai/gpt-oss-120b');
  });
});

describe('buildUserAgent', () => {
  it('identifies the app, its version and a contact address', () => {
    expect(buildUserAgent(validEnv, '0.1.0')).toBe('Tripwise/0.1.0 (dev@example.com)');
  });
});
