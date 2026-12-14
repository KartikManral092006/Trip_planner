import { useId, type ReactNode } from 'react';

/**
 * One radio button or checkbox with its label and an optional description. The whole
 * row is the label, so it is a large target on a phone; the description is tied to the
 * input, so a screen reader reads it with the choice.
 */
export function Choice({
  type,
  name,
  value,
  checked,
  onChange,
  label,
  description,
  invalid,
}: {
  type: 'radio' | 'checkbox';
  name: string;
  value: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: string;
  invalid?: boolean;
}) {
  const descriptionId = useId();
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 has-checked:bg-mist">
      <input
        type={type}
        name={name}
        value={value}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={description ? descriptionId : undefined}
        aria-invalid={invalid ? true : undefined}
        className="mt-0.5 size-5 shrink-0 accent-cobalt"
      />
      <span className="flex flex-col">
        <span className="font-semibold">{label}</span>
        {description ? (
          <span id={descriptionId} className="text-sm text-muted">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}

/** A group of choices with a visible question (the legend) and an optional error. */
export function ChoiceGroup({
  legend,
  hint,
  error,
  children,
  columns = 1,
}: {
  legend: string;
  hint?: string;
  error?: string | undefined;
  children: ReactNode;
  columns?: 1 | 2;
}) {
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  return (
    <fieldset aria-describedby={describedBy || undefined} className="flex flex-col gap-1.5">
      <legend className="mb-1.5 font-semibold">{legend}</legend>
      {hint ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      <div className={columns === 2 ? 'grid gap-x-4 sm:grid-cols-2' : 'flex flex-col'}>
        {children}
      </div>
      {error ? (
        <p id={errorId} className="text-sm font-semibold text-danger">
          Error: {error}
        </p>
      ) : null}
    </fieldset>
  );
}
