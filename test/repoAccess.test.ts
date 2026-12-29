import { execFileSync } from 'child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { runGit } from '../src/gitRunner';
import { getRepoInfo, loadCommits } from '../src/gitService';
import { isSubpath, openRepository } from '../src/repoAccess';

const temps: string[] = [];
const posixOnly = it.skipIf(process.platform === 'win32');

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gnl-access-')));
  temps.push(dir);
  return dir;
}

function initRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}

/** `root` is allowed, `secret` is a repository next to it. */
function sandbox() {
  const base = tempDir();
  const root = join(base, 'root');
  mkdirSync(root);
  return { base, root, secret: initRepo(join(base, 'secret')) };
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('openRepository containment', () => {
  it('compares paths by folder, not by prefix', () => {
    const base = tempDir();
    expect(isSubpath(base, join(base, '..hidden'))).toBe(true);
    expect(isSubpath(join(base, 'a'), join(base, 'ab'))).toBe(false);
    expect(isSubpath(join(base, 'a'), base)).toBe(false);
  });

  it('opens a repository that is, or lies inside, an allowed root', async () => {
    const { root } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    mkdirSync(join(repo, 'sub'));
    for (const [path, allowed] of [
      [repo, root],
      [repo, repo],
      [join(repo, 'sub'), repo],
    ]) {
      const opened = await openRepository(path, [allowed]);
      expect(opened.repoPath).toBe(repo);
      expect((await getRepoInfo(opened.repoPath, opened.git)).branch).toBe('main');
    }
  });

  it('refuses a root that is a subfolder of a larger repository', async () => {
    const { secret } = sandbox();
    const inner = join(secret, 'inner');
    mkdirSync(inner);
    await expect(openRepository(inner, [inner])).rejects.toThrow(`--allow-root ${secret}`);
    expect((await openRepository(inner, ['*'])).repoPath).toBe(secret);
    expect((await openRepository(inner)).repoPath).toBe(secret);
  });

  it('refuses a .git file or linked worktree that points outside', async () => {
    const { root, secret } = sandbox();
    writeFileSync(join(root, '.git'), `gitdir: ${join(secret, '.git')}\n`);
    await expect(openRepository(root, [root])).rejects.toThrow(`--allow-root ${join(secret, '.git')}`);
    expect((await openRepository(root, [root, join(secret, '.git')])).repoPath).toBe(root);

    const linked = join(root, 'linked');
    git(secret, 'worktree', 'add', '-q', linked, '-b', 'wt');
    await expect(openRepository(linked, [root])).rejects.toThrow(`--allow-root ${join(secret, '.git')}`);
    expect((await openRepository(linked, [root, secret])).repoPath).toBe(linked);
  });

  it('refuses links to directories outside, for .git and inside the object store', async () => {
    const { root, secret } = sandbox();
    const viaGitDir = join(root, 'a');
    mkdirSync(viaGitDir);
    symlinkSync(join(secret, '.git'), join(viaGitDir, '.git'), 'junction');
    await expect(openRepository(viaGitDir, [root])).rejects.toThrow('outside allowed roots');

    const viaPack = initRepo(join(root, 'b'));
    git(secret, 'gc', '-q');
    rmSync(join(viaPack, '.git', 'objects', 'pack'), { recursive: true });
    symlinkSync(join(secret, '.git', 'objects', 'pack'), join(viaPack, '.git', 'objects', 'pack'), 'junction');
    await expect(openRepository(viaPack, [root])).rejects.toThrow(
      `--allow-root ${join(secret, '.git', 'objects', 'pack')}`,
    );
  });

  posixOnly('refuses links inside refs that point outside', async () => {
    const { root, secret } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    symlinkSync(join(secret, '.git', 'refs', 'heads'), join(repo, '.git', 'refs', 'heads', 'sub'));
    await expect(openRepository(repo, [root])).rejects.toThrow(/outside allowed roots/);
  });

  it('refuses core.worktree outside', async () => {
    const { root, secret } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    git(repo, 'config', 'core.worktree', secret);
    await expect(openRepository(repo, [root])).rejects.toThrow(`--allow-root ${secret}`);
  });

  it('refuses object alternates outside, also when nested or relative', async () => {
    const { root, secret } = sandbox();
    const objects = join(secret, '.git', 'objects');
    const direct = initRepo(join(root, 'direct'));
    writeFileSync(join(direct, '.git', 'objects', 'info', 'alternates'), '../../../../secret/.git/objects\n');
    await expect(openRepository(direct, [root])).rejects.toThrow(`--allow-root ${objects}`);

    const nested = initRepo(join(root, 'nested'));
    writeFileSync(
      join(nested, '.git', 'objects', 'info', 'alternates'),
      `# comment\n${join(direct, '.git', 'objects')}\n`,
    );
    await expect(openRepository(nested, [root])).rejects.toThrow(`--allow-root ${objects}`);
    expect((await openRepository(nested, [root, secret])).repoPath).toBe(nested);
  });

  it('does not pick up an embedded bare repository, but opens one that is passed by path', async () => {
    const { root } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    const bare = join(repo, 'fixtures', 'evil.git');
    git(repo, 'clone', '-q', '--bare', repo, bare);

    await expect(openRepository(join(bare, 'objects'), [root])).rejects.toThrow('inside a bare repository');
    await expect(openRepository(join(bare, 'objects'))).rejects.toThrow('inside a bare repository');

    const opened = await openRepository(bare, [root]);
    expect(opened.repoPath).toBe(bare);
    expect(await loadCommits(opened.repoPath, 10, 0, opened.git)).toHaveLength(1);
    await expect(openRepository(join(root, 'repo', '.git'), [root])).rejects.toThrow('Not a git repository');
  });

  it('rejects files, missing paths and NUL bytes', async () => {
    const { root, secret } = sandbox();
    await expect(openRepository(join(secret, 'a.txt'))).rejects.toThrow('not a directory');
    await expect(openRepository(join(root, 'nope'))).rejects.toThrow('does not exist');
    await expect(openRepository('a\0b')).rejects.toThrow('Invalid repository path');
    await expect(openRepository(root, [root])).rejects.toThrow('Not a git repository');
  });
});

describe('mailmap handling', () => {
  posixOnly('ignores a mailmap.file pipe but applies the .mailmap in the repository', async () => {
    const { root } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    execFileSync('mkfifo', [join(root, 'pipe')]);
    git(repo, 'config', 'mailmap.file', join(root, 'pipe'));
    writeFileSync(join(repo, '.mailmap'), 'Mapped Name <mapped@example.com> <test@example.com>\n');

    const opened = await openRepository(repo);
    const [commit] = await loadCommits(opened.repoPath, 10, 0, { ...opened.git, timeout: 5_000 });
    expect(commit).toMatchObject({ authorName: 'Mapped Name', authorEmail: 'mapped@example.com' });
  });

  it('applies the committed .mailmap of a bare repository', async () => {
    const { root } = sandbox();
    const repo = initRepo(join(root, 'repo'));
    writeFileSync(join(repo, '.mailmap'), 'Mapped Name <mapped@example.com> <test@example.com>\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'mailmap');
    const bare = join(root, 'bare.git');
    git(root, 'clone', '-q', '--bare', repo, bare);
    const opened = await openRepository(bare);
    const commits = await loadCommits(opened.repoPath, 10, 0, opened.git);
    expect(commits.map((item) => item.authorName)).toEqual(['Mapped Name', 'Mapped Name']);
  });
});

describe('missing objects', () => {
  posixOnly('never runs the remote command of a partial clone', async () => {
    const { root, secret } = sandbox();
    const blob = git(secret, 'rev-parse', 'HEAD:a.txt');
    const repo = join(root, 'repo');
    cpSync(secret, repo, { recursive: true });
    renameSync(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), join(root, 'taken'));
    appendFileSync(
      join(repo, '.git', 'config'),
      `[remote "origin"]\n\turl = ${pathToFileURL(secret).href}\n\tpromisor = true\n\tuploadpack = "touch '${root}/marker'; git-upload-pack"\n[extensions]\n\tpartialClone = origin\n`,
    );
    // Zero switches the variable off, like git before 2.45 that does not know it.
    const env = { GIT_NO_LAZY_FETCH: '0' };
    await expect(runGit('read', repo, ['cat-file', 'blob', blob], { env })).rejects.toThrow();
    expect(() => git(root, 'hash-object', join(root, 'marker'))).toThrow();
  });
});
