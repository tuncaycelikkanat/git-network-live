import { existsSync, type Dirent } from 'fs';
import { readdir, readFile, realpath, stat } from 'fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { GitError, runGit, type GitRunOptions } from './gitRunner';

/**
 * Opens a repository for the CLI and MCP server, where the path may belong to an untrusted repository.
 * Discovery happens once; the returned options pin git to the directories that were checked.
 */
export interface OpenedRepo {
  repoPath: string;
  /** Pass to every read of this repository. */
  git: GitRunOptions;
}

const ALLOWLIST = new Set(['rev-parse', 'config']);
const DISCOVERY_TIMEOUT_MS = 15_000;
const READ_TIMEOUT_MS = 60_000;
const MAX_ALTERNATES_BYTES = 1024 * 1024;
/** Git stops following nested alternates at the same depth. */
const MAX_ALTERNATES_DEPTH = 5;

function execDiscoveryGit(cwd: string, args: string[], git: GitRunOptions): Promise<string> {
  if (!ALLOWLIST.has(args[0])) {
    return Promise.reject(new Error(`Disallowed discovery git subcommand: ${String(args[0])}`));
  }
  return runGit('read', cwd, args, { ...git, timeout: DISCOVERY_TIMEOUT_MS });
}

export function isSubpath(parentDir: string, candidatePath: string): boolean {
  const rel = relative(parentDir, candidatePath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const realOrNull = (path: string): Promise<string | null> => realpath(path).catch(() => null);

/** One path per call: directory names can contain newlines, so combined output would be ambiguous. */
async function gitPath(cwd: string, git: GitRunOptions, ...args: string[]): Promise<string> {
  const path = (await execDiscoveryGit(cwd, ['rev-parse', ...args], git)).replace(/\r?\n$/, '');
  return realpath(resolve(cwd, path));
}

async function isBareRepo(cwd: string, git: GitRunOptions): Promise<boolean> {
  return (await execDiscoveryGit(cwd, ['rev-parse', '--is-bare-repository'], git)).trim() === 'true';
}

function looksBare(dir: string): boolean {
  return ['HEAD', 'objects', 'refs'].every((name) => existsSync(join(dir, name)));
}

/** GIT_CEILING_DIRECTORIES has no quoting, so such paths rely on the containment check alone. */
function ceilingEnv(dir: string): Record<string, string> {
  return dir.includes(delimiter) ? {} : { GIT_CEILING_DIRECTORIES: dir };
}

/** The folder whose `.git` git would have used if the allowed root had not stopped it. */
function enclosingRepo(path: string, root: string): string | null {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return isSubpath(root, dir) ? null : dir;
    if (dirname(dir) === dir) return null;
  }
}

async function linkTargets(dir: string, recursive = false): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
  const targets: string[] = [];
  for (const entry of entries) {
    // Hooks are often linked to a shared folder and are never read here.
    if (entry.name === 'hooks') continue;
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realOrNull(path);
      if (target) targets.push((await stat(target)).isDirectory() ? target : dirname(target));
    } else if (recursive && entry.isDirectory()) {
      targets.push(...(await linkTargets(path, true)));
    }
  }
  return targets;
}

async function readAlternates(objectsDir: string): Promise<string[]> {
  const file = join(objectsDir, 'info', 'alternates');
  const info = await stat(file).catch(() => null);
  if (!info) return [];
  if (!info.isFile() || info.size > MAX_ALTERNATES_BYTES) {
    throw new Error(`Unsupported object alternates file: ${file}`);
  }
  const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line && !line.startsWith('#'));
  if (lines.some((line) => line.startsWith('"'))) throw new Error(`Unsupported object alternates file: ${file}`);
  return lines.map((line) => resolve(objectsDir, line));
}

/** Every directory git would read objects from, including directories reached through links. */
async function objectSources(objectsDir: string): Promise<string[]> {
  const seen = new Set([objectsDir]);
  const links: string[] = [];
  let level = [objectsDir];
  for (let depth = 0; level.length > 0 && depth <= MAX_ALTERNATES_DEPTH; depth += 1) {
    const next: string[] = [];
    for (const dir of level) {
      links.push(...(await linkTargets(dir, true)));
      for (const alternate of await readAlternates(dir)) {
        const real = await realOrNull(alternate);
        if (!real || seen.has(real)) continue;
        seen.add(real);
        next.push(real);
      }
    }
    level = next;
  }
  return [...seen, ...links];
}

