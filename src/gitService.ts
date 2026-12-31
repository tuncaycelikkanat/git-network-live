import { resolve as resolvePath } from 'path';
import { assertRev, assertSha } from './gitNames';
import { GitError, runGit, type GitRunOptions } from './gitRunner';
import type { FileChange, LineCounts } from './types';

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

const MAX_DIFF_BLOB_BYTES = 2 * 1024 * 1024;
const DIFF_SAFE_FLAGS = ['--no-ext-diff', '--no-textconv'];

function execGit(cwd: string, args: string[], options?: GitRunOptions): Promise<string> {
  return runGit('read', cwd, args, options);
}

/** Drop git's line ending only: directory names may themselves end in whitespace. */
function chomp(output: string): string {
  return output.replace(/\r?\n$/, '');
}

/** File contents and diffs may need objects that a partial clone has not downloaded yet. */
function execGitBlobs(cwd: string, args: string[]): Promise<string> {
  return runGit('read', cwd, args, { allowLazyFetch: true });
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

export async function getRefInfos(repoPath: string, options?: GitRunOptions): Promise<Map<string, RefInfo[]>> {
  const format = '%(refname)%09%(objectname)%09%(*objectname)%09%(symref)';
  const output = await execGit(
    repoPath,
    ['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes', 'refs/tags'],
    options,
  );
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

async function hasValidHead(repoPath: string, options?: GitRunOptions): Promise<boolean> {
  try {
    await execGit(repoPath, ['rev-parse', '--verify', 'HEAD'], options);
    return true;
  } catch {
    return false;
  }
}

// Use -z with NUL field separators so control bytes (\x1e/\x1f) in commit text can never break parsing.
const LOG_FORMAT = 'tformat:%H%x00%P%x00%aN%x00%aE%x00%at%x00%s%x00%ct%x00%T%x00%b';

/** Same fields for commits whose text is too big to print: name, email and subject cut short, no body. */
const CAPPED_LOG_FORMAT =
  'tformat:%H%x00%P%x00%<(120,trunc)%aN%x00%<(120,trunc)%aE%x00%at%x00%<(200,trunc)%s%x00%ct%x00%T%x00';
/** Total commit text read by the fallback. Re-encoding to UTF-8 can double it, which must stay below the output cap. */
const FALLBACK_TEXT_BYTES = 24 * 1024 * 1024;

/** Run `git log`. If commit messages exceed the output cap, reload the biggest ones without their body. */
async function logCommits(repoPath: string, args: string[], options: GitRunOptions = {}): Promise<RawCommit[]> {
  const log = (format: string, logArgs: string[], runOptions: GitRunOptions) =>
    execGit(repoPath, ['log', '-z', '--no-show-signature', `--format=${format}`, ...logArgs], runOptions);
  try {
    return parseGitLog(await log(LOG_FORMAT, args, options));
  } catch (error) {
    if (!(error instanceof GitError) || error.cause !== 'too_large') throw error;
  }

  const order = (await log('tformat:%H', args, options)).split('\0').filter(Boolean);
  const sizes = (
    await execGit(repoPath, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
      ...options,
      input: `${order.join('\n')}\n`,
    })
  )
    .trim()
    .split('\n')
    .map((line) => line.split(' '))
    .map(([sha, size]) => ({ sha, size: Number(size) }))
    .sort((a, b) => a.size - b.size);

  const whole: string[] = [];
  const capped = new Map<string, number>();
  let total = 0;
  for (const { sha, size } of sizes) {
    total += size;
    if (total <= FALLBACK_TEXT_BYTES) whole.push(sha);
    else capped.set(sha, size);
  }
  const load = async (format: string, shas: string[]) =>
    shas.length === 0
      ? []
      : parseGitLog(await log(format, ['--no-walk', '--stdin'], { ...options, input: `${shas.join('\n')}\n` }));

  const bySha = new Map((await load(LOG_FORMAT, whole)).map((commit) => [commit.sha, commit]));
  for (const commit of await load(CAPPED_LOG_FORMAT, [...capped.keys()])) {
    const subject = commit.subject.trimEnd();
    const sizeMb = ((capped.get(commit.sha) ?? 0) / (1024 * 1024)).toFixed(1);
    bySha.set(commit.sha, {
      ...commit,
      authorName: commit.authorName.trimEnd(),
      authorEmail: commit.authorEmail.trimEnd(),
      subject,
      message: `${subject}\n\n[Message not loaded: the commit is ${sizeMb} MB]`,
    });
  }
  return order.flatMap((sha) => bySha.get(sha) ?? []);
}

const ALL_REFS = ['--branches', '--tags', '--remotes'];

/** Revisions the graph shows. Excludes stash and notes commits, which `--all` would include. */
async function graphRevs(repoPath: string, options?: GitRunOptions): Promise<string[]> {
  return (await hasValidHead(repoPath, options)) ? [...ALL_REFS, 'HEAD'] : ALL_REFS;
}

export async function loadCommits(
  repoPath: string,
  limit: number,
  skip = 0,
  options?: GitRunOptions,
): Promise<RawCommit[]> {
  return logCommits(
    repoPath,
    [
      '--date-order',
      '--skip',
      String(Math.max(0, skip)),
      '-n',
      String(Math.max(1, limit)),
      ...(await graphRevs(repoPath, options)),
      '--',
    ],
    options,
  );
}

/**
 * `git log -i` only folds ASCII under LC_ALL=C, so spell out the common casings of
 * non-ASCII queries (including the Turkish dotted/dotless i) as alternative patterns.
 */
function caseVariants(query: string): string[] {
  let ascii = true;
  for (let i = 0; i < query.length; i += 1) if (query.charCodeAt(i) > 0x7f) ascii = false;
  if (ascii) return [query];
  const variants = new Set([query]);
  for (const locale of ['en', 'tr']) {
    const lower = query.toLocaleLowerCase(locale);
    variants.add(lower);
    variants.add(query.toLocaleUpperCase(locale));
    variants.add(lower.replace(/^./u, (ch) => ch.toLocaleUpperCase(locale)));
    variants.add(lower.replace(/(^|\s)(\S)/gu, (_, gap: string, ch: string) => gap + ch.toLocaleUpperCase(locale)));
  }
  return Array.from(variants);
}

/** Turn full or short ref names into full ones. Names that no longer exist are left out. */
async function resolveRefNames(repoPath: string, names: string[], signal?: AbortSignal): Promise<string[]> {
  for (const name of names) assertRev(name);
  const known = new Set(
    (
      await execGit(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'], {
        signal,
      })
    )
      .split('\n')
      .filter(Boolean),
  );
  if (await hasValidHead(repoPath, { signal })) known.add('HEAD');
  const resolved = names.flatMap(
    (name) =>
      [name, `refs/heads/${name}`, `refs/remotes/${name}`, `refs/tags/${name}`].find((full) => known.has(full)) ?? [],
  );
  return Array.from(new Set(resolved));
}

