import type { Commit } from '../../src/types';
import { formatDate, relativeDate, shortSha } from '../utils';

interface TooltipProps {
  commit: Commit | null;
  x: number;
  y: number;
}

export function Tooltip({ commit, x, y }: TooltipProps) {
  if (!commit) return null;
  const left = Math.min(Math.max(8, x + 18), window.innerWidth - 360);
  const top = Math.min(Math.max(8, y + 18), window.innerHeight - 340);

  return (
    <div className="tooltip" style={{ left, top }} role="tooltip">
      <div className="tooltip-head">
        <span className="tooltip-sha">{shortSha(commit.sha, 10)}</span>
        {commit.isMerge && <span className="tag tiny">merge</span>}
        {commit.refs.slice(0, 2).map((ref) => (
          <span key={ref} className="tag tiny">
            {ref}
          </span>
        ))}
      </div>
      <div className="tooltip-subject">{commit.subject}</div>
      <div className="tooltip-meta">
        <span className="mini-dot" style={{ background: commit.authorColorLight }} />
        <span>{commit.authorName}</span>
        <span className="muted">&lt;{commit.authorEmail}&gt;</span>
      </div>
      <div className="tooltip-meta">
        {relativeDate(commit.date)} · {formatDate(commit.date)}
      </div>
      <div className="tooltip-meta">
        {commit.parents.length} parent{commit.parents.length === 1 ? '' : 's'} · {commit.message.length} chars
      </div>
      {commit.message && commit.message.length > commit.subject.length + 2 && (
        <div className="tooltip-message">{commit.message.slice(0, 220)}</div>
      )}
    </div>
  );
}
