import type { Commit } from '../../src/types';
import { formatDate, relativeDate, shortSha } from '../utils';

interface TooltipProps {
  commit: Commit | null;
  x: number;
  y: number;
  dark?: boolean;
}

function extractBody(message: string, subject: string): string {
  const trimmed = message.trim();
  if (!trimmed) return '';
  const withoutSubject = trimmed.startsWith(subject) ? trimmed.slice(subject.length).trim() : trimmed;
  if (!withoutSubject) return '';
  if (withoutSubject.length <= 180) return withoutSubject;
  const cut = withoutSubject.slice(0, 180);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 120 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function Tooltip({ commit, x, y, dark = true }: TooltipProps) {
  if (!commit) return null;
  const left = Math.max(8, Math.min(x + 16, window.innerWidth - 336));
  const top = Math.max(8, Math.min(y + 16, window.innerHeight - 240));
  const authorColor = dark ? commit.authorColor : commit.authorColorLight;
  const body = extractBody(commit.message, commit.subject);
  const extraRefs = commit.refs.length > 2 ? commit.refs.length - 2 : 0;

  return (
    <div className="tooltip" style={{ left, top }} role="tooltip">
      <div className="tooltip-head">
        <span className="tooltip-sha">{shortSha(commit.sha)}</span>
        {commit.isMerge && <span className="tag tiny">merge</span>}
        {commit.refs.slice(0, 2).map((ref) => (
          <span key={ref} className="tag tiny">
            {ref}
          </span>
        ))}
        {extraRefs > 0 && <span className="tag tiny">+{extraRefs}</span>}
      </div>
      <div className="tooltip-subject">{commit.subject}</div>
      <div className="tooltip-meta">
        <span className="mini-dot" style={{ background: authorColor }} />
        <span>{commit.authorName}</span>
        <span className="muted">·</span>
        <span className="muted" title={formatDate(commit.date)}>
          {relativeDate(commit.date)}
        </span>
        {commit.parents.length !== 1 && (
          <>
            <span className="muted">·</span>
            <span className="muted">{commit.parents.length === 0 ? 'root' : `${commit.parents.length} parents`}</span>
          </>
        )}
      </div>
      {body && <div className="tooltip-message">{body}</div>}
    </div>
  );
}
