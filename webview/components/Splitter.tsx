import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';

const KEY_STEP = 16;

interface SplitterProps {
  label: string;
  /** `row` separates panes stacked on top of each other. */
  direction: 'row' | 'column';
  /** Position as a percentage, for screen readers. */
  value: number;
  /** Called with the distance moved in pixels since the last call. */
  onMove: (delta: number) => void;
  onReset: () => void;
}

export function Splitter({ label, direction, value, onMove, onReset }: SplitterProps) {
  const last = useRef<number | null>(null);
  const position = (event: JSX.TargetedPointerEvent<HTMLElement>) =>
    direction === 'row' ? event.clientY : event.clientX;
  const stop = () => {
    last.current = null;
  };

  return (
    <div
      className={`splitter ${direction}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={direction === 'row' ? 'horizontal' : 'vertical'}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      onDblClick={onReset}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        last.current = position(event);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Without capture the drag still works while the pointer is over the divider.
        }
      }}
      onPointerMove={(event) => {
        if (last.current === null) return;
        const now = position(event);
        if (now === last.current) return;
        onMove(now - last.current);
        last.current = now;
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(event) => {
        const [back, forward] = direction === 'row' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
        if (event.key !== back && event.key !== forward) return;
        event.preventDefault();
        event.stopPropagation();
        onMove(event.key === back ? -KEY_STEP : KEY_STEP);
      }}
    />
  );
}
