import { execFile } from 'child_process';
import type { FileChange } from './types';

export interface RawCommit {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Unix timestamp in milliseconds. */
  date: number;
  subject: string;
  message: string;
  refs: string[];
}

export interface RefInfo {
  name: string;
  kind: 'local' | 'remote' | 'tag';
}

export interface RepoInfo {
  repoRoot: string;
  headSha: string | null;
  branch: string | null;
  isRepo: boolean;
}

const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_DIFF_BLOB_BYTES = 2 * 1024 * 1024;
const SAFE_GIT_CONFIG = [
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'diff.external=',
  '-c',
  'protocol.ext.allow=never',
];

function execGit(cwd: string, args: string[], timeout = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...SAFE_GIT_CONFIG, ...args],
      {
        cwd,
        maxBuffer: MAX_BUFFER,
        timeout,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_PAGER: 'cat',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || error.message || 'git command failed').trim();
          reject(new Error(detail.length > 400 ? `${detail.slice(0, 400)}…` : detail));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export function parseGitLog(output: string): RawCommit[] {
  const commits: RawCommit[] = [];
  for (const rawRecord of output.split('\x1e')) {
    const record = rawRecord.replace(/^\n/, '').replace(/\n$/, '');
    if (!record.trim()) continue;
    const parts = record.split('\x1f');
    if (parts.length < 6) continue;
    const [sha, parents, authorName, authorEmail, dateRaw, subject, ...bodyParts] = parts;
    if (!SHA_RE.test(sha)) continue;
    const timestamp = Number(dateRaw);
    if (!Number.isFinite(timestamp)) continue;
    const body = bodyParts.join('\x1f').trim();
    commits.push({
      sha,
      parents: parents.split(' ').filter(Boolean),
      authorName: authorName ?? '',
      authorEmail: authorEmail ?? '',
      date: timestamp * 1000,
      subject: subject ?? '',
      message: body ? `${subject ?? ''}\n\n${body}` : (subject ?? ''),
      refs: [],
    });
  }
  return commits;
}

export function shortRef(refname: string): string | null {
  if (refname.startsWith('refs/heads/')) return refname.slice('refs/heads/'.length);
  if (refname.startsWith('refs/remotes/')) {
    const name = refname.slice('refs/remotes/'.length);
    if (/^[^/]+\/HEAD$/.test(name)) return null;
    return name;
  }
  if (refname.startsWith('refs/tags/')) return refname.slice('refs/tags/'.length);
  return null;
}

export async function getRefInfos(repoPath: string): Promise<Map<string, RefInfo[]>> {
  const format = '%(refname)%09%(objectname)%09%(*objectname)';
  const output = await execGit(repoPath, ['for-each-ref', `--format=${format}`]);
  const bySha = new Map<string, RefInfo[]>();

  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const [refname, object, peeled] = line.split('\t');
    const sha = (peeled || object || '').trim();
    const name = refname ? shortRef(refname) : null;
    if (!name || !SHA_RE.test(sha)) continue;
    const kind: RefInfo['kind'] = refname.startsWith('refs/remotes/')
      ? 'remote'
      : refname.startsWith('refs/tags/')
        ? 'tag'
        : 'local';
    const list = bySha.get(sha) ?? [];
    list.push({ name, kind });
    bySha.set(sha, list);
  }
  return bySha;
}

export function selectRefs(
  refs: RefInfo[],
  options: { showRemoteRefs: boolean; dedupeTrackingRefs: boolean },
): string[] {
  const locals = refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name);
  const localSet = new Set(locals);
  const remotes = refs.filter((ref) => ref.kind === 'remote').map((ref) => ref.name);
  const tags = refs.filter((ref) => ref.kind === 'tag').map((ref) => ref.name);
  if (!options.showRemoteRefs) return Array.from(new Set([...locals, ...tags]));
  if (options.dedupeTrackingRefs && localSet.size > 0) {
    // Only hide remote-tracking refs whose branch name matches a local ref on this commit
    // (e.g. hide `origin/main` when `main` is here, but keep unrelated `origin/release`).
    const visibleRemotes = remotes.filter((remote) => {
      const slash = remote.indexOf('/');
      const shortName = slash === -1 ? remote : remote.slice(slash + 1);
      return !localSet.has(shortName);
    });
    return Array.from(new Set([...locals, ...visibleRemotes, ...tags]));
  }
  return Array.from(new Set([...locals, ...remotes, ...tags]));
}

