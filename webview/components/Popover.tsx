import type { ComponentChildren } from 'preact';
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useMenuKeys } from '../hooks/useMenuKeys';

const EDGE = 8;

interface PanelProps {
  label: string;
  menu: boolean;
  className: string;
  onClose: () => void;
  children: (close: () => void) => ComponentChildren;
}

function Panel({ label, menu, className, onClose, children }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const onKeyDown = useMenuKeys(ref, onClose);

  // The panel opens under its button; slide it back when that would cross the window edge.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (box && box.right > window.innerWidth - EDGE) {
      setShift(Math.max(EDGE - box.left, window.innerWidth - EDGE - box.right));
    }
  }, []);

  return (
    <div
      ref={ref}
      className={`popover ${className}`}
      role={menu ? 'menu' : 'dialog'}
      aria-label={label}
      style={{ left: shift }}
      onKeyDown={onKeyDown}
      onFocusOut={(event) => {
        const next = event.relatedTarget as Element | null;
        if (next && !next.closest('[data-popover-anchor]')?.contains(ref.current)) onClose();
      }}
    >
      {children(onClose)}
    </div>
  );
}

interface PopoverProps {
  /** Names the button and the panel. */
  label: string;
  title?: string;
  /** False for a panel that holds more than menu items, such as a search field. */
  menu?: boolean;
  buttonClass?: string;
  panelClass?: string;
  button: ComponentChildren;
  children: (close: () => void) => ComponentChildren;
}

export function Popover({
  label,
  title = label,
  menu = true,
  buttonClass = '',
  panelClass = '',
  button,
  children,
}: PopoverProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <div className="popover-anchor" data-popover-anchor>
      <button
        ref={buttonRef}
        type="button"
        className={`btn ${buttonClass} ${open ? 'open' : ''}`}
        aria-haspopup={menu ? 'menu' : 'dialog'}
        aria-expanded={open}
        aria-label={label}
        title={title}
        onClick={() => {
          // Safari-based hosts do not focus a clicked button, and closing must return focus here.
          buttonRef.current?.focus();
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' || open) return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {button}
      </button>
      {open && (
        <Panel label={label} menu={menu} className={panelClass} onClose={close}>
          {children}
        </Panel>
      )}
    </div>
  );
}
