import { useId, type InputHTMLAttributes } from 'react';

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className'> {
  label: string;
  /** Shown under the label at all times, such as a password rule. */
  hint?: string;
  /** Shown under the field, and announced, when set. */
  error?: string | undefined;
}

/**
 * A labelled input. The hint and the error are tied to the input with aria-describedby,
 * so a screen reader reads them with the field; the error is also shown in red with a
 * word, never by colour alone.
 */
export function TextField({ label, hint, error, ...input }: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      <input
        id={id}
        className={
          'h-12 rounded-md border bg-white px-3 text-base text-ink ' +
          (error ? 'border-2 border-danger' : 'border-muted')
        }
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...input}
      />
      {error ? (
        <p id={errorId} className="text-sm font-semibold text-danger">
          Error: {error}
        </p>
      ) : null}
    </div>
  );
}
