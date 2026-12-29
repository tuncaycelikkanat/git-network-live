import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useMenuKeys } from '../hooks/useMenuKeys';
import type { MenuEntry } from '../menus';

const EDGE = 8;

interface ContextMenuProps {
  x: number;
  y: number;
  title: string;
  /** Shown before the title in the code font. */
  code?: string;
  entries: MenuEntry[];
  onClose: () => void;
}

export function ContextMenu({ x, y, title, code, entries, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const onKeyDown = useMenuKeys(ref, onClose);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    setPosition({
      left: Math.max(EDGE, Math.min(x, window.innerWidth - menu.offsetWidth - EDGE)),
      top: Math.max(EDGE, Math.min(y, window.innerHeight - menu.offsetHeight - EDGE)),
    });
  }, [x, y, entries]);

  return (
    <div
      ref={ref}
      className="context-menu"
      style={position}
      role="menu"
      aria-label={code ? `${code} ${title}` : title}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="context-header" role="presentation">
        {code && <span className="context-header-code">{code}</span>}
        <span className="context-header-title">{title}</span>
      </div>
      {entries.map((entry, index) =>
        entry === 'separator' ? (
          <div key={`separator-${index}`} className="context-sep" role="separator" />
        ) : (
          <button
            key={entry.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={entry.danger ? 'danger' : ''}
            // Not `disabled`: the item stays reachable, so the reason can be read.
            aria-disabled={entry.disabled ? true : undefined}
            title={entry.disabled ?? entry.title}
            onClick={() => {
              if (entry.disabled) return;
              onClose();
              entry.run();
            }}
          >
            <span className="context-label">{entry.label}</span>
            {entry.note && <span className={`context-note ${entry.noteLevel ?? ''}`}>{entry.note}</span>}
            {entry.disabled && <span className="sr-only">Unavailable: {entry.disabled}</span>}
          </button>
        ),
      )}
    </div>
  );
}
