import { useEffect, useRef } from 'preact/hooks';
import type { Commit } from '../../src/types';
import { shortSha } from '../utils';

export type ContextAction =
  'copySha' | 'copyMessage' | 'compareHead' | 'checkout' | 'createBranch' | 'merge' | 'cherryPick';

interface ContextMenuProps {
  x: number;
  y: number;
  commit: Commit;
  targetRef: string;
  currentBranch: string | null;
  headSha?: string | null;
  onClose: () => void;
  onAction: (action: ContextAction) => void;
}

export function ContextMenu({ x, y, commit, targetRef, currentBranch, headSha, onClose, onAction }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const isDetached = currentBranch === null;
  const canMerge = !isDetached && targetRef !== currentBranch;
  const canCompareHead = headSha === undefined ? true : Boolean(headSha) && commit.sha !== headSha;
  const left = Math.max(8, Math.min(x, window.innerWidth - 252));
  const top = Math.max(8, Math.min(y, window.innerHeight - 300));

  useEffect(() => {
    const items = () =>
      Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);

    items()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      const list = items();
      if (list.length === 0) return;
      const current = list.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        list[(current + 1) % list.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        list[(current - 1 + list.length) % list.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        list[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        list[list.length - 1]?.focus();
      }
    };

    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown, true);
    };
  }, [onClose]);

  const run = (action: ContextAction) => {
    onAction(action);
    onClose();
  };

  return (
    <div ref={menuRef} className="context-menu" style={{ left, top }} role="menu">
      <div className="context-header">
        <span className="context-header-sha">{shortSha(commit.sha)}</span>
        <span className="context-header-subject">{commit.subject}</span>
      </div>
      <button type="button" role="menuitem" onClick={() => run('copySha')}>
        Copy SHA
      </button>
      <button type="button" role="menuitem" onClick={() => run('copyMessage')}>
        Copy message
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canCompareHead}
        title={!canCompareHead ? 'Commit is already HEAD or HEAD is unavailable' : undefined}
        onClick={() => run('compareHead')}
      >
        Compare with HEAD
      </button>
      <div className="context-sep" />
      <button type="button" role="menuitem" onClick={() => run('checkout')}>
        Checkout {targetRef}
      </button>
      <button type="button" role="menuitem" onClick={() => run('createBranch')}>
        Create branch here
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canMerge}
        title={isDetached ? 'Checkout a branch before merging' : undefined}
        onClick={() => run('merge')}
      >
        Merge into current
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={isDetached}
        title={isDetached ? 'Checkout a branch before cherry-picking' : undefined}
        onClick={() => run('cherryPick')}
      >
        Cherry-pick onto current
      </button>
    </div>
  );
}