async function assertInsideRoots(
  roots: string[],
  dirs: { topLevel: string | null; gitDir: string; commonDir: string; objectsDir: string },
  cwd: string,
  git: GitRunOptions,
): Promise<void> {
  const isAllowed = (dir: string) => roots.some((root) => isSubpath(root, dir));
  const assertAllowed = (paths: string[]) => {
    const outside = Array.from(new Set(paths.filter((path) => !isAllowed(path))));
    const needed = outside.filter((path) => !outside.some((other) => other !== path && isSubpath(other, path)));
    if (needed.length === 0) return;
    throw new Error(
      `Repository reads files outside allowed roots. To permit this, add: ${needed.map((dir) => `--allow-root ${dir}`).join(' ')}`,
    );
  };

  // Check the main directories first so that nothing outside is walked.
  assertAllowed([...(dirs.topLevel ? [dirs.topLevel] : []), dirs.commonDir, dirs.gitDir, dirs.objectsDir]);
  assertAllowed([
    ...(await linkTargets(dirs.gitDir)),
    ...(await linkTargets(dirs.commonDir)),
    ...(await linkTargets(join(dirs.gitDir, 'refs'), true)),
    ...(await linkTargets(join(dirs.commonDir, 'refs'), true)),
    ...(await objectSources(dirs.objectsDir)),
  ]);

  const refStorage = await execDiscoveryGit(cwd, ['config', '--get', 'extensions.refStorage'], git).catch(() => '');
  if (refStorage.includes('://')) throw new Error('Repositories with an external ref storage path are not supported');
}

/** Without `allowRoots`, or with `'*'` in it, any repository the user can read may be opened. */
export async function openRepository(rawPath: string, allowRoots?: string[]): Promise<OpenedRepo> {
  if (rawPath.includes('\0')) throw new Error('Invalid repository path');
  const path = await realOrNull(resolve(rawPath));
  if (!path) throw new Error(`Repository path does not exist: ${rawPath}`);
  if (!(await stat(path)).isDirectory()) throw new Error(`Repository path is not a directory: ${rawPath}`);

  let roots: string[] | null = null;
  let root: string | undefined;
  if (allowRoots && allowRoots.length > 0 && !allowRoots.includes('*')) {
    roots = (await Promise.all(allowRoots.map((dir) => realOrNull(resolve(dir))))).filter((dir) => dir !== null);
    root = roots.find((dir) => isSubpath(dir, path));
    if (!root) {
      throw new Error(`Repository path is outside allowed roots. To permit this, add: --allow-root ${path}`);
    }
  }

  // The ceiling itself is never searched, so its parent keeps the root usable as a repository.
  const ceiling = root ? ceilingEnv(dirname(root)) : {};
  let git: GitRunOptions = { config: ['safe.bareRepository=explicit'], env: ceiling };
  let gitDir: string;
  try {
    gitDir = await gitPath(path, git, '--absolute-git-dir');
  } catch (error) {
    if (!(error instanceof GitError) || error.cause) throw error;
    if (error.stderr.includes('dubious ownership')) throw error;
    if (!looksBare(path)) {
      if (error.stderr.includes('safe.bareRepository')) {
        throw new Error(`${rawPath} is inside a bare repository. Pass the bare repository's own directory instead`);
      }
      const outer = root ? enclosingRepo(path, root) : null;
      if (outer) {
        throw new Error(
          `${rawPath} belongs to a repository outside allowed roots. To permit this, add: --allow-root ${outer}`,
        );
      }
      throw new Error(`Not a git repository: ${rawPath}`);
    }
    // The caller named this bare repository itself. Letting git discover it keeps its ownership check.
    git = { config: ['safe.bareRepository=all'], env: ceilingEnv(dirname(path)) };
    gitDir = await gitPath(path, git, '--absolute-git-dir');
    if (gitDir !== path) throw new Error(`Not a git repository: ${rawPath}`);
  }

  const isBare = await isBareRepo(path, git);
  // Git before 2.38 does not know safe.bareRepository.
  if (isBare && gitDir !== path && basename(gitDir) !== '.git' && isSubpath(gitDir, path)) {
    throw new Error(`${rawPath} is inside a bare repository. Pass the bare repository's own directory instead`);
  }
  let topLevel: string | null = null;
  if (!isBare) {
    topLevel = await gitPath(path, git, '--show-toplevel').catch(() => null);
    if (!topLevel) throw new Error(`Not a git repository: ${rawPath}`);
  }

  if (roots) {
    const commonDir = await gitPath(path, git, '--git-common-dir');
    const objectsDir = await gitPath(path, git, '--git-path', 'objects');
    await assertInsideRoots(roots, { topLevel, gitDir, commonDir, objectsDir }, path, git);
  }

  return {
    repoPath: topLevel ?? gitDir,
    git: {
      timeout: READ_TIMEOUT_MS,
      config: [
        'safe.bareRepository=explicit',
        // These may name any file, including a pipe that never ends. The repository's own .mailmap still applies.
        'mailmap.file=',
        `mailmap.blob=${isBare ? 'HEAD:.mailmap' : ''}`,
      ],
      env: { ...ceiling, GIT_DIR: gitDir, ...(topLevel ? { GIT_WORK_TREE: topLevel } : {}) },
    },
  };
}
