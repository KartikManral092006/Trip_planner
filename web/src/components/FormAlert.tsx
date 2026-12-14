import type { ReactNode } from 'react';

/** A problem with the whole form (wrong password, server down), announced when it appears. */
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-md border-l-4 border-danger bg-danger-wash px-4 py-3 text-danger"
    >
      {children}
    </div>
  );
}
