import { primaryButton } from '../lib/ui.ts';
import { SlowNotice } from './SlowNotice.tsx';

/** A whole page waiting for its data. */
export function PageLoading({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-2">
      <p role="status" className="text-lg">
        {label}
      </p>
      <SlowNotice pending />
    </div>
  );
}

/**
 * Data that could not load, with a way to try again. The title is the page's h1, an h2
 * when the page already has its own heading, or an h3 inside a section of a tab.
 */
export function PageError({
  title,
  message,
  onRetry,
  level = 1,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  level?: 1 | 2 | 3;
}) {
  const Heading = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
  return (
    <div role="alert" className="flex max-w-prose flex-col items-start gap-4">
      <Heading className={level === 3 ? 'text-lg font-bold' : 'text-2xl font-bold'}>
        {title}
      </Heading>
      <p>{message}</p>
      <button type="button" className={primaryButton} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
