/*
 * Shared class lists and timings, so the same control looks and behaves the same on every
 * page. Colours come from the @theme tokens in index.css.
 */

/** After this long, a pending request shows a notice that the server may be starting. */
export const SLOW_REQUEST_MS = 5_000;

export const primaryButton =
  'inline-flex h-12 items-center justify-center rounded-md bg-cobalt px-5 font-semibold text-white ' +
  'transition-colors hover:bg-cobalt-deep disabled:cursor-wait disabled:opacity-75';

export const quietButton =
  'inline-flex h-10 items-center rounded-md px-3 font-semibold text-cobalt underline ' +
  'decoration-2 underline-offset-4 hover:text-cobalt-deep disabled:cursor-wait';

export const textLink =
  'font-semibold text-cobalt underline decoration-2 underline-offset-4 hover:text-cobalt-deep';

/** For an action that deletes something for good, after the person has confirmed it. */
export const dangerButton =
  'inline-flex h-12 items-center justify-center rounded-md bg-danger px-5 font-semibold text-white ' +
  'transition-colors hover:bg-danger-deep disabled:cursor-wait disabled:opacity-75';

/** For an action beside the main one, such as stopping the assistant. */
export const secondaryButton =
  'inline-flex h-10 items-center rounded-md border-2 border-cobalt bg-white px-4 font-semibold ' +
  'text-cobalt transition-colors hover:bg-mist disabled:cursor-wait disabled:opacity-75';
