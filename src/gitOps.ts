import { existsSync, lstatSync, readdirSync, realpathSync } from 'fs';
import { readFile } from 'fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'path';
import {
  assertBranchName,
  assertFullSha,
  assertRemoteName,
  assertRev,
  assertSha,
  assertTagName,
  GitOpError,
  isFullSha,
} from './gitNames';
import { GitError, runGit } from './gitRunner';
import type { GitMode, GitRunOptions } from './gitRunner';

export { GitOpError } from './gitNames';
export type { GitOpErrorKind } from './gitNames';

/** What a write resolves with. `warning` is set when it took effect but something after it went wrong. */
export interface OpResult {
  output: string;
  warning?: string;
}

export type OperationKind = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface OperationState {
  kind: OperationKind;
  /** Also filled when a squash merge or a stash left conflicts, although `kind` is 'none' then. */
  conflictedFiles: string[];
  /** Rebase only: the step being applied, counted from 1. */
  progress?: { current: number; total: number };
  /** Rebase only: the branch being rebased. */
  branch?: string;
}

export interface RemoteInfo {
  name: string;
  /** URLs without credentials, safe to display. */
  fetchUrl: string;
  /** One per line: a push goes to all of them. */
  pushUrl: string;
}

export interface StashInfo {
  sha: string;
  /** Position at the time of listing. Address stashes by `sha`: positions shift. */
  index: number;
  message: string;
  baseSha: string;
  /** Unix seconds. */
  date: number;
  branch: string | null;
}

export interface WorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  isMain: boolean;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  lockReason?: string;
  /** Its directory is missing. */
  prunable: boolean;
}

export type MergeMode = 'default' | 'no-ff' | 'ff-only' | 'squash';
export type ResetMode = 'soft' | 'mixed' | 'hard';
export type PullMode = 'ff-only' | 'merge' | 'rebase';

// Failures are told apart by their text where git offers nothing better, so ask for the untranslated messages.
const UNTRANSLATED = { LANGUAGE: 'en' };
// The pre-push hook may run a test suite.
const PUSH_TIMEOUT_MS = 10 * 60_000;

const DIRTY_RE =
  /would be overwritten by|have unstaged changes|contains uncommitted changes|commit your changes or stash them|contains modified or untracked files|could not restore untracked files|would lose untracked files|not uptodate/i;
const EMPTY_RE = /is now empty|nothing to commit|nothing added to commit/i;
const CONFLICT_RE = /^CONFLICT |fix conflicts|resolve all conflicts|after resolving the conflicts/im;

