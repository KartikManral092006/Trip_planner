import { useEffect, useRef, useState } from 'react';

/**
 * After a form is sent with problems, moves focus to the first field marked invalid, so a
 * keyboard or screen-reader user lands on it and hears its error. Call `requestFocus()`
 * whenever new errors are set; the focus moves once they are on screen.
 */
export function useFocusFirstError() {
  const formRef = useRef<HTMLFormElement>(null);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (request === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [request]);
  return { formRef, requestFocus: () => setRequest((count) => count + 1) };
}
