import type { Commit, FileChange } from '../../src/types';
import { EMPTY_TREE, formatDate, shortSha } from '../utils';

interface CommitDrawerProps {
  commit: Commit | null;
  compare: { a: string; b: string } | null;
  files: FileChange[] | null;
  loading: boolean;
  onClose: () => void;
  onSelectSha: (sha: string) => void;
  onOpenDiff: (a: string, b: string, path: string, title: string, oldPath?: string) => void;
}

export function CommitDrawer({ commit, compare, files, loading, onClose, onSelectSha, onOpenDiff }: CommitDrawerProps) {
  if (!commit && !compare) return null;

  const parent = commit?.parents[0] ?? EMPTY_TREE;
  const items: FileChange[] = files ?? [];
  const title = compare ? 'Compare commits' : (commit?.subject ?? 'Commit');

  return (
    <aside className="drawer" role="dialog" aria-label={title}>
      <div className="drawer-head">
        <div>
          <div className="drawer-kicker">{compare ? 'Compare' : 'Commit'}</div>
          <div className="drawer-title">
            {compare ? `${shortSha(compare.a)} → ${shortSha(compare.b)}` : commit?.subject}
          </div>
        </div>
        <button className="icon-button" onClick={onClose} aria-label="Close details">
          ✕
        </button>
      </div>

      {compare ? (
        <div className="drawer-meta">
          <span>A: {compare.a}</span>
          <span>B: {compare.b}</span>
        </div>
      ) : (
        <>
          <div className="drawer-meta">
            <span>{commit?.authorName}</span>
            <span className="muted">&lt;{commit?.authorEmail}&gt;</span>
            <span>{formatDate(commit?.date ?? Date.now())}</span>
          </div>
          <div className="drawer-meta">
            {commit?.refs.map((ref) => (
              <span key={ref} className="tag tiny">
                {ref}
              </span>
            ))}
            {commit?.isMerge && <span className="tag tiny">merge</span>}
            <span>{commit?.parents.length ?? 0} parent(s)</span>
          </div>
          {commit && commit.parents.length > 0 && (
            <div className="drawer-section">
              <div className="drawer-label">Parents</div>
              <div className="parent-list">
                {commit.parents.map((sha) => (
                  <button key={sha} className="parent-chip" onClick={() => onSelectSha(sha)}>
                    {shortSha(sha, 10)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {commit && (
            <div className="drawer-section">
              <div className="drawer-label">Message</div>
              <pre className="commit-message">{commit.message}</pre>
            </div>
          )}
        </>
      )}

      <div className="drawer-section flex-grow">
        <div className="drawer-label">
          {compare ? 'Changed files' : 'Changed files'} ({items.length})
        </div>
        {loading && <div className="drawer-loading">Loading file changes…</div>}
        {!loading && items.length === 0 && <div className="drawer-empty">No file changes.</div>}
        <div className="file-list">
          {items.map((file) => {
            const a = compare?.a ?? parent;
            const b = compare?.b ?? commit?.sha ?? '';
            const label = `${compare ? 'Compare' : 'Commit'} ${shortSha(a)} → ${shortSha(b)} · ${file.path}`;
            return (
              <button
                key={`${file.status}-${file.oldPath ?? ''}-${file.path}`}
                className="file-row"
                onClick={() => onOpenDiff(a, b, file.path, label, file.oldPath)}
                disabled={!b}
                title={`Open diff for ${file.path}`}
              >
                <span className={`file-status ${file.status.toLowerCase()}`}>{file.status}</span>
                <span className="file-path">
                  {file.oldPath && <span className="old-path">{file.oldPath} → </span>}
                  {file.path}
                </span>
                <span className="file-num">{file.binary ? 'binary' : `+${file.additions} -${file.deletions}`}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="drawer-foot">
        <span className="muted">Click a file to open a side-by-side diff</span>
      </div>
    </aside>
  );
}
