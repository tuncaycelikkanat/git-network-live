import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { CloseIcon } from './Icons';

interface DockPanelProps {
  title: string;
  /** Extra controls between the title and the close button. */
  actions?: ComponentChildren;
  /** Bump to move keyboard focus into the panel. */
  focusToken: number;
  onClose: () => void;
  children: ComponentChildren;
}

export function DockPanel({ title, actions, focusToken, onClose, children }: DockPanelProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const initialToken = useRef(0);

  useEffect(() => {
    if (focusToken === initialToken.current) return;
    initialToken.current = focusToken;
    bodyRef.current?.focus();
  }, [focusToken]);

  return (
    <aside className="dock" aria-label={title}>
      <div className="dock-head">
        <h2>{title}</h2>
        {actions}
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label={`Close ${title.toLowerCase()}`}
          title="Close (Esc)"
        >
          <CloseIcon />
        </button>
      </div>
      <div ref={bodyRef} className="dock-body" tabIndex={-1}>
        {children}
      </div>
    </aside>
  );
}
