import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { getWorkingTreeStatus, parseStatus } from '../src/repoStatus';

const dirs: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-status-'));
  dirs.push(dir);
  return dir;
};

const initRepo = (): string => {
  const dir = tempDir();
  git(dir, 'init', '-q', '-b', 'main');
  for (const [key, value] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'Test User'],
    ['commit.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
  ]) {
    git(dir, 'config', key, value);
  }
  return dir;
};

const write = (cwd: string, path: string, content: string): void => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const commit = (cwd: string, message: string): string => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
  return git(cwd, 'rev-parse', 'HEAD');
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5 });
});

describe('getWorkingTreeStatus', () => {
  it('describes an empty, a clean and a detached repository', async () => {
    const repo = initRepo();
    expect(await getWorkingTreeStatus(repo)).toMatchObject({ branch: 'main', headSha: null, upstream: null });

    write(repo, 'a.txt', 'one\n');
    const head = commit(repo, 'base');
    const none = { total: 0, files: [] };
    expect(await getWorkingTreeStatus(repo)).toEqual({
      branch: 'main',
      headSha: head,
      upstream: null,
      ahead: null,
      behind: null,
      staged: none,
      unstaged: none,
      untracked: none,
      conflicted: none,
    });

    git(repo, 'switch', '-q', '--detach');
    expect(await getWorkingTreeStatus(repo)).toMatchObject({ branch: null, headSha: head });
  });

  it('separates staged, unstaged and untracked files and follows renames', async () => {
    const repo = initRepo();
    write(repo, 'eski adı.txt', 'one\ntwo\nthree\nfour\nfive\n');
    write(repo, 'both.txt', 'base\n');
    write(repo, 'gone.txt', 'base\n');
    commit(repo, 'base');

    git(repo, 'mv', 'eski adı.txt', 'yeni şey.txt');
    write(repo, 'yeni şey.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n');
    write(repo, 'both.txt', 'staged\n');
    git(repo, 'add', 'both.txt');
    write(repo, 'both.txt', 'unstaged\n');
    rmSync(join(repo, 'gone.txt'));
    write(repo, 'yeni klasör/a.txt', 'x\n');
    write(repo, 'yeni klasör/b.txt', 'x\n');
    write(repo, 'loose file.txt', 'x\n');

    const status = await getWorkingTreeStatus(repo);
    expect(status.staged).toEqual({
      total: 2,
      files: [
        { path: 'both.txt', status: 'M' },
        { path: 'yeni şey.txt', status: 'R', oldPath: 'eski adı.txt' },
      ],
    });
    expect(status.unstaged).toEqual({
      total: 3,
      files: [
        { path: 'both.txt', status: 'M' },
        { path: 'gone.txt', status: 'D' },
        { path: 'yeni şey.txt', status: 'M' },
      ],
    });
    expect(status.untracked.files.map((file) => file.path)).toEqual(['loose file.txt', 'yeni klasör/']);
    expect(status.conflicted.total).toBe(0);
  });

  it('lists conflicted files apart from the others', async () => {
    const repo = initRepo();
    write(repo, 'çakışma dosyası.txt', 'base\n');
    commit(repo, 'base');
    git(repo, 'switch', '-qc', 'other');
    write(repo, 'çakışma dosyası.txt', 'other\n');
    commit(repo, 'other');
    git(repo, 'switch', '-q', 'main');
    write(repo, 'çakışma dosyası.txt', 'main\n');
    commit(repo, 'main');
    expect(() => git(repo, 'merge', 'other')).toThrow();

    const status = await getWorkingTreeStatus(repo);
    expect(status.conflicted).toEqual({ total: 1, files: [{ path: 'çakışma dosyası.txt', status: 'UU' }] });
    expect(status.staged.total + status.unstaged.total).toBe(0);
  });

  it('counts commits ahead of and behind the upstream, also in a linked worktree', async () => {
    const remote = tempDir();
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = initRepo();
    write(repo, 'a.txt', 'base\n');
    const base = commit(repo, 'base');
    write(repo, 'a.txt', 'remote\n');
    commit(repo, 'remote');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main:özellik/giriş');
    git(repo, 'reset', '-q', '--hard', base);
    for (const name of ['one', 'two']) {
      write(repo, name, name);
      commit(repo, name);
    }
    expect(await getWorkingTreeStatus(repo)).toMatchObject({ upstream: 'origin/özellik/giriş', ahead: 2, behind: 1 });

    const linked = join(tempDir(), 'linked');
    git(repo, 'worktree', 'add', '-q', '-b', 'dal/iki', linked);
    write(linked, 'only-here.txt', 'x');
    expect(await getWorkingTreeStatus(linked)).toMatchObject({ branch: 'dal/iki', untracked: { total: 1 } });
    expect((await getWorkingTreeStatus(repo)).untracked.total).toBe(0);

    git(repo, 'update-ref', '-d', 'refs/remotes/origin/özellik/giriş');
    expect(await getWorkingTreeStatus(repo)).toMatchObject({
      upstream: 'origin/özellik/giriş',
      ahead: null,
      behind: null,
    });
  });

  it('caps the lists but keeps the totals', async () => {
    const repo = initRepo();
    for (let i = 0; i < 7; i += 1) write(repo, `file-${i}`, 'x');
    const { untracked } = await getWorkingTreeStatus(repo, { limit: 3 });
    expect(untracked.total).toBe(7);
    expect(untracked.files).toHaveLength(3);

    const many = Array.from({ length: 1200 }, (_, i) => `? file-${i}\0`).join('');
    expect(parseStatus(many).untracked).toMatchObject({ total: 1200, files: { length: 500 } });
  });
});
