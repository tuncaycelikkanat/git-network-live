import { execFile } from 'child_process';
import type { FileChange } from './types';

export interface RawCommit {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Unix timestamp in milliseconds (author date). */
  date: number;
  /** Unix timestamp in milliseconds (committer date, optional for legacy fixtures). */
  committerDate?: number;
  /** Tree object hash (optional for legacy fixtures). */
  tree?: string;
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
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'diff.external=',
  '-c',
  'diff.relative=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'gpg.program=false',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'merge.verifySignatures=false',
  '-c',
  'i18n.logOutputEncoding=UTF-8',
  '-c',
  'protocol.ext.allow=never',
];

const DIFF_SAFE_FLAGS = ['--no-ext-diff', '--no-textconv'];

function buildSafeGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('GIT_') || upper === 'SSH_ASKPASS') continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_NO_LAZY_FETCH = '1';
  env.LC_ALL = 'C';
  env.LC_MESSAGES = 'C';
  return env;
}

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
        env: buildSafeGitEnv(),
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr.trim() || stdout.trim() || error.message || 'git command failed').trim();
          reject(new Error(detail.length > 400 ? `${detail.slice(0, 400)}…` : detail));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

const SHA_RE = /^[0-9a-f]{7,64}$/i;

function parseGitLogNul(output: string): RawCommit[] {
  const commits: RawCommit[] = [];
  const fields = output.split('\0');
  const stride = 9;
  for (let i = 0; i + stride - 1 < fields.length; i += stride) {
    const sha = fields[i]?.trim() ?? '';
    if (!SHA_RE.test(sha)) continue;
    const parentsRaw = fields[i + 1] ?? '';
    const authorName = fields[i + 2] ?? '';
    const authorEmail = fields[i + 3] ?? '';
    const timestamp = Number(fields[i + 4]);
    if (!Number.isFinite(timestamp)) continue;
    const subject = fields[i + 5] ?? '';
    const ctRaw = fields[i + 6] ?? '';
    const treeRaw = fields[i + 7] ?? '';
    const body = (fields[i + 8] ?? '').trim();

    const committerTs = /^\d+$/.test(ctRaw) ? Number(ctRaw) : NaN;
    const committerDate = Number.isFinite(committerTs) ? committerTs * 1000 : undefined;
    const tree = SHA_RE.test(treeRaw) ? treeRaw : undefined;

    commits.push({
      sha,
      parents: parentsRaw.split(' ').filter(Boolean),
      authorName,
      authorEmail,
      date: timestamp * 1000,
      ...(committerDate !== undefined ? { committerDate } : {}),
      ...(tree !== undefined ? { tree } : {}),
      subject,
      message: body ? `${subject}\n\n${body}` : subject,
      refs: [],
    });
  }
  return commits;
}

