// One ESLint config for the whole repository (flat config format).
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/dist',
    '**/coverage',
    '**/node_modules',
    'server/scripts/spike/cache',
    'server/src/generated',
  ]),

  // TypeScript everywhere: type-aware rules catch bugs plain syntax rules cannot,
  // such as un-awaited promises and unsafe use of `any`.
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    files: ['server/**/*.ts', 'eval/**/*.ts'],
    languageOptions: { globals: globals.node },
  },

  // In tests, supertest types every response body as `any`. Asserting on it field by
  // field is the point of an API test, so the "unsafe any" rules are off there only.
  {
    files: ['server/tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },

  {
    files: ['web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
  },

  // Test files and helpers are never hot-reloaded, so the fast-refresh rule does not apply.
  {
    files: ['web/src/test/**/*.{ts,tsx}', 'web/src/**/*.test.{ts,tsx}'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },

  // Plain JavaScript config files such as this one.
  {
    files: ['**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },

  // Last: turn off style rules that would fight Prettier.
  prettier,
);
