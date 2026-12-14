import { useEffect, useRef, type ReactNode } from 'react';

/**
 * What just happened, shown on the page an action led to ("Deleted …"). The button that
 * did it is gone, so focus moves here: a screen reader reads it, and the next Tab starts
 * from the top of the new page.
 */
export function ArrivalNotice({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role="status"
      className="max-w-prose rounded-md border-l-4 border-cobalt bg-white px-4 py-3 font-semibold"
    >
      {children}
    </p>
  );
}