export async function getRefMap(
  repoPath: string,
  options: { showRemoteRefs: boolean; dedupeTrackingRefs: boolean },
): Promise<Map<string, string[]>> {
  const infos = await getRefInfos(repoPath);
  const result = new Map<string, string[]>();
  for (const [sha, refs] of infos) result.set(sha, selectRefs(refs, options));
  return result;
}

async function hasValidHead(repoPath: string): Promise<boolean> {
  try {
    await execGit(repoPath, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

export async function loadCommits(repoPath: string, limit: number, skip = 0): Promise<RawCommit[]> {
  const format = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e';
  // Exclude stash and notes commits (which `--all` erroneously includes).
  const includeHead = await hasValidHead(repoPath);
  const refArgs = includeHead ? ['--branches', '--tags', '--remotes', 'HEAD'] : ['--branches', '--tags', '--remotes'];
  const output = await execGit(repoPath, [
    'log',
    ...refArgs,
    '--date-order',
    `--format=${format}`,
    '--skip',
    String(Math.max(0, skip)),
    '-n',
    String(Math.max(1, limit)),
  ]);
  return parseGitLog(output);
}

export async function countCommits(repoPath: string): Promise<number> {
  const includeHead = await hasValidHead(repoPath);
  const refArgs = includeHead ? ['--branches', '--tags', '--remotes', 'HEAD'] : ['--branches', '--tags', '--remotes'];
  const output = await execGit(repoPath, ['rev-list', ...refArgs, '--count']);
  return Number(output.trim()) || 0;
}

export async function getRepoInfo(cwd: string): Promise<RepoInfo> {
  try {
    const repoRoot = (await execGit(cwd, ['rev-parse', '--show-toplevel'])).trim();
    const head = await execGit(cwd, ['rev-parse', 'HEAD']).catch(() => null);
    const branch = await execGit(cwd, ['symbolic-ref', '--short', 'HEAD']).catch(() => null);
    return {
      repoRoot,
      headSha: head?.trim() || null,
      branch: branch?.trim() || null,
      isRepo: true,
    };
  } catch {
    return { repoRoot: cwd, headSha: null, branch: null, isRepo: false };
  }
}

export async function fetchAll(repoPath: string): Promise<string> {
  return execGit(repoPath, ['fetch', '--all', '--prune', '--tags'], 180_000);
}

export class LRUCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly capacity: number) {}

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

function assertSha(value: string): void {
  if (!SHA_RE.test(value)) throw new Error('Invalid commit identifier.');
}

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertRev(value: string): void {
  if (!value || value.startsWith('-')) throw new Error('Invalid revision.');
  if (value.includes('..') || value.includes('@{') || value.includes('\\')) {
    throw new Error('Invalid revision.');
  }
  // Allow Unicode letters (e.g. Turkish branch names like `özellik/giriş`) while
  // rejecting whitespace, control chars and git rev-syntax metacharacters (incl. `^`).
  if (hasControlOrSpace(value) || /[~^:?*[]/.test(value)) throw new Error('Invalid revision.');
}

function assertBranchName(value: string): void {
  if (!value || value.startsWith('-')) throw new Error('Invalid branch name.');
  if (value.includes('..') || value.includes('@{') || value.includes('\\') || value.includes(' ')) {
    throw new Error('Invalid branch name.');
  }
  if (hasControlOrSpace(value) || /[~^:?*[]/.test(value)) throw new Error('Invalid branch name.');
  if (value.startsWith('.') || value.endsWith('.') || value.endsWith('.lock') || value.endsWith('/')) {
    throw new Error('Invalid branch name.');
  }
}

interface NumstatEntry {
  additions: number;
  deletions: number;
  binary: boolean;
}

function parseNameStatus(output: string): Array<{ status: FileChange['status']; path: string; oldPath?: string }> {
  const entries: Array<{ status: FileChange['status']; path: string; oldPath?: string }> = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const code = parts[0];
    const status = (code[0] ?? 'M') as FileChange['status'];
    if ((status === 'R' || status === 'C') && parts.length >= 3) {
      entries.push({ status, path: parts[2], oldPath: parts[1] });
    } else {
      entries.push({ status, path: parts[1] });
    }
  }
  return entries;
}

function parseNumstat(output: string): Map<string, NumstatEntry> {
  const result = new Map<string, NumstatEntry>();
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [add, del, rawPath] = parts;
    const binary = add === '-' || del === '-';
    const entry: NumstatEntry = {
      additions: binary ? 0 : Number(add) || 0,
      deletions: binary ? 0 : Number(del) || 0,
      binary,
    };
    const rename = splitRenamePath(rawPath);
    if (rename) {
      result.set(rename.newPath, entry);
      result.set(rename.oldPath, entry);
    } else {
      result.set(rawPath, entry);
    }
  }
  return result;
}

function splitRenamePath(path: string): { oldPath: string; newPath: string } | null {
  const arrow = path.indexOf(' => ');
  if (arrow === -1) return null;
  const left = path.slice(0, arrow);
  const right = path.slice(arrow + 4);
  const brace = left.lastIndexOf('{');
  if (brace !== -1 && right.includes('}')) {
    const close = right.indexOf('}');
    const prefix = left.slice(0, brace);
    const suffix = right.slice(close + 1);
    const oldName = left.slice(brace + 1);
    const newName = right.slice(0, close);
    return { oldPath: `${prefix}${oldName}${suffix}`, newPath: `${prefix}${newName}${suffix}` };
  }
  return { oldPath: left, newPath: right };
}

function mergeChanges(
  statuses: Array<{ status: FileChange['status']; path: string; oldPath?: string }>,
  numstat: Map<string, NumstatEntry>,
): FileChange[] {
  return statuses.map((entry) => {
    const stat = numstat.get(entry.path) ??
      numstat.get(entry.oldPath ?? '') ?? {
        additions: 0,
        deletions: 0,
        binary: false,
      };
    return {
      path: entry.path,
      oldPath: entry.oldPath,
      status: entry.status,
      additions: stat.additions,
      deletions: stat.deletions,
      binary: stat.binary,
    };
  });
}

export async function getCommitFiles(repoPath: string, sha: string): Promise<FileChange[]> {
  assertSha(sha);
  const isRoot = (await execGit(repoPath, ['rev-list', '--max-parents=0', sha])).trim() === sha;
  const baseArgs = isRoot ? ['--root'] : [`${sha}^1`];
  const [statusOutput, numstatOutput] = await Promise.all([
    execGit(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      '--no-commit-id',
      '--name-status',
      '-r',
      '-M',
      ...baseArgs,
      sha,
    ]),
    execGit(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      '--no-commit-id',
      '--numstat',
      '-r',
      '-M',
      ...baseArgs,
      sha,
    ]),
  ]);
  return mergeChanges(parseNameStatus(statusOutput), parseNumstat(numstatOutput));
}

