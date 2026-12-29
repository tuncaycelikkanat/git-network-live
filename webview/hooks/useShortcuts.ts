import { useEffect, useRef } from 'preact/hooks';

export interface ShortcutHandlers {
  focusSearch: () => void;
  stepMatch: (direction: 1 | -1) => void;
  escape: () => void;
  toggleHelp: () => void;
  toggleAuthorLayout: () => void;
  toggleMinimap: () => void;
}

const isTextField = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return Boolean(element && (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable));
};

/** Shortcuts that work anywhere in the page. Panes handle their own movement and zoom keys. */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const run = (action: () => void) => {
        event.preventDefault();
        action();
      };
      const now = latest.current;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        run(now.focusSearch);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'F3') run(() => now.stepMatch(event.shiftKey ? -1 : 1));
      else if (event.key === 'Escape') run(now.escape);
      else if (isTextField(event.target)) return;
      else if (event.key === '/') run(now.focusSearch);
      else if (event.key === '?') run(now.toggleHelp);
      else if (event.key === 'l' || event.key === 'L') run(now.toggleAuthorLayout);
      else if (event.key === 'm' || event.key === 'M') run(now.toggleMinimap);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
