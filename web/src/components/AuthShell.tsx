import type { ReactNode } from 'react';
import { RouteLine } from './RouteLine.tsx';

/** Sign-in and sign-up: the form first (on phones too), the route line beside or below it. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-16">
      <div className="flex flex-col gap-6">{children}</div>
      <RouteLine />
    </div>
  );
}
