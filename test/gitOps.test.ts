import { execFileSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import * as ops from '../src/gitOps';
import type { GitOpErrorKind } from '../src/gitOps';
import { setGitBinary } from '../src/gitRunner';

const dirs: string[] = [];
const ZERO = '0'.repeat(40);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const tempDir = (): string => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gnl-ops-')));
  dirs.push(dir);
  return dir;
};

const configure = (dir: string): void => {
  for (const [key, value] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'Test User'],
    ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
  ]) {
    git(dir, 'config', key, value);
  }
};

const write = (cwd: string, path: string, content: string): void => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const read = (cwd: string, path: string): string => readFileSync(join(cwd, path), 'utf8');

/** Writes `path` and commits everything. */
const commit = (cwd: string, path: string, content = `${path}\n`): string => {
  write(cwd, path, content);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', `${path}: ${content.trim()}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const hook = (repo: string, name: string, body: string): void => {
  write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`);
  chmodSync(join(repo, '.git/hooks', name), 0o755);
};

const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD');
const branch = (cwd: string): string => git(cwd, 'branch', '--show-current');
const subjects = (cwd: string, range = 'HEAD'): string[] => git(cwd, 'log', '--format=%s', range).split('\n');

/** A repository with one commit on main. */
const initRepo = (): { repo: string; base: string } => {
  const repo = tempDir();
  git(repo, 'init', '-q', '-b', 'main');
  configure(repo);
  return { repo, base: commit(repo, 'a.txt', 'base\n') };
};

/** `main` and `özellik/giriş` change the same line; HEAD is on main. */
const initConflict = () => {
  const { repo, base } = initRepo();
  git(repo, 'switch', '-qc', 'özellik/giriş');
  const theirs = commit(repo, 'a.txt', 'theirs\n');
  git(repo, 'switch', '-q', 'main');
  const ours = commit(repo, 'a.txt', 'ours\n');
  return { repo, base, theirs, ours };
};

/** A repository that pushed main to a bare remote, and a second clone of it. */
const initRemote = () => {
  const remote = tempDir();
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  const { repo, base } = initRepo();
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const other = join(tempDir(), 'other');
  git(remote, 'clone', '-q', remote, other);
  configure(other);
  return { remote, repo, base, other };
};

const failure = async (promise: Promise<unknown>): Promise<ops.GitOpError> => {
  const error = await promise.then(
    () => new Error('expected a failure'),
    (reason: unknown) => reason,
  );
  if (!(error instanceof ops.GitOpError)) throw error;
  return error;
};

const expectKind = async (promise: Promise<unknown>, kind: GitOpErrorKind): Promise<ops.GitOpError> => {
  const error = await failure(promise);
  expect(`${error.kind}: ${error.message}`).toMatch(new RegExp(`^${kind}: `));
  return error;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5 });
});

describe('checkout', () => {
  it('warns when HEAD moved but the post-checkout hook failed', async () => {
    const { repo, base } = initRepo();
    git(repo, 'branch', 'dal/iki');
    expect((await ops.checkout(repo, 'dal/iki')).warning).toBeUndefined();

    hook(repo, 'post-checkout', 'echo hook broke >&2; exit 1');
    expect((await ops.checkout(repo, 'main')).warning).toContain('hook broke');
    expect(branch(repo)).toBe('main');
    expect((await ops.checkout(repo, base)).warning).toContain('hook broke');
    expect(branch(repo)).toBe('');
    expect((await ops.createBranch(repo, 'yeni/dal', base, { checkout: true })).warning).toContain('hook broke');
    expect(branch(repo)).toBe('yeni/dal');
  });

  it('reports local changes in the way as dirty', async () => {
    const { repo, ours } = initConflict();
    write(repo, 'a.txt', 'local\n');
    await expectKind(ops.checkout(repo, 'özellik/giriş'), 'dirty');
    expect(head(repo)).toBe(ours);
    expect(read(repo, 'a.txt')).toBe('local\n');
  });

  it('prefers the branch over a tag with the same name and handles remotes with slashes', async () => {
    const { repo, theirs } = initConflict();
    git(repo, 'tag', 'özellik/giriş', 'main');
    await ops.checkout(repo, 'özellik/giriş');
    expect(head(repo)).toBe(theirs);

    git(repo, 'config', 'remote.team/origin.url', 'unused');
    git(repo, 'config', 'remote.team/origin.fetch', '+refs/heads/*:refs/remotes/team/origin/*');
    git(repo, 'update-ref', 'refs/remotes/team/origin/dal/üç', theirs);
    await ops.checkout(repo, 'team/origin/dal/üç');
    expect(branch(repo)).toBe('dal/üç');
    expect(git(repo, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('team/origin/dal/üç');
    await expectKind(ops.checkout(repo, 'yok'), 'not-found');
    await expectKind(ops.checkout(repo, '-f'), 'invalid');
    await expectKind(ops.checkout(repo, ZERO), 'not-found');
  });
});

describe('branches', () => {
  it('creates, renames and deletes with the expected SHA', async () => {
    const { repo, base, ours } = initConflict();
    await ops.createBranch(repo, 'eski/şube', base);
    await expectKind(ops.createBranch(repo, 'eski/şube', base), 'exists');
    await expectKind(ops.renameBranch(repo, 'eski/şube', 'yeni', ours), 'changed');
    await expectKind(ops.renameBranch(repo, 'eski/şube', 'main', base), 'exists');
    await expectKind(ops.renameBranch(repo, 'eski/şube', '-D', base), 'invalid');
    await ops.renameBranch(repo, 'eski/şube', 'yeni/şube', base);

    await expectKind(ops.deleteBranch(repo, 'yeni/şube', ours), 'changed');
    await expectKind(ops.deleteBranch(repo, 'yeni/şube', base.slice(0, 10)), 'invalid');
    await ops.deleteBranch(repo, 'yeni/şube', base);
    expect(git(repo, 'branch', '--list', 'yeni/*')).toBe('');
    await expectKind(ops.deleteBranch(repo, 'yeni/şube', base), 'not-found');
  });

  it('protects unmerged and checked-out branches', async () => {
    const { repo, theirs, ours } = initConflict();
    await expectKind(ops.deleteBranch(repo, 'main', ours, { force: true }), 'checked-out');
    await expectKind(ops.deleteBranch(repo, 'özellik/giriş', theirs), 'unmerged');

    const linked = join(tempDir(), 'linked');
    git(repo, 'worktree', 'add', '-q', linked, 'özellik/giriş');
    await expectKind(ops.deleteBranch(repo, 'özellik/giriş', theirs, { force: true }), 'checked-out');
    git(repo, 'worktree', 'remove', linked);
    await ops.deleteBranch(repo, 'özellik/giriş', theirs, { force: true });
    expect(git(repo, 'branch', '--format=%(refname:short)')).toBe('main');
  });

  it('sets and removes the upstream', async () => {
    const { repo } = initRemote();
    const upstream = () => git(repo, 'for-each-ref', '--format=%(upstream)', 'refs/heads/main');
    await ops.setUpstream(repo, 'main', null);
    expect(upstream()).toBe('');
    await ops.setUpstream(repo, 'main', null);
    await ops.setUpstream(repo, 'main', 'origin/main');
    expect(upstream()).toBe('refs/remotes/origin/main');
    await expectKind(ops.setUpstream(repo, 'main', 'origin/yok'), 'not-found');
  });
});

describe('tags', () => {
  it('creates lightweight and annotated tags and deletes them with the expected SHA', async () => {
    const { repo, base, ours } = initConflict();
    await ops.createTag(repo, 'sürüm/1', base);
    expect(git(repo, 'cat-file', '-t', 'sürüm/1')).toBe('commit');
    await ops.createTag(repo, 'sürüm/2', base, 'Başlık\n\n# not a comment\n');
    expect(git(repo, 'cat-file', '-p', 'sürüm/2')).toContain('# not a comment');
    await expectKind(ops.createTag(repo, 'sürüm/2', ours), 'exists');
    await expectKind(ops.createTag(repo, '-d', ours), 'invalid');

    await expectKind(ops.deleteTag(repo, 'sürüm/2', ours), 'changed');
    await ops.deleteTag(repo, 'sürüm/2', base);
    await ops.deleteTag(repo, 'sürüm/1', base);
    expect(git(repo, 'tag')).toBe('');
    await expectKind(ops.deleteTag(repo, 'sürüm/1', base), 'not-found');
  });

  it.skipIf(process.platform === 'win32')('signs tags when configured', async () => {
    const { repo, base } = initRepo();
    const signer = join(repo, '.git', 'fake-gpg');
    writeFileSync(
      signer,
      '#!/bin/sh\ncat > /dev/null\necho "[GNUPG:] SIG_CREATED D" >&2\necho "-----BEGIN PGP SIGNATURE-----"\necho "-----END PGP SIGNATURE-----"\n',
    );
    chmodSync(signer, 0o755);
    git(repo, 'config', 'gpg.program', signer);
    git(repo, 'config', 'tag.gpgSign', 'true');
    await ops.createTag(repo, 'v1', base, 'signed');
    expect(git(repo, 'cat-file', '-p', 'v1')).toContain('BEGIN PGP SIGNATURE');
    await expectKind(ops.createTag(repo, 'v2', base), 'invalid');
  });

  it('pushes tags without overwriting them', async () => {
    const { repo, remote, base } = initRemote();
    const next = commit(repo, 'b.txt');
    await ops.createTag(repo, 'sürüm/1', base, 'one');
    await ops.pushTag(repo, 'origin', 'sürüm/1');
    git(repo, 'tag', '-f', 'sürüm/1', next);
    await expectKind(ops.pushTag(repo, 'origin', 'sürüm/1'), 'exists');
    expect(git(remote, 'rev-parse', 'sürüm/1^{commit}')).toBe(base);
    await expectKind(ops.pushTag(repo, 'yok', 'sürüm/1'), 'not-found');
  });
});

describe('merge', () => {
  it('supports every mode', async () => {
    const { repo, base } = initRepo();
    git(repo, 'switch', '-qc', 'özellik/x');
    const feature = commit(repo, 'x.txt');
    git(repo, 'switch', '-q', 'main');

    await ops.merge(repo, 'özellik/x', { mode: 'no-ff' });
    expect(subjects(repo)[0]).toBe("Merge branch 'özellik/x'");
    git(repo, 'reset', '-q', '--hard', base);

    git(repo, 'config', 'merge.ff', 'false');
    await ops.merge(repo, 'özellik/x', { mode: 'squash' });
    expect(head(repo)).toBe(base);
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('x.txt');
    git(repo, 'reset', '-q', '--hard', base);

    await ops.merge(repo, 'özellik/x', { mode: 'ff-only' });
    expect(head(repo)).toBe(feature);
  });

  it('merges the branch, not a tag with the same name', async () => {
    const { repo, base } = initRepo();
    git(repo, 'switch', '-qc', 'aynı');
    commit(repo, 'x.txt');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'tag', 'aynı', base);
    await ops.merge(repo, 'aynı');
    expect(existsSync(join(repo, 'x.txt'))).toBe(true);
  });

  it('leaves a conflict in progress, blocks other operations, then continues', async () => {
    const { repo, ours, theirs } = initConflict();
    await expectKind(ops.merge(repo, 'özellik/giriş', { mode: 'ff-only' }), 'diverged');
    expect(await ops.getOperationState(repo)).toEqual({ kind: 'none', conflictedFiles: [] });

    const error = await expectKind(ops.merge(repo, 'özellik/giriş'), 'conflict');
    expect(error.files).toEqual(['a.txt']);
    expect(await ops.getOperationState(repo)).toEqual({ kind: 'merge', conflictedFiles: ['a.txt'] });
    await expectKind(ops.cherryPick(repo, theirs), 'in-progress');
    await expectKind(ops.resetTo(repo, ours, 'hard', ours), 'in-progress');
    await expectKind(ops.continueOperation(repo), 'conflict');
    await expectKind(ops.skipOperation(repo), 'invalid');
    await expectKind(ops.abortOperation(repo, 'rebase'), 'changed');

    write(repo, 'a.txt', 'both\n');
    git(repo, 'add', 'a.txt');
    await ops.continueOperation(repo, 'merge');
    expect(git(repo, 'rev-parse', 'HEAD^2')).toBe(theirs);
    await expectKind(ops.abortOperation(repo), 'invalid');
  });

  it('reports a squash conflict, a dirty tree and a rejecting hook', async () => {
    const { repo, ours } = initConflict();
    write(repo, 'a.txt', 'local\n');
    await expectKind(ops.merge(repo, 'özellik/giriş'), 'dirty');
    git(repo, 'checkout', '-q', '--', 'a.txt');

    await expectKind(ops.merge(repo, 'özellik/giriş', { mode: 'squash' }), 'conflict');
    expect(await ops.getOperationState(repo)).toEqual({ kind: 'none', conflictedFiles: ['a.txt'] });
    await expectKind(ops.merge(repo, 'özellik/giriş'), 'in-progress');
    await ops.resetTo(repo, ours, 'hard', ours);

    git(repo, 'switch', '-qc', 'clean');
    commit(repo, 'clean.txt');
    git(repo, 'switch', '-q', 'main');
    hook(repo, 'pre-merge-commit', 'echo blocked by policy >&2; exit 1');
    const error = await expectKind(ops.merge(repo, 'clean', { mode: 'no-ff' }), 'failed');
    expect(error.message).toContain('blocked by policy');
  });

  it('calls it a conflict when rerere resolved every file', async () => {
    const { repo } = initConflict();
    git(repo, 'config', 'rerere.enabled', 'true');
    git(repo, 'config', 'rerere.autoupdate', 'true');
    await expectKind(ops.merge(repo, 'özellik/giriş'), 'conflict');
    write(repo, 'a.txt', 'both\n');
    git(repo, 'add', 'a.txt');
    await ops.continueOperation(repo);
    git(repo, 'reset', '-q', '--hard', 'HEAD^');

    const error = await expectKind(ops.merge(repo, 'özellik/giriş'), 'conflict');
    expect(error.files).toEqual([]);
    await ops.continueOperation(repo);
    expect(read(repo, 'a.txt')).toBe('both\n');
  });

  it('warns when restoring an autostash conflicts', async () => {
    const { repo } = initRepo();
    git(repo, 'switch', '-qc', 'other');
    commit(repo, 'a.txt', 'theirs\n');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'config', 'merge.autostash', 'true');
    write(repo, 'a.txt', 'local\n');
    expect((await ops.merge(repo, 'other')).warning).toContain('conflicts');
  });
});

describe('cherry-pick and revert', () => {
  it('picks several commits in the given order', async () => {
    const { repo } = initRepo();
    git(repo, 'switch', '-qc', 'other');
    const shas = ['1', '2', '3'].map((name) => commit(repo, name));
    git(repo, 'switch', '-q', 'main');
    await ops.cherryPick(repo, [shas[2], shas[0], shas[1]]);
    expect(subjects(repo, 'HEAD~3..HEAD').map((subject) => subject[0])).toEqual(['2', '1', '3']);
    await expectKind(ops.cherryPick(repo, []), 'invalid');
    await expectKind(ops.cherryPick(repo, ZERO), 'not-found');
  });

  it('picks and reverts merge commits relative to a parent', async () => {
    const { repo, base } = initRepo();
    git(repo, 'switch', '-qc', 'topic');
    const plain = commit(repo, 'topic.txt');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'main.txt');
    git(repo, 'merge', '-q', '--no-edit', 'topic');
    const merged = head(repo);

    await ops.revert(repo, merged);
    expect(existsSync(join(repo, 'topic.txt'))).toBe(false);
    expect(existsSync(join(repo, 'main.txt'))).toBe(true);
    await ops.checkout(repo, merged);
    await ops.revert(repo, merged, { mainline: 2 });
    expect(existsSync(join(repo, 'main.txt'))).toBe(false);

    await ops.createBranch(repo, 'target', base, { checkout: true });
    await expectKind(ops.cherryPick(repo, [merged, plain], { mainline: 2 }), 'invalid');
    await expectKind(ops.cherryPick(repo, merged, { mainline: 3 }), 'invalid');
    await ops.cherryPick(repo, merged);
    expect(existsSync(join(repo, 'topic.txt'))).toBe(true);
    expect(existsSync(join(repo, 'main.txt'))).toBe(false);
    await ops.revert(repo, head(repo));
    expect(existsSync(join(repo, 'topic.txt'))).toBe(false);
  });

  it('stops on conflicts and on commits that change nothing, and can skip or abort', async () => {
    const { repo, theirs, ours } = initConflict();
    git(repo, 'switch', '-q', 'özellik/giriş');
    const second = commit(repo, 'second.txt');
    git(repo, 'switch', '-q', 'main');

    expect((await expectKind(ops.cherryPick(repo, [theirs, second]), 'conflict')).files).toEqual(['a.txt']);
    expect((await ops.getOperationState(repo)).kind).toBe('cherry-pick');
    await ops.skipOperation(repo, 'cherry-pick');
    expect(subjects(repo)[0]).toContain('second.txt');

    await expectKind(ops.cherryPick(repo, second), 'empty');
    expect((await ops.getOperationState(repo)).kind).toBe('cherry-pick');
    await ops.abortOperation(repo);
    expect(await ops.getOperationState(repo)).toEqual({ kind: 'none', conflictedFiles: [] });

    await expectKind(ops.revert(repo, git(repo, 'rev-parse', `${ours}^`)), 'conflict');
    expect((await ops.getOperationState(repo)).kind).toBe('revert');
    await ops.abortOperation(repo, 'revert');

    write(repo, 'a.txt', 'local\n');
    await expectKind(ops.cherryPick(repo, theirs), 'dirty');
  });

  it('continues a series after the user committed a resolution', async () => {
    const { repo, theirs } = initConflict();
    git(repo, 'switch', '-q', 'özellik/giriş');
    const second = commit(repo, 'second.txt');
    git(repo, 'switch', '-q', 'main');
    await expectKind(ops.cherryPick(repo, [theirs, second]), 'conflict');
    commit(repo, 'a.txt', 'resolved\n');
    expect((await ops.getOperationState(repo)).kind).toBe('cherry-pick');
    await ops.continueOperation(repo);
    expect(subjects(repo)[0]).toContain('second.txt');
  });
});

describe('rebase and reset', () => {
  it('rebases, reports progress on conflicts, continues and aborts', async () => {
    const { repo, theirs, ours } = initConflict();
    git(repo, 'switch', '-q', 'özellik/giriş');
    const tip = commit(repo, 'second.txt');
    await expectKind(ops.rebase(repo, 'main', { expectedHead: theirs }), 'changed');
    write(repo, 'a.txt', 'local\n');
    await expectKind(ops.rebase(repo, 'main', { expectedHead: tip }), 'dirty');
    git(repo, 'checkout', '-q', '--', 'a.txt');

    await expectKind(ops.rebase(repo, 'main', { expectedHead: tip }), 'conflict');
    expect(await ops.getOperationState(repo)).toEqual({
      kind: 'rebase',
      conflictedFiles: ['a.txt'],
      progress: { current: 1, total: 2 },
      branch: 'özellik/giriş',
    });
    await ops.abortOperation(repo, 'rebase');
    expect(head(repo)).toBe(tip);

    await expectKind(ops.rebase(repo, ours), 'conflict');
    write(repo, 'a.txt', 'resolved\n');
    git(repo, 'add', 'a.txt');
    await ops.continueOperation(repo);
    expect(branch(repo)).toBe('özellik/giriş');
    expect(git(repo, 'rev-parse', 'HEAD~2')).toBe(ours);

    git(repo, 'switch', '-q', '--detach');
    await expectKind(ops.rebase(repo, 'main'), 'invalid');
  });

  it('sees an operation of a linked worktree only there', async () => {
    const { repo } = initConflict();
    const linked = join(tempDir(), 'bağlı ağaç');
    git(repo, 'worktree', 'add', '-q', linked, 'özellik/giriş');
    await expectKind(ops.rebase(linked, 'main'), 'conflict');
    expect((await ops.getOperationState(linked)).kind).toBe('rebase');
    expect((await ops.getOperationState(repo)).kind).toBe('none');
    await ops.skipOperation(linked);
    expect(head(linked)).toBe(head(repo));
  });

  it('resets in every mode and only from the expected HEAD', async () => {
    const { repo, base } = initRepo();
    const next = commit(repo, 'b.txt');
    await expectKind(ops.resetTo(repo, base, 'hard', base), 'changed');
    expect(head(repo)).toBe(next);

    await ops.resetTo(repo, base, 'soft', next);
    expect(git(repo, 'status', '--porcelain')).toBe('A  b.txt');
    await ops.resetTo(repo, base, 'mixed', base);
    expect(git(repo, 'status', '--porcelain')).toBe('?? b.txt');
    git(repo, 'add', 'b.txt');
    await ops.resetTo(repo, base, 'hard', base);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    await expectKind(ops.resetTo(repo, base, 'keep' as ops.ResetMode, base), 'invalid');
  });

  it('recognises and ends a bisect', async () => {
    const { repo, base } = initRepo();
    ['1', '2', '3'].forEach((name) => commit(repo, name));
    git(repo, 'bisect', 'start', 'HEAD', base);
    expect((await ops.getOperationState(repo)).kind).toBe('bisect');
    await expectKind(ops.continueOperation(repo), 'invalid');
    await ops.skipOperation(repo);
    await ops.abortOperation(repo, 'bisect');
    expect(branch(repo)).toBe('main');
    expect((await ops.getOperationState(repo)).kind).toBe('none');
  });
});

describe('remotes', () => {
  it('lists remotes without credentials', async () => {
    const { repo } = initRepo();
    git(repo, 'remote', 'add', 'web', 'https://user:p@ss@example.com/a.git?private_token=secret');
    git(repo, 'remote', 'add', 'ssh', 'ssh://git:secret@example.com/a.git');
    git(repo, 'remote', 'add', 'scp', 'git@example.com:a/b.git');
    git(repo, 'remote', 'set-url', '--push', 'scp', 'https://token@example.com/b.git');
    expect(await ops.listRemotes(repo)).toEqual([
      { name: 'scp', fetchUrl: 'git@example.com:a/b.git', pushUrl: 'https://example.com/b.git' },
      { name: 'ssh', fetchUrl: 'ssh://git@example.com/a.git', pushUrl: 'ssh://git@example.com/a.git' },
      { name: 'web', fetchUrl: 'https://example.com/a.git', pushUrl: 'https://example.com/a.git' },
    ]);
  });

  it('pushes, tells a non-fast-forward from other failures, and overwrites only with a lease', async () => {
    const { repo, remote, other, base } = initRemote();
    git(repo, 'switch', '-qc', 'özellik/giriş');
    const mine = commit(repo, 'mine.txt');
    await ops.push(repo, { remote: 'origin', branch: 'özellik/giriş', setUpstream: true });
    expect(git(repo, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/özellik/giriş');

    git(other, 'fetch', '-q');
    git(other, 'switch', '-q', 'özellik/giriş');
    const theirs = commit(other, 'theirs.txt');
    git(other, 'push', '-q', 'origin', 'HEAD');

    git(repo, 'reset', '-q', '--hard', base);
    const rewritten = commit(repo, 'rewritten.txt');
    const target = { remote: 'origin', branch: 'özellik/giriş' };
    await expectKind(ops.push(repo, target), 'rejected');
    await expectKind(ops.push(repo, { ...target, forceWithLease: { expectedRemoteSha: mine } }), 'changed');
    await ops.push(repo, { ...target, forceWithLease: { expectedRemoteSha: theirs } });
    expect(git(remote, 'rev-parse', 'refs/heads/özellik/giriş')).toBe(rewritten);

    await ops.push(repo, { ...target, remoteBranch: 'başka' });
    expect(git(remote, 'rev-parse', 'refs/heads/başka')).toBe(rewritten);

    hook(repo, 'pre-push', 'echo tests failed >&2; exit 1');
    const error = await expectKind(ops.push(repo, { ...target, remoteBranch: 'third' }), 'failed');
    expect(error.message).toContain('tests failed');
    await expectKind(ops.push(repo, { ...target, remote }), 'invalid');
    await expectKind(ops.push(repo, { ...target, remote: 'yok' }), 'not-found');
  });

  it('deletes a remote branch only at the expected SHA', async () => {
    const { repo, remote, base, other } = initRemote();
    git(repo, 'push', '-q', 'origin', 'main:özellik/sil');
    git(other, 'fetch', '-q');
    git(other, 'switch', '-q', 'özellik/sil');
    const moved = commit(other, 'moved.txt');
    git(other, 'push', '-q', 'origin', 'HEAD');
    await expectKind(ops.deleteRemoteBranch(repo, 'origin', 'özellik/sil', base), 'changed');
    await ops.deleteRemoteBranch(repo, 'origin', 'özellik/sil', moved);
    expect(git(remote, 'branch', '--format=%(refname:short)')).toBe('main');
    const refused = await expectKind(ops.deleteRemoteBranch(repo, 'origin', 'main', base), 'failed');
    expect(refused.message).toContain('refused');
  });

  it('pulls in every mode', async () => {
    const { repo, other, base } = initRemote();
    const theirs = commit(other, 'theirs.txt');
    git(other, 'push', '-q');
    await ops.pull(repo, { mode: 'ff-only' });
    expect(head(repo)).toBe(theirs);

    git(repo, 'reset', '-q', '--hard', base);
    const mine = commit(repo, 'mine.txt');
    await expectKind(ops.pull(repo, { mode: 'ff-only' }), 'diverged');
    expect(head(repo)).toBe(mine);
    await ops.pull(repo, { mode: 'merge' });
    expect(git(repo, 'rev-parse', 'HEAD^2')).toBe(theirs);
    git(repo, 'reset', '-q', '--hard', mine);
    await ops.pull(repo, { mode: 'rebase' });
    expect(git(repo, 'rev-parse', 'HEAD^')).toBe(theirs);

    git(repo, 'reset', '-q', '--hard', base);
    commit(repo, 'theirs.txt', 'conflict\n');
    await expectKind(ops.pull(repo, { mode: 'rebase' }), 'conflict');
    expect((await ops.getOperationState(repo)).kind).toBe('rebase');
    await ops.abortOperation(repo);

    git(repo, 'switch', '-qc', 'yerel');
    await expectKind(ops.pull(repo, { mode: 'merge' }), 'no-upstream');
    git(repo, 'switch', '-q', '--detach');
    await expectKind(ops.pull(repo, { mode: 'merge' }), 'no-upstream');
  });
});

describe('stash', () => {
  it('saves, lists, applies, pops and drops by SHA', async () => {
    const { repo, base } = initRepo();
    await expectKind(ops.stashPush(repo), 'empty');
    git(repo, 'switch', '-qc', 'dal/şu');
    git(repo, 'config', 'log.date', 'iso');
    write(repo, 'a.txt', 'first\n');
    const first = (await ops.stashPush(repo, { message: 'ilk: değişiklik' })).sha;
    write(repo, 'new.txt', 'new\n');
    await expectKind(ops.stashPush(repo), 'empty');
    const second = (await ops.stashPush(repo, { includeUntracked: true })).sha;
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);

    const list = await ops.listStashes(repo);
    expect(list.map(({ sha, index, baseSha, branch }) => ({ sha, index, baseSha, branch }))).toEqual([
      { sha: second, index: 0, baseSha: base, branch: 'dal/şu' },
      { sha: first, index: 1, baseSha: base, branch: 'dal/şu' },
    ]);
    expect(list[1].message).toBe('ilk: değişiklik');
    expect(list[0].message).toMatch(/^WIP on dal\/şu: /);
    expect(list[0].date).toBeGreaterThan(1_600_000_000);

    await ops.stashApply(repo, first);
    expect(read(repo, 'a.txt')).toBe('first\n');
    git(repo, 'reset', '-q', '--hard');
    await ops.stashPop(repo, first);
    expect(read(repo, 'a.txt')).toBe('first\n');
    expect((await ops.listStashes(repo)).map(({ sha }) => sha)).toEqual([second]);
    await expectKind(ops.stashDrop(repo, first), 'changed');
    await ops.stashDrop(repo, second);
    expect(await ops.listStashes(repo)).toEqual([]);
  });

  it('keeps the stash on conflicts and refuses to overwrite local changes', async () => {
    const { repo } = initRepo();
    write(repo, 'a.txt', 'stashed\n');
    const { sha } = await ops.stashPush(repo);
    write(repo, 'a.txt', 'local\n');
    await expectKind(ops.stashPop(repo, sha), 'dirty');
    commit(repo, 'a.txt', 'committed\n');
    expect((await expectKind(ops.stashPop(repo, sha), 'conflict')).files).toEqual(['a.txt']);
    expect(await ops.listStashes(repo)).toHaveLength(1);
    await expectKind(ops.stashApply(repo, sha), 'in-progress');
    git(repo, 'reset', '-q', '--hard');

    await expectKind(ops.stashBranch(repo, 'main', sha), 'exists');
    await ops.stashBranch(repo, 'stash/dalı', sha);
    expect(branch(repo)).toBe('stash/dalı');
    expect(read(repo, 'a.txt')).toBe('stashed\n');
    expect(await ops.listStashes(repo)).toEqual([]);
  });
});

describe('worktrees', () => {
  it('adds, lists and removes worktrees', async () => {
    const { repo, base, theirs } = initConflict();
    const parent = tempDir();
    const linked = join(parent, 'ağaç bir');
    await ops.addWorktree(repo, { path: linked, ref: 'özellik/giriş' });
    const created = join(parent, 'iki');
    mkdirSync(created);
    await ops.addWorktree(repo, { path: created, ref: base, newBranch: 'yeni/dal' });
    await ops.addWorktree(repo, { path: join(parent, 'uc'), ref: base });
    git(repo, 'worktree', 'lock', '--reason', 'on a usb disk', join(parent, 'uc'));

    const list = await ops.listWorktrees(repo);
    expect(list.map(({ branch, head, isMain, detached }) => ({ branch, head, isMain, detached }))).toEqual(
      expect.arrayContaining([
        { branch: 'main', head: head(repo), isMain: true, detached: false },
        { branch: 'özellik/giriş', head: theirs, isMain: false, detached: false },
        { branch: 'yeni/dal', head: base, isMain: false, detached: false },
        { branch: null, head: base, isMain: false, detached: true },
      ]),
    );
    expect(list.find((entry) => entry.locked)?.lockReason).toBe('on a usb disk');

    await expectKind(ops.removeWorktree(repo, join(parent, 'uc'), { force: true }), 'locked');
    write(linked, 'dirty.txt', 'x');
    await expectKind(ops.removeWorktree(repo, linked), 'dirty');
    await ops.removeWorktree(repo, linked, { force: true });
    await ops.removeWorktree(repo, created);
    expect(await ops.listWorktrees(repo)).toHaveLength(2);
    await expectKind(ops.removeWorktree(repo, linked), 'not-found');
    await expectKind(ops.removeWorktree(repo, repo, { force: true }), 'invalid');
  });

  it('refuses unsafe targets and branches in use', async () => {
    const { repo, base } = initRepo();
    const full = tempDir();
    write(full, 'file', 'x');
    const free = join(tempDir(), 'x');
    await expectKind(ops.addWorktree(repo, { path: full, ref: base }), 'exists');
    await expectKind(ops.addWorktree(repo, { path: join(full, 'file'), ref: base }), 'exists');
    await expectKind(ops.addWorktree(repo, { path: join(repo, '.git', 'x', 'y'), ref: base }), 'invalid');
    await expectKind(ops.addWorktree(repo, { path: 'relative', ref: base }), 'invalid');
    await expectKind(ops.addWorktree(repo, { path: free, ref: 'main' }), 'checked-out');
    await expectKind(ops.addWorktree(repo, { path: free, ref: base, newBranch: 'main' }), 'exists');
    await expectKind(ops.addWorktree(repo, { path: free, ref: base, newBranch: '--force' }), 'invalid');
    expect(existsSync(free)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('lists worktrees with a git that does not know -z', async () => {
    const { repo, base } = initRepo();
    const parent = tempDir();
    git(repo, 'worktree', 'add', '-q', '-b', 'dal/iki', join(parent, 'iki ağaç'), base);
    git(repo, 'worktree', 'add', '-q', '--detach', join(parent, 'line\nbreak'), base);
    const oldGit = join(parent, 'git');
    writeFileSync(oldGit, '#!/bin/sh\nfor arg; do [ "$arg" = -z ] && exit 129; done\nexec git "$@"\n');
    chmodSync(oldGit, 0o755);
    setGitBinary(oldGit);
    try {
      expect((await ops.listWorktrees(repo)).map((entry) => entry.path)).toEqual([repo, join(parent, 'iki ağaç')]);
    } finally {
      setGitBinary(null);
    }
  });

  it('warns when the worktree was created but a hook failed', async () => {
    const { repo, base } = initRepo();
    hook(repo, 'post-checkout', 'echo hook broke >&2; exit 1');
    const path = join(tempDir(), 'x');
    expect((await ops.addWorktree(repo, { path, ref: base })).warning).toContain('hook broke');
    expect(read(path, 'a.txt')).toBe('base\n');
  });
});

it('strips credentials from text of any size without blocking', () => {
  const { stripCredentials } = ops;
  expect(stripCredentials("fatal: 'https://me:pw@example.com/a.git?token=x' and ssh://me:pw@example.com/b")).toBe(
    "fatal: 'https://example.com/a.git' and ssh://me@example.com/b",
  );
  for (const part of ['https://', 'https://a?', 'https://a@', '://a:', 'x://a:b']) {
    const start = Date.now();
    stripCredentials(part.repeat(1_000_000 / part.length));
    expect(Date.now() - start, part).toBeLessThan(2000);
  }
});
