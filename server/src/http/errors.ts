/*
 * Every error the API returns has the shape { error: { code, message, details? } }.
 * Services throw AppError; the error handler turns it into that response.
 */

export class AppError extends Error {
  override name = 'AppError';
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Sign in required.');

export const forbidden = (message = 'You do not have permission to do this.') =>
  new AppError(403, 'FORBIDDEN', message);

// Non-members get the same answer as for a trip that does not exist, so the API
// never reveals which trip IDs are real.
export const tripNotFound = () => new AppError(404, 'TRIP_NOT_FOUND', 'Trip not found.');
export const planNotFound = () => new AppError(404, 'PLAN_NOT_FOUND', 'Plan not found.');
export const planItemNotFound = () =>
  new AppError(404, 'PLAN_ITEM_NOT_FOUND', 'Plan item not found.');
export const runNotFound = () => new AppError(404, 'RUN_NOT_FOUND', 'Assistant run not found.');
export const proposalNotFound = () => new AppError(404, 'PROPOSAL_NOT_FOUND', 'Vote not found.');
