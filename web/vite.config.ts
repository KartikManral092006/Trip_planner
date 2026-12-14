/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // In development the browser talks only to Vite (port 5173), which forwards /api to the
    // API server. The browser sees one origin, so the session cookie and the API's
    // same-origin checks (D18, APP_ORIGIN) work as they will when Express serves the build
    // (D5). The proxy passes the Origin header through unchanged.
    proxy: { '/api': 'http://localhost:3000' },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // West of UTC, where a date read at UTC midnight shows as the day before if any code
    // forgets that trip dates have no time zone. Fixed, so results do not depend on the
    // machine running the tests.
    env: { TZ: 'America/Los_Angeles' },
    // Each test renders the whole app. Alone, the slowest takes about 0.2 s; on a busy
    // machine (three suites at once) many passed 5 s, Vitest's default limit (D73).
    testTimeout: 15_000,
  },
});
