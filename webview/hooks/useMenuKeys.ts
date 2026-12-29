import { useEffect, useRef } from 'preact/hooks';
import type { JSX, RefObject } from 'preact';

const ITEMS = '[role^="menuitem"], [data-menu-item]';
const TYPE_AHEAD_RESET_MS = 600;

/** Arrow keys, Home, End, type-ahead and Escape for a menu or popover. Returns focus when it closes. */
export function useMenuKeys(ref: RefObject<HTMLElement>, onClose: () => void) {
  const typed = useRef({ text: '', at: 0 });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>('[data-autofocus]') ?? root?.querySelector<HTMLElement>(ITEMS);
    first?.focus();
    return () => {
      // Leave focus alone if something else took it, such as a click elsewhere.
      const active = document.activeElement;
      if (!active || active === document.body || root?.contains(active)) previous?.focus();
    };
  }, [ref]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const anchor = ref.current?.closest('[data-popover-anchor]') ?? ref.current;
      if (anchor && target && !anchor.contains(target)) onClose();
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('blur', onClose);
    };
  }, [ref, onClose]);

  return (event: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      // Tab leaves a menu, but moves between the controls of a popover that has text fields.
      if (event.key === 'Tab' && ref.current?.getAttribute('role') !== 'menu') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []);
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    const inField = (event.target as HTMLElement).tagName === 'INPUT' && current === -1;
    const inGrid = (event.target as HTMLElement).closest('.style-grid') !== null;
    const focus = (index: number) => {
      event.preventDefault();
      items[(index + items.length) % items.length].focus();
    };
    if (event.key === 'ArrowDown') focus(current + 1);
    else if (event.key === 'ArrowUp') focus(current === -1 ? items.length - 1 : current - 1);
    else if (inField) return;
    else if (event.key === 'ArrowRight' && inGrid) focus(current + 1);
    else if (event.key === 'ArrowLeft' && inGrid) focus(current - 1);
    else if (event.key === 'Home') focus(0);
    else if (event.key === 'End') focus(items.length - 1);
    else if (event.key.length === 1 && event.key !== ' ') {
      const now = Date.now();
      const all = (now - typed.current.at < TYPE_AHEAD_RESET_MS ? typed.current.text : '') + event.key.toLowerCase();
      typed.current = { text: all, at: now };
      // A repeated letter moves on to the next item; a longer word may stay on the current one.
      const text = [...all].every((letter) => letter === all[0]) ? all[0] : all;
      const from = text.length === 1 ? current + 1 : Math.max(current, 0);
      const order = items.map((_, offset) => (from + offset) % items.length);
      const found = order.find((index) => items[index].textContent?.trim().toLowerCase().startsWith(text));
      if (found !== undefined) focus(found);
    }
  };
}
