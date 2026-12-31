import type { ComponentChildren } from 'preact';
import type { Commit } from '../../src/types';
import { formatDate, relativeDate, shortSha } from '../utils';
import { Avatar } from './Avatar';
import { CopyIcon } from './Icons';

const ISSUE_RE = /(^|[^\w/&#])#(\d{1,12})\b/g;

/** Turns `#123` into buttons. Everything else stays plain text. */
export function linkIssues(text: string, onOpenIssue: ((issue: string) => void) | null): ComponentChildren[] {
  if (!onOpenIssue) return [text];
  const parts: ComponentChildren[] = [];
  let end = 0;
  for (const match of text.matchAll(ISSUE_RE)) {
    const start = match.index + match[1].length;
    const issue = match[2];
    parts.push(text.slice(end, start));
    parts.push(
      <button
        key={start}
        type="button"
        className="link-button inline"
        title={`Open #${issue} on the web`}
        onClick={() => onOpenIssue(issue)}
      >
        #{issue}
      </button>,
    );
    end = start + issue.length + 1;
  }
  parts.push(text.slice(end));
  return parts;
}

function bodyOf(commit: Commit): string {
  const message = commit.message.trim();
  return message.startsWith(commit.subject) ? message.slice(commit.subject.length).trim() : message;
}

export interface CommitDetailsProps {
  commit: Commit;
  children: Commit[];
  /** Subjects of loaded commits, to describe the parents. */
  subjectOf: (sha: string) => string | undefined;
  isHead: boolean;
  dark: boolean;
  onGoTo: (sha: string) => void;
  onCopySha: (sha: string) => void;
  onOpenIssue: ((issue: string) => void) | null;
  onOpenWeb: (() => void) | null;
}

function Relatives({
  label,
  commits,
  onGoTo,
}: {
  label: string;
  commits: Array<{ sha: string; subject?: string }>;
  onGoTo: (sha: string) => void;
}) {
  if (commits.length === 0) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {commits.map(({ sha, subject }) => (
          <button key={sha} type="button" className="relative" title={subject ?? sha} onClick={() => onGoTo(sha)}>
            <span className="sha">{shortSha(sha)}</span>
            {subject && <span className="relative-subject">{subject}</span>}
          </button>
        ))}
      </dd>
    </>
  );
}

export function CommitDetails({
  commit,
  children,
  subjectOf,
  isHead,
  dark,
  onGoTo,
  onCopySha,
  onOpenIssue,
  onOpenWeb,
}: CommitDetailsProps) {
  const body = bodyOf(commit);
  return (
    <section className="details-info" aria-label="Commit">
      <p className="details-subject">{linkIssues(commit.subject, onOpenIssue)}</p>
      <div className="details-author">
        <Avatar commit={commit} dark={dark} large />
        <div>
          <div>
            <strong>{commit.authorName}</strong> <span className="muted">{commit.authorEmail}</span>
          </div>
          <div className="muted">
            {formatDate(commit.date)} ({relativeDate(commit.date)})
          </div>
        </div>
      </div>
      {body && <div className="commit-message">{linkIssues(body, onOpenIssue)}</div>}
      <dl className="details-meta">
        <dt>Commit</dt>
        <dd>
          <button
            type="button"
            className="sha-copy"
            title={`Copy ${commit.sha}`}
            aria-label={`Copy SHA ${shortSha(commit.sha)}`}
            onClick={() => onCopySha(commit.sha)}
          >
            {shortSha(commit.sha)} <CopyIcon size={12} />
          </button>
          {onOpenWeb && (
            <button type="button" className="link-button inline" onClick={onOpenWeb}>
              Open on web
            </button>
          )}
        </dd>
        {(isHead || commit.refs.length > 0) && (
          <>
            <dt>Refs</dt>
            <dd className="details-refs">
              {isHead && <span className="tag head">HEAD</span>}
              {commit.refs.map((ref) => (
                <span key={ref} className={`tag ${commit.refKinds?.[ref] ?? ''}`} title={ref}>
                  {ref}
                </span>
              ))}
            </dd>
          </>
        )}
        <Relatives
          label={commit.parents.length === 1 ? 'Parent' : 'Parents'}
          commits={commit.parents.map((sha) => ({ sha, subject: subjectOf(sha) }))}
          onGoTo={onGoTo}
        />
        <Relatives label={children.length === 1 ? 'Child' : 'Children'} commits={children} onGoTo={onGoTo} />
      </dl>
    </section>
  );
}