export function stripCredentials(text: string): string {
  return (
    text
      .replace(/(https?:\/\/)[^\s/?#]*@/gi, '$1')
      // Some hosts accept an access token in the query string. In two steps, because a remote controls this text and one
      // pattern for both would take quadratic time.
      .replace(/https?:\/\/[^\s'"]+/gi, (url) => url.replace(/[?#].*$/s, ''))
      .replace(/(:\/\/[^\s/?#:@]*):[^\s/?#]*@/g, '$1@')
  );
}

function toOpError(error: unknown): unknown {
  if (error instanceof GitOpError || !(error instanceof GitError)) return error;
  const cause = new GitError(
    stripCredentials(error.message),
    error.exitCode,
    stripCredentials(error.stdout),
    stripCredentials(error.stderr),
  );
  const dirty = error.exitCode !== null && DIRTY_RE.test(`${error.stderr}\n${error.stdout}`);
  return new GitOpError(dirty ? 'dirty' : 'failed', cause.message, [], cause);
}

async function run(mode: GitMode, repoPath: string, args: string[], options: GitRunOptions = {}): Promise<string> {
  try {
    return await runGit(mode, repoPath, args, mode === 'read' ? options : { ...options, env: UNTRANSLATED });
  } catch (error) {
    throw toOpError(error);
  }
}

/** Output of a query that answers "no" with exit code 1, or null for that answer. */
async function query(repoPath: string, args: string[]): Promise<string | null> {
  try {
    return await run('read', repoPath, args);
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return null;
    throw error;
  }
}

const verifyRev = async (repoPath: string, rev: string): Promise<string | null> =>
  (await query(repoPath, ['rev-parse', '--quiet', '--verify', rev]))?.trim() ?? null;

const isAncestor = async (repoPath: string, ancestor: string, descendant: string): Promise<boolean> =>
  (await query(repoPath, ['merge-base', '--is-ancestor', ancestor, descendant])) !== null;

interface RefDetails {
  sha: string;
  /** Commit behind an annotated tag. */
  peeled: string;
  upstream: string;
  upstreamRemote: string;
  worktreePath: string;
}

/** Reads one ref by its exact name, also on file systems that ignore case. */
async function readRef(repoPath: string, fullRef: string): Promise<RefDetails | null> {
  const format = '%(refname)%09%(objectname)%09%(*objectname)%09%(upstream)%09%(upstream:remotename)%09%(worktreepath)';
  const output = await run('read', repoPath, ['for-each-ref', `--format=${format}`, fullRef]);
  for (const line of output.split('\n')) {
    const [name, sha, peeled, upstream, upstreamRemote, worktreePath] = line.split('\t');
    if (name === fullRef) return { sha, peeled, upstream, upstreamRemote, worktreePath };
  }
  return null;
}

async function requireBranch(repoPath: string, name: string, expectedSha?: string): Promise<RefDetails> {
  assertBranchName(name);
  if (expectedSha !== undefined) assertFullSha(expectedSha);
  const ref = await readRef(repoPath, `refs/heads/${name}`);
  if (!ref) throw new GitOpError('not-found', `Branch "${name}" does not exist.`);
  if (expectedSha !== undefined && ref.sha !== expectedSha.toLowerCase()) {
    throw new GitOpError('changed', `Branch "${name}" has moved since you last saw it. Refresh and try again.`);
  }
  return ref;
}

async function requireNewBranch(repoPath: string, name: string): Promise<void> {
  assertBranchName(name);
  if (await readRef(repoPath, `refs/heads/${name}`)) {
    throw new GitOpError('exists', `A branch named "${name}" already exists.`);
  }
}

async function resolveCommit(repoPath: string, sha: string): Promise<string> {
  assertSha(sha);
  const commit = await verifyRev(repoPath, `${sha}^{commit}`);
  if (!commit) throw new GitOpError('not-found', `Commit ${sha.slice(0, 10)} does not exist.`);
  return commit;
}

interface Target {
  kind: 'branch' | 'remote' | 'tag' | 'commit';
  /** Name without its refs/ prefix. */
  short: string;
  /** Unambiguous argument for git: a full ref name or SHA. */
  rev: string;
  commit: string;
}

/** Finds what a label in the graph refers to. Local branches win over remote ones, then tags, then commits. */
async function resolveTarget(repoPath: string, ref: string): Promise<Target> {
  assertRev(ref);
  const prefixes = [
    ['refs/heads/', 'branch'],
    ['refs/remotes/', 'remote'],
    ['refs/tags/', 'tag'],
  ] as const;
  if (!isFullSha(ref)) {
    for (const [prefix, kind] of prefixes) {
      if (ref.startsWith('refs/') && !ref.startsWith(prefix)) continue;
      const rev = ref.startsWith('refs/') ? ref : prefix + ref;
      if (!(await readRef(repoPath, rev))) continue;
      const commit = await verifyRev(repoPath, `${rev}^{commit}`);
      if (!commit) throw new GitOpError('invalid', `"${ref}" does not point to a commit.`);
      return { kind, short: rev.slice(prefix.length), rev, commit };
    }
  }
  if (ref === 'HEAD' || /^[0-9a-f]{7,64}$/i.test(ref)) {
    const commit = await verifyRev(repoPath, `${ref}^{commit}`);
    if (commit) return { kind: 'commit', short: ref, rev: commit, commit };
  }
  throw new GitOpError('not-found', `"${ref}" does not exist.`);
}

async function readHead(repoPath: string): Promise<{ branch: string | null; sha: string | null }> {
  const [symbolic, sha] = await Promise.all([
    query(repoPath, ['symbolic-ref', '--quiet', 'HEAD']),
    verifyRev(repoPath, 'HEAD'),
  ]);
  return { branch: symbolic?.trim().replace(/^refs\/heads\//, '') || null, sha };
}

async function listConflicts(repoPath: string): Promise<string[]> {
  const output = await run('read', repoPath, ['ls-files', '--unmerged', '--full-name', '-z']);
  const paths = output
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  return [...new Set(paths)];
}

const readText = async (path: string): Promise<string | null> => {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return null;
  }
};

export async function getOperationState(repoPath: string): Promise<OperationState> {
  const [gitDirOutput, conflictedFiles, cherryPickHead, revertHead] = await Promise.all([
    run('read', repoPath, ['rev-parse', '--absolute-git-dir']),
    listConflicts(repoPath),
    verifyRev(repoPath, 'CHERRY_PICK_HEAD'),
    verifyRev(repoPath, 'REVERT_HEAD'),
  ]);
  const gitDir = gitDirOutput.replace(/\r?\n$/, '');

  // A rebase uses the other states for its own steps, so it has to be checked first.
  for (const [dir, currentFile, totalFile] of [
    ['rebase-merge', 'msgnum', 'end'],
    ['rebase-apply', 'next', 'last'],
  ]) {
    const path = join(gitDir, dir);
    // `git am` shares this directory and marks it with this file.
    if (!existsSync(path) || existsSync(join(path, 'applying'))) continue;
    const [current, total, headName] = await Promise.all(
      [currentFile, totalFile, 'head-name'].map((file) => readText(join(path, file))),
    );
    const state: OperationState = { kind: 'rebase', conflictedFiles };
    if (Number(total) > 0) state.progress = { current: Number(current), total: Number(total) };
    if (headName?.startsWith('refs/heads/')) state.branch = headName.slice('refs/heads/'.length);
    return state;
  }
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) return { kind: 'merge', conflictedFiles };
  if (cherryPickHead) return { kind: 'cherry-pick', conflictedFiles };
  if (revertHead) return { kind: 'revert', conflictedFiles };
  // Between two commits of a series only the to-do list is left.
  const todo = await readText(join(gitDir, 'sequencer', 'todo'));
  if (todo) return { kind: /^revert\b/m.test(todo) ? 'revert' : 'cherry-pick', conflictedFiles };
  if (existsSync(join(gitDir, 'BISECT_LOG'))) return { kind: 'bisect', conflictedFiles };
  return { kind: 'none', conflictedFiles };
}

async function requireIdle(repoPath: string, allowConflicts = false): Promise<void> {
  const { kind, conflictedFiles } = await getOperationState(repoPath);
  if (kind !== 'none' && kind !== 'bisect') {
    throw new GitOpError('in-progress', `A ${kind} is in progress. Continue or abort it first.`, conflictedFiles);
  }
  if (!allowConflicts && conflictedFiles.length > 0) {
    throw new GitOpError('in-progress', 'Resolve the conflicted files first.', conflictedFiles);
  }
}

/** Runs a command that may stop halfway with conflicts, and reports that as such. */
async function integrate(repoPath: string, label: string, args: string[]): Promise<OpResult> {
  let output: string;
  try {
    output = await run('write', repoPath, args);
  } catch (error) {
    if (!(error instanceof GitOpError)) throw error;
    const files = await listConflicts(repoPath);
    const text = `${error.stderr}\n${error.stdout}`;
    if (files.length > 0) {
      const count = files.length === 1 ? '1 file' : `${files.length} files`;
      throw new GitOpError('conflict', `${label} stopped with conflicts in ${count}.`, files, error);
    }
    if (error.kind === 'failed' && error.exitCode !== null) {
      // rerere can resolve and stage every conflict, and git still stops for a review.
      if (CONFLICT_RE.test(text)) {
        throw new GitOpError('conflict', `${label} stopped. Review the resolved files and continue.`, [], error);
      }
      if (EMPTY_RE.test(text)) {
        throw new GitOpError('empty', `${label} stopped: the commit changes nothing on this branch.`, [], error);
      }
    }
    throw error;
  }
  // Restoring an autostash can conflict although git reports success.
  if ((await listConflicts(repoPath)).length > 0) {
    return { output, warning: `${label} finished, but restoring your uncommitted changes caused conflicts.` };
  }
  return { output };
}

/** Runs a command that switches HEAD. A failing post-checkout hook cannot undo that, so it is only a warning. */
async function moveHead(
  repoPath: string,
  args: string[],
  expected: { branch: string | null; sha: string },
): Promise<OpResult> {
  const before = await readHead(repoPath);
  try {
    return { output: await run('write', repoPath, args) };
  } catch (error) {
    if (!(error instanceof GitOpError)) throw error;
    const after = await readHead(repoPath);
    const moved = after.branch !== before.branch || after.sha !== before.sha;
    if (!moved || after.branch !== expected.branch || after.sha !== expected.sha) throw error;
    return { output: error.stdout, warning: `The checkout succeeded, but a hook failed: ${error.message}` };
  }
}

export async function fetchAll(repoPath: string): Promise<string> {
  return run('network', repoPath, ['fetch', '--all', '--prune', '--tags']);
}

const remoteNames = async (repoPath: string): Promise<string[]> =>
  (await run('read', repoPath, ['remote'])).split(/\r?\n/).filter(Boolean);

export async function checkout(repoPath: string, ref: string): Promise<OpResult> {
  const target = await resolveTarget(repoPath, ref);
  if (target.kind === 'branch') {
    return moveHead(repoPath, ['switch', target.short], { branch: target.short, sha: target.commit });
  }
  if (target.kind === 'remote') {
    // Remote names may contain slashes themselves.
    const remote = (await remoteNames(repoPath))
      .filter((name) => target.short.startsWith(`${name}/`))
      .sort((a, b) => b.length - a.length)[0];
    const local = remote ? target.short.slice(remote.length + 1) : '';
    if (local && local !== 'HEAD' && !(await readRef(repoPath, `refs/heads/${local}`))) {
      assertBranchName(local);
      return moveHead(repoPath, ['switch', '--track', '-c', local, target.rev], { branch: local, sha: target.commit });
    }
  }
  return moveHead(repoPath, ['switch', '--detach', target.rev], { branch: null, sha: target.commit });
}

export async function createBranch(
  repoPath: string,
  name: string,
  startSha: string,
  options: { checkout?: boolean } = {},
): Promise<OpResult> {
  assertBranchName(name);
  const sha = await resolveCommit(repoPath, startSha);
  await requireNewBranch(repoPath, name);
  if (options.checkout) return moveHead(repoPath, ['switch', '--no-track', '-c', name, sha], { branch: name, sha });
  return { output: await run('write', repoPath, ['branch', '--no-track', name, sha]) };
}

export async function renameBranch(
  repoPath: string,
  oldName: string,
  newName: string,
  expectedSha: string,
): Promise<OpResult> {
  assertBranchName(newName);
  await requireBranch(repoPath, oldName, expectedSha);
  await requireNewBranch(repoPath, newName);
  return { output: await run('write', repoPath, ['branch', '-m', oldName, newName]) };
}

export async function deleteBranch(
  repoPath: string,
  name: string,
  expectedSha: string,
  options: { force?: boolean } = {},
): Promise<OpResult> {
  const ref = await requireBranch(repoPath, name, expectedSha);
  if (ref.worktreePath) {
    throw new GitOpError('checked-out', `Branch "${name}" is checked out in ${ref.worktreePath}.`);
  }
  if (!options.force) {
    // The same comparison as `git branch -d`: against the upstream, or HEAD without one.
    const base = (ref.upstream && (await verifyRev(repoPath, ref.upstream))) || (await verifyRev(repoPath, 'HEAD'));
    if (!base || !(await isAncestor(repoPath, ref.sha, base))) {
      throw new GitOpError('unmerged', `Branch "${name}" has commits that are not merged yet.`);
    }
  }
  return { output: await run('write', repoPath, ['branch', options.force ? '-D' : '-d', '--', name]) };
}

/** `upstream` is a remote-tracking or local branch such as `origin/main`; null removes the setting. */
export async function setUpstream(repoPath: string, branch: string, upstream: string | null): Promise<OpResult> {
  const ref = await requireBranch(repoPath, branch);
  if (upstream === null) {
    if (!ref.upstream) return { output: '' };
    return { output: await run('write', repoPath, ['branch', '--unset-upstream', branch]) };
  }
  assertRev(upstream);
  const candidates = upstream.startsWith('refs/') ? [upstream] : [`refs/remotes/${upstream}`, `refs/heads/${upstream}`];
  for (const candidate of candidates) {
    if (await readRef(repoPath, candidate)) {
      return { output: await run('write', repoPath, ['branch', `--set-upstream-to=${candidate}`, branch]) };
    }
  }
  throw new GitOpError('not-found', `"${upstream}" does not exist.`);
}

export async function createTag(repoPath: string, name: string, sha: string, message?: string): Promise<OpResult> {
  assertTagName(name);
  const commit = await resolveCommit(repoPath, sha);
  if (await readRef(repoPath, `refs/tags/${name}`)) {
    throw new GitOpError('exists', `A tag named "${name}" already exists.`);
  }
  if (message?.trim()) {
    // The default cleanup would drop lines starting with '#'.
    const args = ['tag', '--annotate', '--cleanup=whitespace', '--file=-', name, commit];
    return { output: await run('write', repoPath, args, { input: message }) };
  }
  if ((await query(repoPath, ['config', '--type=bool', '--get', 'tag.gpgSign']))?.trim() === 'true') {
    throw new GitOpError('invalid', 'Your git configuration signs every tag, and a signed tag needs a message.');
  }
  return { output: await run('write', repoPath, ['tag', name, commit]) };
}

/** `expectedSha` may be the tag object or the commit it points to. */
export async function deleteTag(repoPath: string, name: string, expectedSha: string): Promise<OpResult> {
  assertTagName(name);
  assertFullSha(expectedSha);
  const fullRef = `refs/tags/${name}`;
  const ref = await readRef(repoPath, fullRef);
  if (!ref) throw new GitOpError('not-found', `Tag "${name}" does not exist.`);
  if (![ref.sha, ref.peeled].includes(expectedSha.toLowerCase())) {
    throw new GitOpError('changed', `Tag "${name}" has moved since you last saw it. Refresh and try again.`);
  }
  return { output: await run('write', repoPath, ['update-ref', '-d', fullRef, ref.sha]) };
}

async function requireRemote(repoPath: string, name: string): Promise<void> {
  assertRemoteName(name);
  if (!(await remoteNames(repoPath)).includes(name)) {
    throw new GitOpError('not-found', `Remote "${name}" does not exist.`);
  }
}

async function runPush(repoPath: string, remote: string, options: string[], refspec: string): Promise<OpResult> {
  try {
    const args = ['push', '--porcelain', ...options, remote, refspec];
    return { output: await run('network', repoPath, args, { timeout: PUSH_TIMEOUT_MS }) };
  } catch (error) {
    if (!(error instanceof GitOpError)) throw error;
    // Porcelain lines look like "!<TAB>from:to<TAB>[rejected] (reason)" and are never translated.
    const summary = /^!\t[^\t]*\t(.*)$/m.exec(error.stdout)?.[1] ?? '';
    if (summary.startsWith('[remote rejected]')) {
      const reason = summary.replace(/^\[remote rejected\]\s*/, '').replace(/^\((.*)\)$/, '$1');
      throw new GitOpError('failed', `${remote} refused the push: ${reason}`, [], error);
    }
    if (summary.startsWith('[rejected]')) {
      if (summary.includes('stale info')) {
        const message = `The branch or tag on ${remote} has changed since you last saw it. Fetch and try again.`;
        throw new GitOpError('changed', message, [], error);
      }
      if (summary.includes('already exists')) {
        throw new GitOpError('exists', `A different tag with this name already exists on ${remote}.`, [], error);
      }
      const message = `${remote} has commits that you do not have locally. Pull first, or push with a lease.`;
      throw new GitOpError('rejected', message, [], error);
    }
    throw error;
  }
}

const lease = (fullRef: string, sha: string): string => `--force-with-lease=${fullRef}:${sha}`;

export async function push(
  repoPath: string,
  options: {
    remote: string;
    branch: string;
    /** Defaults to the same name as `branch`. */
    remoteBranch?: string;
    setUpstream?: boolean;
    /** Overwrite the remote branch, but only while it is still at this SHA. */
    forceWithLease?: { expectedRemoteSha: string };
  },
): Promise<OpResult> {
  const { remote, branch, remoteBranch = branch, forceWithLease } = options;
  assertBranchName(remoteBranch);
  if (forceWithLease) assertFullSha(forceWithLease.expectedRemoteSha);
  await requireRemote(repoPath, remote);
  await requireBranch(repoPath, branch);
  const destination = `refs/heads/${remoteBranch}`;
  const flags = options.setUpstream ? ['--set-upstream'] : [];
  if (forceWithLease) flags.push(lease(destination, forceWithLease.expectedRemoteSha));
  return runPush(repoPath, remote, flags, `refs/heads/${branch}:${destination}`);
}

export async function deleteRemoteBranch(
  repoPath: string,
  remote: string,
  branch: string,
  expectedSha: string,
): Promise<OpResult> {
  assertBranchName(branch);
  assertFullSha(expectedSha);
  await requireRemote(repoPath, remote);
  const fullRef = `refs/heads/${branch}`;
  return runPush(repoPath, remote, ['--no-follow-tags', lease(fullRef, expectedSha)], `:${fullRef}`);
}

export async function pushTag(repoPath: string, remote: string, name: string): Promise<OpResult> {
  assertTagName(name);
  await requireRemote(repoPath, remote);
  const fullRef = `refs/tags/${name}`;
  if (!(await readRef(repoPath, fullRef))) throw new GitOpError('not-found', `Tag "${name}" does not exist.`);
  return runPush(repoPath, remote, ['--no-follow-tags'], `${fullRef}:${fullRef}`);
}

async function mergeTarget(repoPath: string, target: Target, mode: MergeMode): Promise<OpResult> {
  await requireIdle(repoPath);
  if (mode === 'ff-only') {
    const head = await verifyRev(repoPath, 'HEAD');
    if (
      head &&
      !(await isAncestor(repoPath, head, target.commit)) &&
      !(await isAncestor(repoPath, target.commit, head))
    ) {
      throw new GitOpError('diverged', `The current branch and "${target.short}" have diverged.`);
    }
  }
  const flags: Record<MergeMode, string[]> = {
    default: [],
    'no-ff': ['--no-ff'],
    'ff-only': ['--ff-only'],
    // git refuses --squash when merge.ff is set to false.
    squash: ['--ff', '--squash'],
  };
  // The default message quotes the argument as given, so use the short name unless it means something else.
  let rev = target.rev;
  if (target.kind !== 'commit') {
    const meaning = await query(repoPath, ['rev-parse', '--quiet', '--verify', '--symbolic-full-name', target.short]);
    if (meaning?.trim() === target.rev) rev = target.short;
  }
  return integrate(repoPath, 'Merge', ['merge', '--no-edit', ...flags[mode], rev]);
}

/** Merges into the current branch. A squash merge leaves its result staged and does not commit. */
export async function merge(repoPath: string, branch: string, options: { mode?: MergeMode } = {}): Promise<OpResult> {
  return mergeTarget(repoPath, await resolveTarget(repoPath, branch), options.mode ?? 'default');
}

/** `-m` arguments when any of the commits is a merge. */
async function mainlineArgs(repoPath: string, commits: string[], mainline = 1): Promise<string[]> {
  if (!Number.isInteger(mainline) || mainline < 1) throw new GitOpError('invalid', 'Invalid parent number.');
  const output = await run('read', repoPath, ['rev-list', '--no-walk=unsorted', '--parents', ...commits]);
  const parentCounts = output
    .trim()
    .split('\n')
    .map((line) => line.trim().split(' ').length - 1);
  if (!parentCounts.some((count) => count > 1)) return [];
  if (parentCounts.some((count) => count < mainline)) {
    throw new GitOpError('invalid', `Not every selected commit has a parent ${mainline}.`);
  }
  return ['-m', String(mainline)];
}

/** Applies commits in the given order. For merge commits, `mainline` is the parent to compare with (default 1). */
export async function cherryPick(
  repoPath: string,
  shas: string | string[],
  options: { mainline?: number } = {},
): Promise<OpResult> {
  const list = typeof shas === 'string' ? [shas] : shas;
  if (list.length === 0) throw new GitOpError('invalid', 'No commits were selected.');
  list.forEach(assertSha);
  const commits: string[] = [];
  for (const sha of list) commits.push(await resolveCommit(repoPath, sha));
  const mainline = await mainlineArgs(repoPath, commits, options.mainline);
  await requireIdle(repoPath);
  return integrate(repoPath, 'Cherry-pick', ['cherry-pick', ...mainline, ...commits]);
}

export async function revert(repoPath: string, sha: string, options: { mainline?: number } = {}): Promise<OpResult> {
  const commit = await resolveCommit(repoPath, sha);
  const mainline = await mainlineArgs(repoPath, [commit], options.mainline);
  await requireIdle(repoPath);
  return integrate(repoPath, 'Revert', ['revert', '--no-edit', ...mainline, commit]);
}

async function requireHead(repoPath: string, expectedHead: string): Promise<void> {
  assertFullSha(expectedHead);
  if ((await verifyRev(repoPath, 'HEAD')) !== expectedHead.toLowerCase()) {
    throw new GitOpError('changed', 'The current branch has moved since you last saw it. Refresh and try again.');
  }
}

async function rebaseOnto(repoPath: string, target: Target): Promise<OpResult> {
  await requireIdle(repoPath);
  return integrate(repoPath, 'Rebase', ['rebase', target.rev]);
}

/** Rebases the current branch onto a ref or commit. */
export async function rebase(
  repoPath: string,
  onto: string,
  options: { expectedHead?: string } = {},
): Promise<OpResult> {
  const target = await resolveTarget(repoPath, onto);
  if (!(await readHead(repoPath)).branch) throw new GitOpError('invalid', 'Check out a branch before rebasing.');
  if (options.expectedHead !== undefined) await requireHead(repoPath, options.expectedHead);
  return rebaseOnto(repoPath, target);
}

/** Moves the current branch. 'hard' also discards uncommitted changes to tracked files. */
export async function resetTo(repoPath: string, sha: string, mode: ResetMode, expectedHead: string): Promise<OpResult> {
  if (!['soft', 'mixed', 'hard'].includes(mode)) throw new GitOpError('invalid', 'Invalid reset mode.');
  const commit = await resolveCommit(repoPath, sha);
  // Resetting is how conflicts of a squash merge or a stash are thrown away.
  await requireIdle(repoPath, true);
  await requireHead(repoPath, expectedHead);
  return { output: await run('write', repoPath, ['reset', `--${mode}`, commit, '--']) };
}

/** `expected` guards against acting on another operation than the one the user was shown. */
async function requireOperation(repoPath: string, expected?: OperationKind): Promise<OperationState> {
  const state = await getOperationState(repoPath);
  if (expected !== undefined && state.kind !== expected) {
    throw new GitOpError('changed', `The ${expected} is no longer in progress. Refresh and try again.`);
  }
  if (state.kind === 'none') throw new GitOpError('invalid', 'No operation is in progress.');
  return state;
}

const operationLabel = (kind: OperationKind): string => kind[0].toUpperCase() + kind.slice(1);

export async function continueOperation(repoPath: string, expected?: OperationKind): Promise<OpResult> {
  const { kind, conflictedFiles } = await requireOperation(repoPath, expected);
  if (kind === 'bisect') throw new GitOpError('invalid', 'Mark the commit as good or bad to continue a bisect.');
  if (conflictedFiles.length > 0) {
    throw new GitOpError('conflict', 'Resolve and stage the conflicted files first.', conflictedFiles);
  }
  return integrate(repoPath, operationLabel(kind), [kind, '--continue']);
}

export async function skipOperation(repoPath: string, expected?: OperationKind): Promise<OpResult> {
  const { kind } = await requireOperation(repoPath, expected);
  if (kind === 'merge') throw new GitOpError('invalid', 'A merge cannot be skipped. Abort it instead.');
  if (kind === 'bisect') return { output: await run('write', repoPath, ['bisect', 'skip']) };
  return integrate(repoPath, operationLabel(kind), [kind, '--skip']);
}

export async function abortOperation(repoPath: string, expected?: OperationKind): Promise<OpResult> {
  const { kind } = await requireOperation(repoPath, expected);
  return { output: await run('write', repoPath, kind === 'bisect' ? ['bisect', 'reset'] : [kind, '--abort']) };
}

export async function listRemotes(repoPath: string): Promise<RemoteInfo[]> {
  const remotes = new Map<string, RemoteInfo>();
  for (const line of (await run('read', repoPath, ['remote', '-v'])).split(/\r?\n/)) {
    const match = /^([^\t]+)\t(.*) \((fetch|push)\)/.exec(line);
    if (!match) continue;
    const [, name, rawUrl, direction] = match;
    const url = stripCredentials(rawUrl);
    const remote = remotes.get(name) ?? { name, fetchUrl: url, pushUrl: '' };
    if (direction === 'fetch') remote.fetchUrl = url;
    else remote.pushUrl += remote.pushUrl ? `\n${url}` : url;
    remotes.set(name, remote);
  }
  return [...remotes.values()];
}

/** Fetches the upstream of the current branch, then integrates it in a separate step. */
export async function pull(repoPath: string, options: { mode: PullMode }): Promise<OpResult> {
  const { branch } = await readHead(repoPath);
  if (!branch) throw new GitOpError('no-upstream', 'Check out a branch before pulling.');
  const { upstream, upstreamRemote: remote } = (await readRef(repoPath, `refs/heads/${branch}`)) ?? {};
  if (!upstream || !remote) throw new GitOpError('no-upstream', `Branch "${branch}" has no upstream branch.`);
  await requireIdle(repoPath);

  // "." means that the upstream is a local branch.
  if (remote !== '.') {
    assertRemoteName(remote);
    await run('network', repoPath, ['fetch', remote]);
  }
  if ((await readHead(repoPath)).branch !== branch) {
    throw new GitOpError('changed', 'Another branch was checked out during the fetch. Nothing was merged.');
  }
  if (!(await readRef(repoPath, upstream))) {
    throw new GitOpError('no-upstream', `The upstream of "${branch}" no longer exists.`);
  }
  const target = await resolveTarget(repoPath, upstream);
  if (options.mode === 'rebase') return rebaseOnto(repoPath, target);
  return mergeTarget(repoPath, target, options.mode === 'merge' ? 'default' : 'ff-only');
}

export async function listStashes(repoPath: string): Promise<StashInfo[]> {
  const output = await run('read', repoPath, ['stash', 'list', '-z', '--format=%H%x1f%P%x1f%ct%x1f%gs']);
  return output
    .split('\0')
    .filter(Boolean)
    .map((entry, index) => {
      const [sha, parents, date, ...rest] = entry.split('\x1f');
      const subject = rest.join('\x1f');
      // "On main: message", or "WIP on main: 1a2b3c4 subject" for a stash without a message.
      const match = /^(WIP on|On) ([^:]+): ([\s\S]*)$/.exec(subject);
      return {
        sha,
        index,
        message: match?.[1] === 'On' ? match[3] : subject,
        baseSha: parents.split(' ')[0],
        date: Number(date),
        branch: match && match[2] !== '(no branch)' ? match[2] : null,
      };
    });
}

async function requireStash(repoPath: string, sha: string): Promise<string> {
  assertFullSha(sha);
  const stash = (await listStashes(repoPath)).find((entry) => entry.sha === sha.toLowerCase());
  if (!stash) throw new GitOpError('changed', 'This stash no longer exists. Refresh and try again.');
  return `stash@{${stash.index}}`;
}

/** Resolves with the SHA of the new stash. */
export async function stashPush(
  repoPath: string,
  options: { message?: string; includeUntracked?: boolean } = {},
): Promise<OpResult & { sha: string }> {
  await requireIdle(repoPath);
  const before = await verifyRev(repoPath, 'refs/stash');
  const args = ['stash', 'push'];
  if (options.includeUntracked) args.push('--include-untracked');
  if (options.message?.trim()) args.push('-m', options.message.trim());
  const output = await run('write', repoPath, args);
  const sha = await verifyRev(repoPath, 'refs/stash');
  // git reports success when there was nothing to save.
  if (!sha || sha === before) throw new GitOpError('empty', 'There are no changes to stash.');
  return { output, sha };
}

async function requireNoConflicts(repoPath: string): Promise<void> {
  const files = await listConflicts(repoPath);
  if (files.length > 0) throw new GitOpError('in-progress', 'Resolve the conflicted files first.', files);
}

export async function stashApply(repoPath: string, sha: string): Promise<OpResult> {
  await requireStash(repoPath, sha);
  await requireNoConflicts(repoPath);
  return integrate(repoPath, 'Stash', ['stash', 'apply', sha]);
}

export async function stashDrop(repoPath: string, sha: string): Promise<OpResult> {
  return { output: await run('write', repoPath, ['stash', 'drop', await requireStash(repoPath, sha)]) };
}

/** Applies and drops a stash. It is kept when applying it conflicts. */
export async function stashPop(repoPath: string, sha: string): Promise<OpResult> {
  // Applying by SHA and looking the position up again cannot hit another stash, unlike `stash pop`.
  const applied = await stashApply(repoPath, sha);
  try {
    await stashDrop(repoPath, sha);
    return applied;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...applied, warning: `The stash was applied but could not be removed: ${reason}` };
  }
}

/** Creates a branch where the stash was made, checks it out, and moves the stash there. */
export async function stashBranch(repoPath: string, name: string, sha: string): Promise<OpResult> {
  await requireNewBranch(repoPath, name);
  await requireIdle(repoPath);
  return integrate(repoPath, 'Stash', ['stash', 'branch', name, await requireStash(repoPath, sha)]);
}

function parseWorktrees(output: string, separator: '\0' | '\n'): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  for (const block of output.split(separator + separator)) {
    const lines = block.split(separator).filter(Boolean);
    if (!lines[0]?.startsWith('worktree ')) continue;
    const entry: WorktreeInfo = {
      path: lines[0].slice('worktree '.length),
      head: null,
      branch: null,
      isMain: worktrees.length === 0,
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
    };
    let known = true;
    for (const line of lines.slice(1)) {
      const space = line.indexOf(' ');
      const key = space === -1 ? line : line.slice(0, space);
      const value = space === -1 ? '' : line.slice(space + 1);
      if (key === 'HEAD') entry.head = /^0+$/.test(value) ? null : value;
      else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      else if (key === 'bare') entry.bare = true;
      else if (key === 'detached') entry.detached = true;
      else if (key === 'prunable') entry.prunable = true;
      else if (key === 'locked') {
        entry.locked = true;
        if (value) entry.lockReason = value;
      } else known = false;
    }
    // Without -z a line break in a path looks like an unknown attribute; the truncated path must not be used.
    if (known || separator === '\0') worktrees.push(entry);
  }
  return worktrees;
}

export async function listWorktrees(repoPath: string): Promise<WorktreeInfo[]> {
  try {
    return parseWorktrees(await run('read', repoPath, ['worktree', 'list', '--porcelain', '-z']), '\0');
  } catch (error) {
    // git before 2.36 does not know -z and answers with its usage text.
    if (!(error instanceof GitError) || error.exitCode !== 129) throw error;
    return parseWorktrees(await run('read', repoPath, ['worktree', 'list', '--porcelain']), '\n');
  }
}

/** Resolves symlinks in the part of the path that exists. */
function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(canonicalPath(parent), basename(path));
  }
}

const samePath = (a: string, b: string): boolean => {
  const [left, right] = [canonicalPath(resolve(a)), canonicalPath(resolve(b))];
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
};

function assertWorktreeTarget(path: string): void {
  if (!isAbsolute(path) || path.includes('\0')) throw new GitOpError('invalid', 'An absolute folder path is required.');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !(stat.isDirectory() && readdirSync(path).length === 0)) {
    throw new GitOpError('exists', 'The target folder already exists and is not empty.');
  }
  for (let dir = canonicalPath(resolve(path)); ; dir = dirname(dir)) {
    if (['HEAD', 'objects', 'refs'].every((name) => existsSync(join(dir, name)))) {
      throw new GitOpError('invalid', 'The target folder is inside a git directory.');
    }
    if (dirname(dir) === dir) return;
  }
}

/** Checks out a local branch, or creates `newBranch` at `ref`. Any other ref is checked out detached. */
export async function addWorktree(
  repoPath: string,
  options: { path: string; ref: string; newBranch?: string },
): Promise<OpResult> {
  const { path, ref, newBranch } = options;
  assertWorktreeTarget(path);
  const target = await resolveTarget(repoPath, ref);
  let args: string[];
  if (newBranch !== undefined) {
    await requireNewBranch(repoPath, newBranch);
    args = ['-b', newBranch, '--', path, target.rev];
  } else if (target.kind === 'branch') {
    const usedBy = (await readRef(repoPath, target.rev))?.worktreePath;
    if (usedBy) throw new GitOpError('checked-out', `Branch "${target.short}" is checked out in ${usedBy}.`);
    args = ['--', path, target.short];
  } else {
    args = ['--detach', '--', path, target.rev];
  }
  try {
    return { output: await run('write', repoPath, ['worktree', 'add', ...args]) };
  } catch (error) {
    // As with a checkout, a failing post-checkout hook does not undo the new worktree.
    if (!(error instanceof GitOpError)) throw error;
    if (!(await listWorktrees(repoPath)).some((entry) => !entry.prunable && samePath(entry.path, path))) throw error;
    return { output: error.stdout, warning: `The worktree was created, but a hook failed: ${error.message}` };
  }
}

/** `force` also discards uncommitted changes in the worktree. A locked worktree is never removed. */
export async function removeWorktree(
  repoPath: string,
  path: string,
  options: { force?: boolean } = {},
): Promise<OpResult> {
  const entry = (await listWorktrees(repoPath)).find((candidate) => samePath(candidate.path, path));
  if (!entry) throw new GitOpError('not-found', 'This worktree no longer exists.');
  if (entry.isMain) throw new GitOpError('invalid', 'The main worktree cannot be removed.');
  if (samePath(entry.path, repoPath)) throw new GitOpError('invalid', 'The open worktree cannot be removed.');
  if (entry.locked) {
    throw new GitOpError('locked', `This worktree is locked${entry.lockReason ? `: ${entry.lockReason}` : '.'}`);
  }
  const args = ['worktree', 'remove', ...(options.force ? ['--force'] : []), '--', entry.path];
  return { output: await run('write', repoPath, args) };
}

/** Moves the current branch back to where it was, refusing when that would lose uncommitted work or newer commits. */
export async function restoreHead(
  repoPath: string,
  target: { branch: string; sha: string; expectedHead: string; mode: 'soft' | 'mixed' | 'keep' },
): Promise<OpResult> {
  const commit = await resolveCommit(repoPath, target.sha);
  await requireIdle(repoPath);
  if ((await readHead(repoPath)).branch !== target.branch) {
    throw new GitOpError('changed', `"${target.branch}" is no longer checked out.`);
  }
  await requireHead(repoPath, target.expectedHead);
  try {
    return { output: await run('write', repoPath, ['reset', `--${target.mode}`, commit, '--']) };
  } catch (error) {
    if (!(error instanceof GitOpError) || error.kind !== 'dirty') throw error;
    const message = 'You have uncommitted edits in files this would change. Commit or stash them, then try again.';
    throw new GitOpError('dirty', message, [], error);
  }
}

/** Recreates a deleted tag from its object, so an annotated tag keeps its message and signature. */
export async function restoreTag(repoPath: string, name: string, objectSha: string): Promise<OpResult> {
  assertTagName(name);
  assertFullSha(objectSha);
  // The empty old value makes git refuse when the tag exists again.
  return { output: await run('write', repoPath, ['update-ref', `refs/tags/${name}`, objectSha, '']) };
}

export async function restoreStash(repoPath: string, sha: string, message: string): Promise<OpResult> {
  assertFullSha(sha);
  return { output: await run('write', repoPath, ['stash', 'store', '-m', message, sha]) };
}