/**
 * Search message, author, ref name and SHA prefix across the whole history, newest first.
 * `refs` limits the search to history reachable from those refs; an empty list matches nothing.
 * Ref-name and SHA hits are always returned, so the result can be longer than `limit`.
 */
export async function searchCommits(
  repoPath: string,
  rawQuery: string,
  limit: number,
  signal?: AbortSignal,
  refs?: string[],
): Promise<{ commits: RawCommit[]; truncated: boolean }> {
  const query = rawQuery.replace(/\s+/g, ' ').trim();
  if (!query) return { commits: [], truncated: false };
  const scope = refs ? await resolveRefNames(repoPath, refs, signal) : null;
  if (scope?.length === 0) return { commits: [], truncated: false };
  // Ref lists go through stdin because Windows limits the length of a command line.
  const revArgs = scope ? ['--stdin'] : await graphRevs(repoPath, { signal });
  const input = scope ? `${scope.join('\n')}\n` : undefined;

  const matching = (flag: '--grep' | '--author') =>
    logCommits(
      repoPath,
      [
        '--date-order',
        '-i',
        '--fixed-strings',
        '-n',
        String(limit + 1),
        ...caseVariants(query).map((variant) => `${flag}=${variant}`),
        ...revArgs,
        ...(scope ? [] : ['--']),
      ],
      { signal, input },
    );

  /** Keep the commits that the searched refs can reach. */
  const reachable = async (shas: string[]): Promise<string[]> => {
    if (shas.length === 0) return [];
    const unreachable = await execGit(
      repoPath,
      scope ? ['rev-list', '--stdin'] : ['rev-list', '--stdin', '--not', ...revArgs],
      { signal, input: [...shas, ...(scope ?? []).map((ref) => `^${ref}`), ''].join('\n') },
    );
    const outside = new Set(unreachable.split('\n'));
    return shas.filter((sha) => !outside.has(sha));
  };

  const byRefOrSha = async (): Promise<RawCommit[]> => {
    const needle = query.toLowerCase();
    const named: string[] = [];
    for (const [sha, infos] of await getRefInfos(repoPath, { signal })) {
      if (infos.some((ref) => ref.name.toLowerCase().includes(needle))) named.push(sha);
    }
    const shas = new Set(scope ? await reachable(named) : named);
    if (/^[0-9a-f]{4,64}$/i.test(query)) {
      const sha = (
        await execGit(repoPath, ['rev-parse', '--verify', '--quiet', `${query}^{commit}`], { signal }).catch(() => '')
      ).trim();
      // Ignore dangling commits: the graph only shows history reachable from a ref or HEAD.
      if (sha) for (const hit of await reachable([sha])) shas.add(hit);
    }
    if (shas.size === 0) return [];
    return logCommits(repoPath, ['--no-walk', '--stdin'], { signal, input: `${Array.from(shas).join('\n')}\n` });
  };

  const [byMessage, byAuthor, direct] = await Promise.all([matching('--grep'), matching('--author'), byRefOrSha()]);
  const newestFirst = (a: RawCommit, b: RawCommit) => b.date - a.date;
  const bySha = new Map(direct.map((commit) => [commit.sha, commit]));
  const others = new Map(
    [...byMessage, ...byAuthor].filter((commit) => !bySha.has(commit.sha)).map((commit) => [commit.sha, commit]),
  );
  const room = Math.max(0, limit - bySha.size);
  const kept = Array.from(others.values()).sort(newestFirst).slice(0, room);
  return {
    commits: [...bySha.values(), ...kept].sort(newestFirst),
    truncated: others.size > room,
  };
}

