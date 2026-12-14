import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '../lib/logger.ts';
import { ProviderError, type ProviderErrorKind } from '../providers/errors.ts';
import { AppError } from './errors.ts';

// What users see when an external data service fails. The technical reason (which may
// name operator commands) goes to the log only.
const PROVIDER_MESSAGES: Record<ProviderErrorKind, string> = {
  timeout: 'A data service is not responding. Please try again later.',
  network: 'A data service is not responding. Please try again later.',
  http: 'A data service returned an error. Please try again later.',
  bad_response: 'A data service returned something unexpected. Please try again later.',
  blocked: 'A data service is paused while the operator checks a problem.',
  quota: "Today's limit for a data service is used up. Please try again tomorrow.",
  busy: 'Many requests are waiting for a data service. Please try again in a minute.',
  paused: 'A data service refused a request a moment ago. Please try again later.',
};

function providerUnavailable(error: ProviderError): AppError {
  return new AppError(503, 'PROVIDER_UNAVAILABLE', PROVIDER_MESSAGES[error.kind], {
    provider: error.provider,
    kind: error.kind,
  });
}

// Errors raised by express.json() (body-parser) carry a `type` we can map.
const BODY_PARSER_ERRORS: Record<string, AppError> = {
  'entity.parse.failed': new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.'),
  'entity.too.large': new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.'),
  'encoding.unsupported': new AppError(415, 'UNSUPPORTED_ENCODING', 'Unsupported encoding.'),
  'charset.unsupported': new AppError(415, 'UNSUPPORTED_CHARSET', 'Unsupported charset.'),
};

function bodyParserError(error: unknown): AppError | undefined {
  if (typeof error === 'object' && error !== null && 'type' in error) {
    const type = error.type;
    if (typeof type === 'string') return BODY_PARSER_ERRORS[type];
  }
  return undefined;
}

/**
 * The path as it may appear in logs. Invite tokens in URLs are replaced, and the query
 * string is dropped because it can carry user text (such as a place search).
 */
/**
 * The path to log for a request: no query string, and no invite token. Tokens appear in
 * /api/invites/<token> and in the web app's /join/<token> page, which this server logs
 * once it serves the built frontend (D5).
 */
export const redactPath = (url: string) =>
  (url.split('?')[0] ?? '').replace(/\/(invites|join)\/[^/]+/, '/$1/:token');

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found.'));
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) return next(error);

    if (error instanceof ProviderError) {
      logger.warn('data service unavailable', {
        requestId: req.requestId,
        provider: error.provider,
        kind: error.kind,
        status: error.status,
        reason: error.message,
      });
    }

    const known =
      error instanceof AppError
        ? error
        : error instanceof ProviderError
          ? providerUnavailable(error)
          : bodyParserError(error);
    if (known) {
      res.status(known.status).json({
        error: {
          code: known.code,
          message: known.message,
          ...(known.details === undefined ? {} : { details: known.details }),
        },
      });
      return;
    }

    // Unexpected: log the details server-side, return nothing internal to the client.
    logger.error('Unhandled error', {
      requestId: req.requestId,
      method: req.method,
      path: redactPath(req.originalUrl),
      error: error instanceof Error ? { name: error.name, stack: error.stack } : String(error),
    });
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side.',
        details: { requestId: req.requestId },
      },
    });
  };
}
