// Properties our middleware adds to every Express request.
import type { MemberRole } from '../generated/prisma/enums.ts';

declare global {
  namespace Express {
    interface Request {
      /** Set by the requestId middleware on every request. */
      requestId?: string;
      /** Set by the authenticate middleware when a valid session cookie is present. */
      user?: { id: string; email: string; displayName: string };
      /** Set by requireTripRole once membership has been checked. */
      tripAccess?: { tripId: string; role: MemberRole };
    }
  }
}

export {};