/** Resolve the real git directories; in linked worktrees and submodules `.git` is a file, not a folder. */
export async function getGitDirs(repoPath: string): Promise<{ gitDir: string; commonDir: string }> {
  const gitDir = (await execGit(repoPath, ['rev-parse', '--absolute-git-dir'])).trim();
  const commonDir = (await execGit(repoPath, ['rev-parse', '--git-common-dir'])).trim();
  return { gitDir: resolvePath(gitDir), commonDir: resolvePath(repoPath, commonDir) };
}

export async function countCommits(repoPath: string, options?: GitRunOptions): Promise<number> {
  const output = await execGit(
    repoPath,
    ['rev-list', '--count', ...(await graphRevs(repoPath, options)), '--'],
    options,
  );
  return Number(output.trim()) || 0;
}

export async function getRepoInfo(cwd: string, options?: GitRunOptions): Promise<RepoInfo> {
  const run = (dir: string, ...args: string[]) => execGit(dir, args, options);
  try {
    let repoRoot = chomp(await run(cwd, 'rev-parse', '--show-toplevel').catch(() => ''));
    if (!repoRoot) {
      const isBare = (await run(cwd, 'rev-parse', '--is-bare-repository')).trim() === 'true';
      if (!isBare) {
        return { repoRoot: cwd, headSha: null, branch: null, isRepo: false };
      }
      repoRoot = chomp(await run(cwd, 'rev-parse', '--absolute-git-dir'));
    }
    const head = await run(repoRoot, 'rev-parse', '--verify', 'HEAD').catch(() => null);
    const branch = await run(repoRoot, 'symbolic-ref', 'HEAD').catch(() => null);
    return {
      repoRoot,
      headSha: head?.trim() || null,
      // Not --short: it returns `heads/main` when a tag is called `main` too.
      branch: branch?.trim().replace(/^refs\/heads\//, '') || null,
      isRepo: true,
    };
  } catch {
    return { repoRoot: cwd, headSha: null, branch: null, isRepo: false };
  }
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
  const parentLine = (await execGitBlobs(repoPath, ['rev-list', '--parents', '-n', '1', sha])).trim();
  const isRoot = parentLine.split(/\s+/).filter(Boolean).length <= 1;
  const baseArgs = isRoot ? ['--root'] : [`${sha}^1`];
  const [statusOutput, numstatOutput] = await Promise.all([
    execGitBlobs(repoPath, [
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
    execGitBlobs(repoPath, [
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

/** Added and deleted lines per commit, against its first parent. */
export async function getCommitSizes(
  repoPath: string,
  shas: string[],
  signal?: AbortSignal,
): Promise<Record<string, LineCounts>> {
  shas.forEach(assertSha);
  if (shas.length === 0) return {};
  // Not worth a download: in a partial clone this fails and the graph draws every commit alike.
  const output = await execGit(
    repoPath,
    [
      'log',
      '--no-walk=unsorted',
      '-m',
      '--first-parent',
      '--root',
      '--shortstat',
      ...DIFF_SAFE_FLAGS,
      '--format=%x00%H',
      ...shas,
      '--',
    ],
    { signal, timeout: 60_000 },
  );
  const sizes: Record<string, LineCounts> = {};
  for (const block of output.split('\0')) {
    const sha = block.slice(0, block.search(/\s|$/));
    if (!SHA_RE.test(sha)) continue;
    const count = (pattern: RegExp) => Number(pattern.exec(block)?.[1] ?? 0);
    sizes[sha] = [count(/(\d+) insertions?\(\+\)/), count(/(\d+) deletions?\(-\)/)];
  }
  return sizes;
}

export async function getCompareFiles(repoPath: string, a: string, b: string): Promise<FileChange[]> {
  assertSha(a);
  assertSha(b);
  const [statusOutput, numstatOutput] = await Promise.all([
    execGitBlobs(repoPath, [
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
    execGitBlobs(repoPath, [
      '-c',
      'core.quotepath=false',
      'diff',
      ...DIFF_SAFE_FLAGS,
      '--numstat',
      '-z',
      '-M',
      a,
      b,
      '--',
    ]),
  ]);
  return mergeChanges(parseNameStatusZ(statusOutput), parseNumstatZ(numstatOutput));
}

/** All file names of a revision. */
export async function listFiles(repoPath: string, revision: string): Promise<string[]> {
  if (!SHA_RE.test(revision)) return [];
  const args = ['ls-tree', '-r', '-z', '--name-only', '--full-tree', '--end-of-options', revision];
  return (await execGit(repoPath, args)).split('\0').filter(Boolean);
}

export async function showFileContent(repoPath: string, revision: string, path: string): Promise<string> {
  if (!revision) return '';
  if (!SHA_RE.test(revision)) return '';
  if (!path || path.includes('\0')) return '';
  const cleanPath = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanPath) return '';
  const spec = `${revision}:${cleanPath}`;
  try {
    const objType = (await execGitBlobs(repoPath, ['cat-file', '-t', '--end-of-options', spec])).trim();
    if (objType !== 'blob') return '';
    const sizeRaw = await execGitBlobs(repoPath, ['cat-file', '-s', '--end-of-options', spec]);
    const size = Number(sizeRaw.trim());
    if (Number.isFinite(size) && size > MAX_DIFF_BLOB_BYTES) {
      return `File too large to preview in diff (${Math.round(size / 1024)} KB, limit ${Math.round(MAX_DIFF_BLOB_BYTES / 1024)} KB).`;
    }
    const content = await execGitBlobs(repoPath, ['cat-file', 'blob', '--end-of-options', spec]);
    if (content.includes('\0')) {
      return 'Binary file preview is not supported in text diff.';
    }
    return content;
  } catch {
    return '';
  }
}

/** Local branches, most recently updated first. */
export async function readLocalBranches(repoPath: string): Promise<Array<{ name: string; sha: string }>> {
  const output = await execGit(repoPath, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(objectname) %(refname)',
    'refs/heads',
  ]);
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ sha: line.slice(0, line.indexOf(' ')), name: line.slice(line.indexOf(' refs/heads/') + 12) }));
}
