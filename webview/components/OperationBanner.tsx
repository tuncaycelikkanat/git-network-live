import type { GitAction, WorkingState } from '../../src/types';
import { plural } from '../utils';
import { AlertIcon } from './Icons';

const NAMES = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  bisect: 'Bisect',
} as const;

interface OperationBannerProps {
  working: WorkingState | null;
  headSha: string | null;
  onAction: (action: GitAction) => void;
  onShowFiles: () => void;
}

export function OperationBanner({ working, headSha, onAction, onShowFiles }: OperationBannerProps) {
  if (!working) return null;
  if (working.operation.kind === 'none') {
    // A squash merge or a stash can leave conflicts without anything to continue or abort.
    if (working.counts.conflicted === 0) return null;
    return (
      <div className="banner" role="status">
        <AlertIcon />
        <strong className="banner-text">Resolve and stage the conflicts</strong>
        <button type="button" className="link-button" onClick={onShowFiles}>
          {plural(working.counts.conflicted, 'conflicted file')}
        </button>
        {headSha && (
          <span className="banner-actions">
            <button
              type="button"
              className="btn outline danger"
              title="Throw the changes away with a hard reset to HEAD"
              onClick={() => onAction({ kind: 'reset', sha: headSha })}
            >
              Reset…
            </button>
          </span>
        )}
      </div>
    );
  }
  const { kind, progress } = working.operation;
  const conflicts = working.counts.conflicted;
  const name = NAMES[kind];

  return (
    <div className="banner" role="status">
      <AlertIcon />
      <span className="banner-text">
        <strong>{name} in progress</strong>
        {progress && <span className="muted"> {progress}</span>}
      </span>
      {conflicts > 0 ? (
        <button type="button" className="link-button" onClick={onShowFiles}>
          {plural(conflicts, 'conflicted file')}
        </button>
      ) : (
        kind !== 'bisect' && <span className="muted">No conflicts left</span>
      )}
      {kind !== 'bisect' && (
        <span className="banner-actions">
          <button
            type="button"
            className="btn outline"
            disabled={conflicts > 0}
            title={conflicts > 0 ? 'Resolve and stage the conflicted files first' : undefined}
            onClick={() => onAction({ kind: 'continueOperation' })}
          >
            Continue
          </button>
          {kind !== 'merge' && (
            <button
              type="button"
              className="btn outline"
              title="Leave this commit out and go on"
              onClick={() => onAction({ kind: 'skipOperation' })}
            >
              Skip
            </button>
          )}
          <button
            type="button"
            className="btn outline danger"
            title={`Return to the state before the ${name.toLowerCase()}`}
            onClick={() => onAction({ kind: 'abortOperation' })}
          >
            Abort
          </button>
        </span>
      )}
    </div>
  );
}
