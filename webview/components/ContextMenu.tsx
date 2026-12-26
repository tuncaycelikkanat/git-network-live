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
  onClose: () => void;
  onAction: (action: ContextAction) => void;
}

export function ContextMenu({ x, y, commit, targetRef, currentBranch, onClose, onAction }: ContextMenuProps) {
  const canMerge = currentBranch === null || targetRef !== currentBranch;
  const left = Math.min(x, window.innerWidth - 260);
  const top = Math.min(y, window.innerHeight - 330);

  const run = (action: ContextAction) => {
    onAction(action);
    onClose();
  };

  return (
    <div className="context-menu" style={{ left, top }} role="menu">
      <div className="context-header">{shortSha(commit.sha, 10)}</div>
      <button role="menuitem" onClick={() => run('copySha')}>
        Copy SHA
      </button>
      <button role="menuitem" onClick={() => run('copyMessage')}>
        Copy commit message
      </button>
      <button role="menuitem" disabled={!commit.parents.length && commit.isMerge} onClick={() => run('compareHead')}>
        Compare with HEAD
      </button>
      <div className="context-sep" />
      <button role="menuitem" onClick={() => run('checkout')}>
        Checkout {targetRef}
      </button>
      <button role="menuitem" onClick={() => run('createBranch')}>
        Create branch here
      </button>
      <button role="menuitem" disabled={!canMerge} onClick={() => run('merge')}>
        Merge {targetRef} into current
      </button>
      <button role="menuitem" onClick={() => run('cherryPick')}>
        Cherry-pick onto current
      </button>
    </div>
  );
}
