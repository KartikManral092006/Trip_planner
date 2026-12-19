import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';

// Vite puts a hash of each file's content in its name, so a changed file gets a new name
// and browsers may keep these for a year. Everything else is checked on each load.
const HASHED = 'public, max-age=31536000, immutable';
const ALWAYS_CHECK = 'no-cache';

/**
 * Serves the built web app (`npm run -w web build`) from the API's origin (D5, D95).
 *
 * - Files from the build are served as they are; `/assets/` files are cached for a year.
 * - Any other GET or HEAD outside `/api` for a path without a file extension gets
 *   `index.html`, so the app's own addresses (`/trips/:id/group`, `/join/:token`) load on
 *   reload and from shared links. React Router then shows the page, or its "not found".
 * - `index.html` is never served from a cache without checking, so a deploy takes effect
 *   on the next load.
 * - A missing file, such as an old script after a deploy, is a 404 rather than
 *   `index.html`: a browser asking for a script must not be handed a page.
 */
export function webAppRoutes(distDir: string): Router {
  const indexFile = path.join(distDir, 'index.html');
  // Fail at startup, not on the first visit.
  if (!existsSync(indexFile)) {
    throw new Error(`No built web app: ${indexFile} is missing. Run npm run -w web build.`);
  }
  const assetsDir = path.join(distDir, 'assets') + path.sep;

  const router = Router();
  router.use(
    express.static(distDir, {
      index: false,
      redirect: false,
      cacheControl: false, // set below, per file
      setHeaders(res, filePath) {
        res.setHeader('Cache-Control', filePath.startsWith(assetsDir) ? HASHED : ALWAYS_CHECK);
      },
    }),
  );
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/api' || req.path.startsWith('/api/')) return next();
    if (path.extname(req.path) !== '') return next();
    res.setHeader('Cache-Control', ALWAYS_CHECK);
    res.sendFile(indexFile, { cacheControl: false });
  });
  return router;
}