export function parseGitLog(output: string): RawCommit[] {
  if (output.includes('\0')) {
    return parseGitLogNul(output);
  }
  const commits: RawCommit[] = [];
  for (const rawRecord of output.split('\x1e')) {
    const record = rawRecord.replace(/^\n/, '').replace(/\n$/, '');
    if (!record.trim()) continue;
    const parts = record.split('\x1f');
    if (parts.length < 6) continue;
    const [sha, parents, authorName, authorEmail, dateRaw, subject, ...rest] = parts;
    if (!SHA_RE.test(sha)) continue;
    const timestamp = Number(dateRaw);
    if (!Number.isFinite(timestamp)) continue;

    // Support both legacy 7-field format (%H,%P,%an,%ae,%at,%s,%b)
    // and extended 9-field format (%H,%P,%aN,%aE,%at,%s,%ct,%T,%b).
    let committerDate: number | undefined;
    let tree: string | undefined;
    let bodyParts = rest;
    if (rest.length >= 2 && /^\d+$/.test(rest[0] ?? '') && SHA_RE.test(rest[1] ?? '')) {
      const ct = Number(rest[0]);
      if (Number.isFinite(ct)) committerDate = ct * 1000;
      tree = rest[1];
      bodyParts = rest.slice(2);
    }

    const body = bodyParts.join('\x1f').trim();
    commits.push({
      sha,
      parents: parents.split(' ').filter(Boolean),
      authorName: authorName ?? '',
      authorEmail: authorEmail ?? '',
      date: timestamp * 1000,
      ...(committerDate !== undefined ? { committerDate } : {}),
      ...(tree !== undefined ? { tree } : {}),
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
  const format = '%(refname)%09%(objectname)%09%(*objectname)%09%(symref)';
  const output = await execGit(repoPath, [
    'for-each-ref',
    `--format=${format}`,
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ]);
  const bySha = new Map<string, RefInfo[]>();

  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const [refname, object, peeled, symref] = line.split('\t');
    if (symref && symref.trim()) continue;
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
  // Use -z with NUL field separators so control bytes (\x1e/\x1f) in commit text can never break parsing.
  const format = 'tformat:%H%x00%P%x00%aN%x00%aE%x00%at%x00%s%x00%ct%x00%T%x00%b';
  // Exclude stash and notes commits (which `--all` erroneously includes).
  const includeHead = await hasValidHead(repoPath);
  const refArgs = includeHead ? ['--branches', '--tags', '--remotes', 'HEAD'] : ['--branches', '--tags', '--remotes'];
  const output = await execGit(repoPath, [
    'log',
    '-z',
    '--no-show-signature',
    '--date-order',
    `--format=${format}`,
    '--skip',
    String(Math.max(0, skip)),
    '-n',
    String(Math.max(1, limit)),
    ...refArgs,
    '--',
  ]);
  return parseGitLog(output);
}

export async function countCommits(repoPath: string): Promise<number> {
  const includeHead = await hasValidHead(repoPath);
  const refArgs = includeHead ? ['--branches', '--tags', '--remotes', 'HEAD'] : ['--branches', '--tags', '--remotes'];
  const output = await execGit(repoPath, ['rev-list', '--count', ...refArgs, '--']);
  return Number(output.trim()) || 0;
}

export async function getRepoInfo(cwd: string): Promise<RepoInfo> {
  try {
    let repoRoot = (await execGit(cwd, ['rev-parse', '--show-toplevel']).catch(() => '')).trim();
    if (!repoRoot) {
      const isBare = (await execGit(cwd, ['rev-parse', '--is-bare-repository'])).trim() === 'true';
      if (!isBare) {
        return { repoRoot: cwd, headSha: null, branch: null, isRepo: false };
      }
      repoRoot = (await execGit(cwd, ['rev-parse', '--absolute-git-dir'])).trim();
    }
    const head = await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD']).catch(() => null);
    const branch = await execGit(repoRoot, ['symbolic-ref', '--short', 'HEAD']).catch(() => null);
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

const VALID_FILE_STATUSES = new Set<FileChange['status']>(['A', 'M', 'D', 'R', 'C']);

function normalizeFileStatus(raw: string): FileChange['status'] {
  const letter = (raw[0] ?? 'M') as FileChange['status'];
  return VALID_FILE_STATUSES.has(letter) ? letter : 'M';
}

function parseNameStatusZ(output: string): Array<{ status: FileChange['status']; path: string; oldPath?: string }> {
  const entries: Array<{ status: FileChange['status']; path: string; oldPath?: string }> = [];
  const tokens = output.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) continue;
    const status = normalizeFileStatus(code);
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (oldPath !== undefined && newPath !== undefined) {
        entries.push({ status, path: newPath, oldPath });
      }
    } else {
      const filePath = tokens[i++];
      if (filePath !== undefined) {
        entries.push({ status, path: filePath });
      }
    }
  }
  return entries;
}

function parseNumstatZ(output: string): Map<string, NumstatEntry> {
  const result = new Map<string, NumstatEntry>();
  const tokens = output.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const record = tokens[i++];
    if (!record) continue;
    const firstTab = record.indexOf('\t');
    if (firstTab === -1) continue;
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (secondTab === -1) continue;
    const add = record.slice(0, firstTab);
    const del = record.slice(firstTab + 1, secondTab);
    const inlinePath = record.slice(secondTab + 1);
    const binary = add === '-' || del === '-';
    const entry: NumstatEntry = {
      additions: binary ? 0 : Number(add) || 0,
      deletions: binary ? 0 : Number(del) || 0,
      binary,
    };
    if (inlinePath === '') {
      // Rename/copy under -z emits: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (oldPath !== undefined && newPath !== undefined) {
        result.set(`${oldPath}\0${newPath}`, entry);
      }
      if (newPath !== undefined && !result.has(newPath)) {
        result.set(newPath, entry);
      }
    } else {
      result.set(inlinePath, entry);
    }
  }
  return result;
}

