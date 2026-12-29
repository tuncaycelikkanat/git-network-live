import type { ChangedPath, WorkingState } from '../../src/types';
import { changeCount, stashReason } from '../menus';
import { plural, relativeDate, shortSha } from '../utils';
import { moveRowFocus } from './FileList';
import { MoreIcon } from './Icons';

type Stash = WorkingState['stashes'][number];

export interface WorkingDetailsProps {
  working: WorkingState;
  onOpenChange: (file: ChangedPath) => void;
  onStash: () => void;
  onOpenScm: () => void;
  onStashMenu: (stash: Stash, x: number, y: number) => void;
  onOpenWorktree: (path: string) => void;
  onRemoveWorktree: (path: string) => void;
}

const GROUPS: Array<{ state: ChangedPath['state']; label: string; letter: string; status: string }> = [
  { state: 'conflicted', label: 'Conflicts', letter: '!', status: 'd' },
  { state: 'staged', label: 'Staged', letter: 'S', status: 'a' },
  { state: 'unstaged', label: 'Not staged', letter: 'M', status: 'm' },
  { state: 'untracked', label: 'Untracked', letter: 'U', status: 'c' },
];

export function WorkingDetails({
  working,
  onOpenChange,
  onStash,
  onOpenScm,
  onStashMenu,
  onOpenWorktree,
  onRemoveWorktree,
}: WorkingDetailsProps) {
  const reason = stashReason(working);
  const otherTrees = working.worktrees.filter((tree) => !tree.current);

  return (
    <div className="working-details" onKeyDown={(event) => moveRowFocus(event, '.file-main')}>
      <div className="details-actions">
        <button type="button" className="btn outline" onClick={onOpenScm}>
          Open Source Control
        </button>
        <button type="button" className="btn outline" disabled={Boolean(reason)} title={reason} onClick={onStash}>
          Stash changes…
        </button>
      </div>
      {changeCount(working) === 0 && <div className="details-note">No uncommitted changes</div>}
      {GROUPS.map(({ state, label, letter, status }) => {
        const count = working.counts[state];
        if (count === 0) return null;
        const files = working.files.filter((file) => file.state === state);
        return (
          <section key={state} aria-label={label}>
            <div className="section-head">
              <h3>{label}</h3>
              <span className="muted">{count.toLocaleString()}</span>
            </div>
            {files.map((file) => {
              const slash = file.path.lastIndexOf('/') + 1;
              return (
                <div key={file.path} className="file-row">
                  <button type="button" className="file-main" title={file.path} onClick={() => onOpenChange(file)}>
                    <span className={`file-status ${status}`} aria-hidden="true">
                      {letter}
                    </span>
                    <span className="file-path">
                      <span className="file-name">{file.path.slice(slash)}</span>
                      {(file.oldPath || slash > 0) && (
                        <span className="file-dir">
                          {file.oldPath ? `was ${file.oldPath}` : file.path.slice(0, slash - 1)}
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              );
            })}
            {files.length < count && (
              <div className="details-note">{plural(count - files.length, 'more file')} in Source Control</div>
            )}
          </section>
        );
      })}
      {working.stashes.length > 0 && (
        <section aria-label="Stashes">
          <div className="section-head">
            <h3>Stashes</h3>
            <span className="muted">{working.stashes.length}</span>
          </div>
          {working.stashes.map((stash) => (
            <div key={stash.sha} className="file-row">
              <button
                type="button"
                className="file-main"
                title={stash.message}
                aria-haspopup="menu"
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  onStashMenu(stash, box.left + 24, box.bottom);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onStashMenu(stash, event.clientX, event.clientY);
                }}
              >
                <span className="file-path">
                  <span className="file-name">{stash.message}</span>
                </span>
                <span className="muted nowrap">{relativeDate(stash.date)}</span>
                <MoreIcon size={12} />
              </button>
            </div>
          ))}
        </section>
      )}
      {otherTrees.length > 0 && (
        <section aria-label="Other worktrees">
          <div className="section-head">
            <h3>Other worktrees</h3>
            <span className="muted">{otherTrees.length}</span>
          </div>
          {otherTrees.map((tree) => (
            <div key={tree.path} className="worktree-row">
              <span className="file-path" title={tree.path}>
                <span className="file-name">{tree.branch ?? shortSha(tree.sha)}</span>
                <span className="file-dir">{tree.path}</span>
              </span>
              <button type="button" className="btn tiny outline" onClick={() => onOpenWorktree(tree.path)}>
                Open
              </button>
              {!tree.main && (
                <button type="button" className="btn tiny outline" onClick={() => onRemoveWorktree(tree.path)}>
                  Remove…
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
