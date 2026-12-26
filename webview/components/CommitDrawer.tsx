import { useEffect, useState } from 'preact/hooks';
import type { Commit, FileChange } from '../../src/types';
import { EMPTY_TREE, formatDate, shortSha, statusLabel } from '../utils';
import { CheckIcon, CloseIcon, CopyIcon } from './Icons';

interface CommitDrawerProps {
  commit: Commit | null;
  compare: { a: string; b: string } | null;
  files: FileChange[] | null;
  loading: boolean;
  error?: string | null;
  onClose: () => void;
  onSelectSha: (sha: string) => void;
  onOpenDiff: (a: string, b: string, path: string, title: string, oldPath?: string) => void;
}

function messageBody(message: string, subject: string): string {
  const trimmed = message.trim();
  if (!trimmed) return '';
  return trimmed.startsWith(subject) ? trimmed.slice(subject.length).trim() : trimmed;
}

export function CommitDrawer({
  commit,
  compare,
  files,
  loading,
  error = null,
  onClose,
  onSelectSha,
  onOpenDiff,
}: CommitDrawerProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  if (!commit && !compare) return null;

  const copySha = async (sha: string, key: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedKey(key);
    } catch {
      // Clipboard may be restricted in some webview contexts.
    }
  };

  const parent = commit?.parents[0] ?? EMPTY_TREE;
  const items: FileChange[] = files ?? [];
  const title = compare ? 'Compare commits' : (commit?.subject ?? 'Commit');
  const body = commit ? messageBody(commit.message, commit.subject) : '';

  return (
    <aside className="drawer" role="dialog" aria-label={title}>
      <div className="drawer-head">
        <div className="drawer-title-wrap">
          <div className="drawer-title">
            {compare ? `${shortSha(compare.a)} → ${shortSha(compare.b)}` : commit?.subject}
          </div>
          {compare ? (
            <div className="sha-row">
              <button
                type="button"
                className="sha-chip"
                onClick={() => void copySha(compare.a, 'a')}
                title={`Copy base SHA ${compare.a}`}
              >
                <span className="muted">base</span>
                <span>{shortSha(compare.a)}</span>
                {copiedKey === 'a' ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
              </button>
              <button
                type="button"
                className="sha-chip"
                onClick={() => void copySha(compare.b, 'b')}
                title={`Copy target SHA ${compare.b}`}
              >
                <span className="muted">target</span>
                <span>{shortSha(compare.b)}</span>
                {copiedKey === 'b' ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
              </button>
            </div>
          ) : (
            commit && (
              <div className="sha-row">
                <button
                  type="button"
                  className="sha-chip"
                  onClick={() => void copySha(commit.sha, 'commit')}
                  title={`Copy SHA ${commit.sha}`}
                >
                  <span>{shortSha(commit.sha)}</span>
                  {copiedKey === 'commit' ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
                </button>
                {commit.isMerge && <span className="tag tiny">merge</span>}
                {commit.refs.map((ref) => (
                  <span key={ref} className="tag tiny">
                    {ref}
                  </span>
                ))}
              </div>
            )
          )}
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close details" title="Close (Esc)">
          <CloseIcon />
        </button>
      </div>

      {!compare && commit && (
        <>
          <div className="drawer-meta">
            <span>{commit.authorName}</span>
            <span className="muted">&lt;{commit.authorEmail}&gt;</span>
            <span className="muted">{formatDate(commit.date)}</span>
          </div>
          {commit.parents.length > 0 && (
            <div className="drawer-section">
              <div className="section-label">
                {commit.parents.length === 1 ? 'Parent' : `Parents (${commit.parents.length})`}
              </div>
              <div className="parent-list">
                {commit.parents.map((sha) => (
                  <button type="button" key={sha} className="parent-chip" onClick={() => onSelectSha(sha)}>
                    {shortSha(sha)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {body && (
            <div className="drawer-section">
              <div className="section-label">Description</div>
              <pre className="commit-message">{body}</pre>
            </div>
          )}
        </>
      )}

      <div className="drawer-section flex-grow">
        <div className="section-label">Changed files ({items.length})</div>
        {error && <div className="drawer-error">{error}</div>}
        {!error && loading && <div className="drawer-loading">Loading file changes…</div>}
        {!error && !loading && items.length === 0 && <div className="drawer-empty">No file changes</div>}
        <div className="file-list">
          {items.map((file) => {
            const a = compare?.a ?? parent;
            const b = compare?.b ?? commit?.sha ?? '';
            const label = `${shortSha(a)} → ${shortSha(b)} · ${file.path}`;
            return (
              <button
                type="button"
                key={`${file.status}-${file.oldPath ?? ''}-${file.path}`}
                className="file-row"
                onClick={() => onOpenDiff(a, b, file.path, label, file.oldPath)}
                disabled={!b}
                title={b ? `Open diff for ${file.path}` : 'Commit hash unavailable'}
              >
                <span className={`file-status ${file.status.toLowerCase()}`} title={statusLabel(file.status)}>
                  {file.status}
                </span>
                <span className="file-path">
                  {file.oldPath && <span className="old-path">{file.oldPath} → </span>}
                  {file.path}
                </span>
                <span className="file-num">
                  {file.binary ? (
                    <span className="muted">binary</span>
                  ) : (
                    <>
                      <span className={file.additions > 0 ? 'file-add' : 'file-zero'}>+{file.additions}</span>
                      <span className={file.deletions > 0 ? 'file-del' : 'file-zero'}>-{file.deletions}</span>
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
