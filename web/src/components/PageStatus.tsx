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

/** A whole page that could not load, with a way to try again. */
export function PageError({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="flex max-w-prose flex-col items-start gap-4">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p>{message}</p>
      <button type="button" className={primaryButton} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
