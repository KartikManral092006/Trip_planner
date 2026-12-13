import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

/**
 * Gives every request an ID, returned in the X-Request-Id header and written to logs,
 * so a user's error report can be matched to the server log line. The ID is always
 * generated here, never taken from the client.
 */
export function requestId(): RequestHandler {
  return (req, res, next) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  };
}