export async function getCompareFiles(repoPath: string, a: string, b: string): Promise<FileChange[]> {
  assertSha(a);
  assertSha(b);
  const [statusOutput, numstatOutput] = await Promise.all([
    execGit(repoPath, ['-c', 'core.quotepath=false', 'diff', '--name-status', '-M', a, b]),
    execGit(repoPath, ['-c', 'core.quotepath=false', 'diff', '--numstat', '-M', a, b]),
  ]);
  return mergeChanges(parseNameStatus(statusOutput), parseNumstat(numstatOutput));
}

export async function checkout(repoPath: string, ref: string): Promise<string> {
  assertRev(ref);
  return execGit(repoPath, ['checkout', '--end-of-options', ref], 180_000);
}

export async function createBranch(repoPath: string, name: string, startSha: string): Promise<string> {
  assertBranchName(name);
  assertSha(startSha);
  await execGit(repoPath, ['check-ref-format', '--branch', name]);
  return execGit(repoPath, ['branch', name, startSha], 180_000);
}

export async function merge(repoPath: string, branch: string): Promise<string> {
  assertRev(branch);
  return execGit(repoPath, ['merge', '--no-edit', '--end-of-options', branch], 180_000);
}

export async function cherryPick(repoPath: string, sha: string): Promise<string> {
  assertSha(sha);
  return execGit(repoPath, ['cherry-pick', sha], 180_000);
}

export async function showFileContent(repoPath: string, revision: string, path: string): Promise<string> {
  if (!revision) return '';
  if (!SHA_RE.test(revision)) return '';
  if (!path || path.startsWith('\0') || path.includes('\0')) return '';
  try {
    const sizeRaw = await execGit(repoPath, ['cat-file', '-s', '--end-of-options', `${revision}:${path}`]);
    const size = Number(sizeRaw.trim());
    if (Number.isFinite(size) && size > MAX_DIFF_BLOB_BYTES) {
      return `File too large to preview in diff (${Math.round(size / 1024)} KB, limit ${Math.round(MAX_DIFF_BLOB_BYTES / 1024)} KB).`;
    }
    return await execGit(repoPath, [
      'show',
      '--no-textconv',
      '--no-ext-diff',
      '--end-of-options',
      `${revision}:${path}`,
    ]);
  } catch {
    return '';
  }
}
