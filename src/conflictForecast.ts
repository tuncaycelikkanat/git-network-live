import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join, resolve } from 'path';
import { GitError, runGit, type GitRunOptions } from './gitRunner';

export interface MergeForecast {
  status: 'clean' | 'conflict' | 'unknown';
  files: string[];
  /** Set when the status is unknown, for example `git_version_lt_2_38` or `unrelated_histories`. */
  reason?: string;
}

const ALLOWLIST = new Set([
  'init',
  'merge-base',
  'merge-tree',
  'rev-parse',
  'diff-tree',
  'cat-file',
  'ls-tree',
  'grep',
  'log',
]);
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const MAX_CONCURRENT_MERGES = 4;
const TIMEOUT_MS = 30_000;

export function execForecastGit(cwd: string, args: string[], options: GitRunOptions): Promise<string> {
  if (!ALLOWLIST.has(args.find((arg) => !arg.startsWith('-')) ?? '')) {
    return Promise.reject(new Error(`Disallowed conflict-forecast git subcommand: ${String(args[0])}`));
  }
  return runGit('read', cwd, args, { timeout: TIMEOUT_MS, ...options });
}

function unknown(reason: string): MergeForecast {
  return { status: 'unknown', files: [], reason };
}

/** The variable holds a delimiter-separated list, in which a double-quoted entry may contain the delimiter. */
function alternatesEnv(objectsDir: string): string {
  const path = process.platform === 'win32' ? objectsDir.replace(/\\/g, '/') : objectsDir;
  if (!path.includes(delimiter) && !path.startsWith('"')) return path;
  return `"${path.replace(/["\\]/g, '\\$&')}"`;
}

/**
 * Merge drivers and filters are commands taken from the repository's config, so merges run in an empty
 * temporary repository that only borrows the objects. It also keeps the merge results out of the real one.
 */
