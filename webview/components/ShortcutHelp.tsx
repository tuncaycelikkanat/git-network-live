import { useEffect, useRef } from 'preact/hooks';
import { CloseIcon } from './Icons';

const GROUPS: Array<{ title: string; keys: Array<[string[], string]> }> = [
  {
    title: 'Move',
    keys: [
      [['↑', '↓'], 'Previous or next commit'],
      [['←', '→'], 'Parent or child'],
      [['Home', 'End'], 'First or last commit'],
      [['Enter'], 'Open details'],
      [['Space'], 'Mark for compare'],
      [['Shift+F10'], 'Open the menu'],
    ],
  },
  {
    title: 'Search',
    keys: [
      [['/', 'Ctrl+F'], 'Search'],
      [['Enter', 'F3'], 'Next match'],
      [['Shift+Enter', 'Shift+F3'], 'Previous match'],
    ],
  },
  {
    title: 'Network',
    keys: [
      [['+', '-', '0'], 'Zoom in, zoom out, reset'],
      [['Ctrl+wheel'], 'Zoom at the pointer'],
      [['Shift+wheel'], 'Move sideways'],
      [['L'], 'Group by author or branch'],
      [['M'], 'Minimap'],
    ],
  },
  {
    title: 'General',
    keys: [
      [['Esc'], 'Close or go back'],
      [['?'], 'This help'],
    ],
  },
];

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    // A modal dialog keeps focus inside by itself. jsdom has no `showModal`.
    if (dialog?.showModal) dialog.showModal();
    else dialog?.setAttribute('open', '');
    return () => previous?.focus();
  }, []);

  return (
    <dialog
      ref={ref}
      className="shortcuts"
      aria-label="Keyboard shortcuts"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === '?') {
          event.preventDefault();
          onClose();
        }
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="dock-head">
        <h2>Keyboard shortcuts</h2>
        <button type="button" className="icon-button" aria-label="Close shortcuts" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="shortcuts-body">
        {GROUPS.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.keys.map(([keys, label]) => (
                <div key={label}>
                  <dt>
                    {keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
