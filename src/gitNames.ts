import { GitError } from './gitRunner';

/**
 * Why an operation did not complete:
 * - rejected: the remote branch has commits the push would drop (not a fast-forward)
 * - diverged: a fast-forward-only merge or pull is impossible
 * - conflict: stopped with conflicts; the repository is left in that state
 * - empty: there was nothing to apply, commit or stash
 * - changed: the ref moved since the user looked at it
 * - dirty: uncommitted changes are in the way
 * - in-progress: another merge, rebase, cherry-pick or revert has to be finished first
 */
export type GitOpErrorKind =
  | 'rejected'
  | 'diverged'
  | 'conflict'
  | 'empty'
  | 'unmerged'
  | 'changed'
  | 'dirty'
  | 'in-progress'
  | 'exists'
  | 'not-found'
  | 'checked-out'
  | 'no-upstream'
  | 'locked'
  | 'invalid'
  | 'failed';

export class GitOpError extends GitError {
  constructor(
    readonly kind: GitOpErrorKind,
    message: string,
    /** Conflicted paths, for 'conflict' and 'in-progress'. */
    readonly files: string[] = [],
    cause?: GitError,
  ) {
    super(message, cause?.exitCode ?? null, cause?.stdout ?? '', cause?.stderr ?? '');
    this.name = 'GitOpError';
  }
}

/** Validation for names and revisions that reach a git command line. */
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export function assertSha(value: string): void {
  if (!SHA_RE.test(value)) throw new GitOpError('invalid', 'Invalid commit identifier.');
}

export function isFullSha(value: string): boolean {
  return FULL_SHA_RE.test(value);
}

/** For comparisons with what the user saw, where an abbreviation would be ambiguous. */
export function assertFullSha(value: string): void {
  if (!isFullSha(value)) throw new GitOpError('invalid', 'A full commit identifier is required.');
}

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function assertRev(value: string): void {
  const invalid = () => new GitOpError('invalid', 'Invalid revision.');
  if (!value || value.startsWith('-')) throw invalid();
  if (value.includes('..') || value.includes('@{') || value.includes('\\')) throw invalid();
  // Allow Unicode letters (e.g. Turkish branch names like `özellik/giriş`) while
  // rejecting whitespace, control chars and git rev-syntax metacharacters (incl. `^`).
  if (hasControlOrSpace(value) || /[~^:?*[]/.test(value)) throw invalid();
}

/** The rules of `git check-ref-format`, plus no leading dash. */
function isRefName(value: string): boolean {
  if (!value || value.startsWith('-') || value === '@' || value.endsWith('.')) return false;
  if (value.includes('..') || value.includes('@{') || /[~^:?*[\\]/.test(value) || hasControlOrSpace(value))
    return false;
  return value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

export function assertBranchName(value: string): void {
  if (!isRefName(value) || value === 'HEAD') throw new GitOpError('invalid', 'Invalid branch name.');
}

export function assertTagName(value: string): void {
  if (!isRefName(value)) throw new GitOpError('invalid', 'Invalid tag name.');
}

export function assertRemoteName(value: string): void {
  if (!isRefName(value)) throw new GitOpError('invalid', 'Invalid remote name.');
}
