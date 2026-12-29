import { execFileSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forecastBranches, forecastMerge } from '../src/conflictForecast';
import { setGitBinary } from '../src/gitRunner';

const temps: string[] = [];
const ZERO = '0'.repeat(40);

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gnl-fc-')));
  temps.push(dir);
  return dir;
}

function initRepo(dir = tempDir(), ...initArgs: string[]): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', ...initArgs);
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

function commit(dir: string, files: Record<string, string>): string {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'change', '--allow-empty');
  return git(dir, 'rev-parse', 'HEAD');
}

/** main and `other` both change app.txt; `clean` only adds a file. */
function divergedRepo(dir?: string, initArgs: string[] = [], base: Record<string, string> = {}) {
  const repo = initRepo(dir, ...initArgs);
  commit(repo, { 'app.txt': 'base\n', ...base });
  git(repo, 'checkout', '-qb', 'clean');
  const clean = commit(repo, { 'new file.txt': 'x\n' });
  git(repo, 'checkout', '-qb', 'other', 'main');
  const other = commit(repo, { 'app.txt': 'other\n' });
  git(repo, 'checkout', '-q', 'main');
  const main = commit(repo, { 'app.txt': 'main\n' });
  return { repo, main, other, clean };
}

/** Give the module a private temp folder, since other test files create theirs in the shared one. */
function watchTemp(): () => string[] {
  const dir = tempDir();
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, dir);
  return () => readdirSync(dir).filter((name) => name.startsWith('gnl-merge-'));
}

afterEach(() => {
  vi.unstubAllEnvs();
  setGitBinary(null);
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('conflict forecast', () => {
  it('reports clean, conflicting, unrelated and invalid branches in one call', async () => {
    const { repo, main, other, clean } = divergedRepo();
    git(repo, 'checkout', '-q', '--orphan', 'island');
    const island = commit(repo, { 'app.txt': 'island\n' });

    const leftovers = watchTemp();
    const before = git(repo, 'count-objects', '-v');
    const result = await forecastBranches(repo, main, [
      { name: 'other', sha: other },
      { name: 'clean', sha: clean },
      { name: 'island', sha: island },
      { name: 'gone', sha: ZERO },
      { name: 'bad', sha: '--help' },
    ]);
    expect(result.get('other')).toEqual({ status: 'conflict', files: ['app.txt'] });
    expect(result.get('clean')).toEqual({ status: 'clean', files: [] });
    expect(result.get('island')).toEqual({ status: 'unknown', files: [], reason: 'unrelated_histories' });
    expect(result.get('gone')).toMatchObject({ status: 'unknown', reason: 'merge_tree_failed' });
    expect(result.get('bad')).toMatchObject({ status: 'unknown', reason: 'invalid_sha' });
    expect(git(repo, 'count-objects', '-v')).toBe(before);

    expect(await forecastMerge(repo, main, other)).toEqual({ status: 'conflict', files: ['app.txt'] });
    expect(leftovers()).toEqual([]);
  });

  it('never runs merge drivers or filters from the repository config', async () => {
    const { repo, main, other } = divergedRepo(undefined, [], { '.gitattributes': '* merge=x filter=x\n' });
    const marker = join(repo, 'marker').replace(/\\/g, '/');
    git(repo, 'config', 'merge.x.driver', `echo ran >> '${marker}'`);
    git(repo, 'config', 'filter.x.clean', `echo ran >> '${marker}'; cat`);
    git(repo, 'config', 'filter.x.smudge', `echo ran >> '${marker}'; cat`);
    git(repo, 'config', 'merge.renormalize', 'true');
    rmSync(marker, { force: true });

    expect((await forecastMerge(repo, main, other)).status).toBe('conflict');
    expect(existsSync(marker)).toBe(false);
  });

  it('still honours built-in merge attributes', async () => {
    const { repo, main, other } = divergedRepo(undefined, [], { '.gitattributes': 'app.txt merge=union\n' });
    const [major, minor] = git(repo, 'version').replace(/^\D*/, '').split('.').map(Number);
    if (major === 2 && minor < 41) return;
    expect((await forecastMerge(repo, main, other)).status).toBe('clean');
  });

  it('reads objects from linked worktrees, alternates and paths containing the list delimiter', async () => {
    const parent = tempDir();
    const { repo, main, other } = divergedRepo(join(parent, process.platform === 'win32' ? 'a;b' : `a${delimiter}"b`));
    const linked = join(parent, 'linked');
    git(repo, 'worktree', 'add', '-q', linked, 'clean');
    expect((await forecastMerge(linked, main, other)).status).toBe('conflict');

    const plain = divergedRepo();
    const shared = join(parent, 'shared');
    git(parent, 'clone', '-q', '--shared', plain.repo, shared);
    expect((await forecastMerge(shared, plain.main, plain.other)).status).toBe('conflict');
  });

  it('supports SHA-256 repositories', async () => {
    const { repo, main, other, clean } = divergedRepo(undefined, ['--object-format=sha256']);
    expect(main).toHaveLength(64);
    expect((await forecastMerge(repo, main, other)).status).toBe('conflict');
    expect((await forecastMerge(repo, main, clean)).status).toBe('clean');
  });

  it('respects the shallow boundary of a shallow clone', async () => {
    const origin = divergedRepo();
    git(origin.repo, 'checkout', '-qb', 'next');
    const next = commit(origin.repo, { 'next.txt': '1\n' });
    const shallow = join(tempDir(), 'clone');
    git(origin.repo, 'clone', '-q', '--depth=2', '-b', 'next', pathToFileURL(origin.repo).href, shallow);
    expect(await forecastMerge(shallow, origin.main, next)).toEqual({ status: 'clean', files: [] });
  });

  it('returns unknown instead of throwing when cancelled or when the folder is no repository', async () => {
    const { repo, main, other } = divergedRepo();
    const notRepo = tempDir();
    const leftovers = watchTemp();
    const abort = new AbortController();
    abort.abort();
    expect(await forecastMerge(repo, main, other, abort.signal)).toMatchObject({
      status: 'unknown',
      reason: 'cancelled',
    });
    expect(await forecastMerge(notRepo, main, other)).toMatchObject({
      status: 'unknown',
      reason: 'isolation_failed',
    });
    expect(leftovers()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('names git older than 2.38 as the reason', async () => {
    const { repo, main, other } = divergedRepo();
    const fake = join(tempDir(), 'git');
    writeFileSync(
      fake,
      '#!/bin/sh\nfor a in "$@"; do [ "$a" = merge-tree ] && { echo "usage: git merge-tree <base-tree>" >&2; exit 129; }; done\nexec git "$@"\n',
    );
    chmodSync(fake, 0o755);
    setGitBinary(fake);
    expect(await forecastMerge(repo, main, other)).toMatchObject({ status: 'unknown', reason: 'git_version_lt_2_38' });
  });
});