function mergeChanges(
  statuses: Array<{ status: FileChange['status']; path: string; oldPath?: string }>,
  numstat: Map<string, NumstatEntry>,
): FileChange[] {
  return statuses.map((entry) => {
    const renameKey = entry.oldPath !== undefined ? `${entry.oldPath}\0${entry.path}` : '';
    const stat = (renameKey ? numstat.get(renameKey) : undefined) ??
      numstat.get(entry.path) ?? {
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
  const parentLine = (await execGit(repoPath, ['rev-list', '--parents', '-n', '1', sha])).trim();
  const isRoot = parentLine.split(/\s+/).filter(Boolean).length <= 1;
  const baseArgs = isRoot ? ['--root'] : [`${sha}^1`];
  const [statusOutput, numstatOutput] = await Promise.all([
    execGit(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      ...DIFF_SAFE_FLAGS,
      '--no-commit-id',
      '--name-status',
      '-z',
      '-r',
      '-M',
      ...baseArgs,
      sha,
    ]),
    execGit(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      ...DIFF_SAFE_FLAGS,
      '--no-commit-id',
      '--numstat',
      '-z',
      '-r',
      '-M',
      ...baseArgs,
      sha,
    ]),
  ]);
  return mergeChanges(parseNameStatusZ(statusOutput), parseNumstatZ(numstatOutput));
}

export async function getCompareFiles(repoPath: string, a: string, b: string): Promise<FileChange[]> {
  assertSha(a);
  assertSha(b);
  const [statusOutput, numstatOutput] = await Promise.all([
    execGit(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff',
      ...DIFF_SAFE_FLAGS,
      '--name-status',
      '-z',
      '-M',
      a,
      b,
      '--',
    ]),
    execGit(repoPath, ['-c', 'core.quotepath=false', 'diff', ...DIFF_SAFE_FLAGS, '--numstat', '-z', '-M', a, b, '--']),
  ]);
  return mergeChanges(parseNameStatusZ(statusOutput), parseNumstatZ(numstatOutput));
}

async function refExists(repoPath: string, fullRef: string): Promise<boolean> {
  try {
    await execGit(repoPath, ['show-ref', '--verify', '--quiet', fullRef]);
    return true;
  } catch {
    return false;
  }
}

export async function checkout(repoPath: string, ref: string): Promise<string> {
  assertRev(ref);
  if (await refExists(repoPath, `refs/heads/${ref}`)) {
    return execGit(repoPath, ['switch', ref], 180_000);
  }
  if (await refExists(repoPath, `refs/remotes/${ref}`)) {
    const slash = ref.indexOf('/');
    const localName = slash !== -1 ? ref.slice(slash + 1) : '';
    if (localName && (await refExists(repoPath, `refs/heads/${localName}`))) {
      return execGit(repoPath, ['switch', '--detach', ref], 180_000);
    }
    return execGit(repoPath, ['switch', '--track', ref], 180_000);
  }
  return execGit(repoPath, ['switch', '--detach', ref], 180_000);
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
  if (!path || path.includes('\0')) return '';
  const cleanPath = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanPath) return '';
  const spec = `${revision}:${cleanPath}`;
  try {
    const objType = (await execGit(repoPath, ['cat-file', '-t', '--end-of-options', spec])).trim();
    if (objType !== 'blob') return '';
    const sizeRaw = await execGit(repoPath, ['cat-file', '-s', '--end-of-options', spec]);
    const size = Number(sizeRaw.trim());
    if (Number.isFinite(size) && size > MAX_DIFF_BLOB_BYTES) {
      return `File too large to preview in diff (${Math.round(size / 1024)} KB, limit ${Math.round(MAX_DIFF_BLOB_BYTES / 1024)} KB).`;
    }
    const content = await execGit(repoPath, ['cat-file', 'blob', '--end-of-options', spec]);
    if (content.includes('\0')) {
      return 'Binary file preview is not supported in text diff.';
    }
    return content;
  } catch {
    return '';
  }
}