export async function withIsolatedRepo<T>(
  repoRoot: string,
  sha256: boolean,
  git: GitRunOptions,
  run: (dir: string, options: GitRunOptions) => Promise<T>,
): Promise<T> {
  const gitPath = async (name: string) =>
    resolve(repoRoot, (await execForecastGit(repoRoot, ['rev-parse', '--git-path', name], git)).replace(/\r?\n$/, ''));
  const objectsDir = await realpath(await gitPath('objects'));
  const shallowFile = await gitPath('shallow');
  const isShallow = await lstat(shallowFile).then(
    (info) => info.isFile(),
    () => false,
  );

  const dir = await mkdtemp(join(tmpdir(), 'gnl-merge-'));
  try {
    const env = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(dir, 'no-global-config'),
    };
    const init = ['init', '--quiet', '--bare', '--template=', ...(sha256 ? ['--object-format=sha256'] : []), dir];
    await execForecastGit(dir, init, { signal: git.signal, env });
    if (isShallow) await writeFile(join(dir, 'shallow'), await readFile(shallowFile));
    return await run(dir, {
      signal: git.signal,
      maxBuffer: git.maxBuffer,
      config: ['core.attributesFile=/dev/null'],
      env: { ...env, GIT_DIR: dir, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternatesEnv(objectsDir) },
    });
  } finally {
    // Windows can hold a lock on the files for a moment; a leftover temp folder must not fail the forecast.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}

function describeFailure(error: unknown): string {
  if (!(error instanceof GitError)) return 'merge_tree_failed';
  if (error.cause) return error.cause;
  const text = error.stderr.toLowerCase();
  if (text.includes('unrelated histories')) return 'unrelated_histories';
  if (text.includes('unknown option') || text.includes('usage:')) return 'git_version_lt_2_38';
  return 'merge_tree_failed';
}

export interface Merged {
  tree: string;
  conflicts: Set<string>;
}

/** Reads `git merge-tree --stdin -z --name-only --no-messages`. */
export function parseMerges(output: string): Merged[] {
  const tokens = output.split('\0');
  const merges: Merged[] = [];
  let i = 0;
  while (i + 1 < tokens.length) {
    const [status, tree] = [tokens[i], tokens[i + 1]];
    if (!/^[01]$/.test(status) || !FULL_SHA_RE.test(tree)) return [];
    const conflicts = new Set<string>();
    for (i += 2; tokens[i]; i += 1) conflicts.add(tokens[i]);
    merges.push({ tree, conflicts });
    i += 1;
  }
  return merges;
}

/** The tree git makes of a merge. With `side`, only the parts that conflict are taken from that side. */
export async function mergeTrees(
  dir: string,
  parents: string[],
  options: GitRunOptions,
  side?: 'ours' | 'theirs',
): Promise<Merged> {
  const args = ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', ...(side ? ['-X', side] : [])];
  try {
    // Built-in attributes such as merge=union still count; drivers named there are not configured here.
    const env = { ...options.env, GIT_ATTR_SOURCE: parents[0] };
    const out = await execForecastGit(dir, [...args, '--end-of-options', ...parents], { ...options, env });
    return { tree: out.split('\0')[0].trim(), conflicts: new Set() };
  } catch (error) {
    // Exit code 1 with a tree id means the merge ran and found conflicts.
    if (error instanceof GitError && !error.cause && error.exitCode === 1) {
      const [tree, ...files] = error.stdout.split('\0');
      if (FULL_SHA_RE.test(tree)) return { tree, conflicts: new Set(files.filter(Boolean)) };
    }
    throw error;
  }
}

export interface MergePair {
  key: string;
  ours: string;
  theirs: string;
}

/** Forecast each merge on its own, by key. Failures become `unknown` entries. */
export async function forecastMerges(
  repoRoot: string,
  pairs: MergePair[],
  git: GitRunOptions = {},
): Promise<Map<string, MergeForecast>> {
  const results = new Map(pairs.map((pair) => [pair.key, unknown('invalid_sha')]));
  const valid = pairs.filter(
    ({ ours, theirs }) => FULL_SHA_RE.test(ours) && FULL_SHA_RE.test(theirs) && ours.length === theirs.length,
  );
  if (valid.length === 0) return results;
  try {
    await withIsolatedRepo(repoRoot, valid[0].ours.length === 64, git, async (dir, options) => {
      let next = 0;
      const worker = async () => {
        while (next < valid.length) {
          const { key, ours, theirs } = valid[next++];
          const forecast = await mergeTrees(dir, [ours, theirs], options).then(
            ({ conflicts }): MergeForecast => ({
              status: conflicts.size > 0 ? 'conflict' : 'clean',
              files: [...conflicts],
            }),
            (error: unknown) => unknown(describeFailure(error)),
          );
          results.set(key, forecast);
        }
      };
      await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_MERGES, valid.length) }, worker));
    });
  } catch (error) {
    const reason = error instanceof GitError && error.cause ? error.cause : 'isolation_failed';
    for (const { key } of valid) results.set(key, unknown(reason));
  }
  return results;
}

/** Forecast merging each branch into `baseSha`, keyed by branch name. */
export function forecastBranches(
  repoRoot: string,
  baseSha: string,
  branches: Array<{ name: string; sha: string }>,
  signal?: AbortSignal,
  git: GitRunOptions = {},
): Promise<Map<string, MergeForecast>> {
  const pairs = branches.map((branch) => ({ key: branch.name, ours: baseSha, theirs: branch.sha }));
  return forecastMerges(repoRoot, pairs, { ...git, signal: signal ?? git.signal });
}

export async function forecastMerge(
  repoRoot: string,
  ours: string,
  theirs: string,
  signal?: AbortSignal,
): Promise<MergeForecast> {
  const results = await forecastBranches(repoRoot, ours, [{ name: 'theirs', sha: theirs }], signal);
  return results.get('theirs') ?? unknown('merge_tree_failed');
}
