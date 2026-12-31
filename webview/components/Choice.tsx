import type { ComponentChildren, JSX } from 'preact';

interface RadioGroupProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; content: ComponentChildren; title?: string }>;
  className: string;
  onChange: (value: T) => void;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** One tab stop for the whole group. Arrow keys choose, as with native radio buttons. */
export function RadioGroup<T extends string>({ label, value, options, className, onChange }: RadioGroupProps<T>) {
  const known = options.some((option) => option.id === value);
  const onKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
    const current = items.indexOf(event.target as HTMLElement);
    if (current < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (current + step + items.length) % items.length;
    items[next].focus();
    onChange(options[next].id);
  };
  return (
    <div role="radiogroup" aria-label={label} className={className} onKeyDown={onKeyDown}>
      {options.map((option, index) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={option.id === value}
          tabIndex={option.id === value || (!known && index === 0) ? 0 : -1}
          title={option.title}
          onClick={() => onChange(option.id)}
        >
          {option.content}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  label,
  checked,
  shortcut,
  onChange,
}: {
  label: string;
  checked: boolean;
  shortcut?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="setting-row"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span className="setting-label">{label}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
      <span className="switch" aria-hidden="true" />
    </button>
  );
}
