import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LRUCache,
  checkout,
  countCommits,
  createBranch,
  cherryPick,
  fetchAll,
  getCommitFiles,
  getCompareFiles,
  getRefInfos,
  getRefMap,
  getRepoInfo,
  loadCommits,
  merge,
  parseGitLog,
  selectRefs,
  shortRef,
  showFileContent,
} from '../src/gitService';
import type { RefInfo } from '../src/gitService';

const repos: string[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

const initRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-git-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
};

const write = (cwd: string, path: string, content: string | Buffer): void => {
  const full = join(cwd, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
};

const commit = (cwd: string, message: string): string => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
  return git(cwd, 'rev-parse', 'HEAD').trim();
};

const refs = (...entries: Array<[string, RefInfo['kind']]>): RefInfo[] =>
  entries.map(([name, kind]) => ({ name, kind }));

afterEach(() => {
  while (repos.length > 0) {
    rmSync(repos.pop()!, { recursive: true, force: true });
  }
});

describe('parseGitLog', () => {
  const record = (
    sha: string,
    parents: string,
    authorName: string,
    authorEmail: string,
    date: string,
    subject: string,
    body = '',
  ): string => [sha, parents, authorName, authorEmail, date, subject, body].join('\x1f') + '\x1e';

  it('parses sha, parents, author, date, subject, body and refs fields', () => {
    const sha = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    const output = record(
      sha,
      `${parent} ${'c'.repeat(40)}`,
      'Kerem Acar',
      'kerem@example.com',
      '1700000000',
      'feat: cursor trail',
      'First line\x1fSecond line',
    );

    const commits = parseGitLog(output);

    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      sha,
      parents: [parent, 'c'.repeat(40)],
      authorName: 'Kerem Acar',
      authorEmail: 'kerem@example.com',
      date: 1_700_000_000_000,
      subject: 'feat: cursor trail',
      message: 'feat: cursor trail\n\nFirst line\x1fSecond line',
      refs: [],
    });
  });

  it('preserves unit separators in the body and skips malformed records', () => {
    const valid = record('d'.repeat(40), '', 'Ayşe Ünlü', 'a.y@example.com', '1700000100', 'merkezi', 'bir\x1fiki');
    const output =
      valid +
      '\n' +
      record('not-a-sha', '', 'Name', 'email@example.com', '1700000200', 'bad sha') +
      '\n' +
      record('f'.repeat(40), '', 'Name', 'email@example.com', 'not-a-date', 'bad date') +
      '\n' +
      '\n   \n';

    const commits = parseGitLog(output);

    expect(commits).toHaveLength(1);
    expect(commits[0].sha).toBe('d'.repeat(40));
    expect(commits[0].message).toBe('merkezi\n\nbir\x1fiki');
    expect(commits[0].parents).toEqual([]);
  });

  it('skips records without the minimum number of fields', () => {
    const valid = record('d'.repeat(40), '', 'Ayşe Ünlü', 'a.y@example.com', '1700000100', 'merkezi');
    const commits = parseGitLog(`${valid}\nshort\x1frecord\n`);

    expect(commits).toHaveLength(1);
    expect(commits[0].sha).toBe('d'.repeat(40));
  });

  it('accepts abbreviated SHAs, empty authors and missing optional fields', () => {
    const abbreviated = record('1234567', '', '', '', '0', 'only subject');
    const full = record('abcdef1234567890abcdef1234567890abcdef12', '', 'Name <email>', '', '1', 'only subject');
    const commits = parseGitLog(abbreviated + full);

    expect(commits).toHaveLength(2);
    expect(commits[0].sha).toBe('1234567');
    expect(commits[0].authorName).toBe('');
    expect(commits[0].authorEmail).toBe('');
    expect(commits[0].date).toBe(0);
    expect(commits[0].message).toBe('only subject');
    expect(commits[1].authorName).toBe('Name <email>');
  });
});

describe('shortRef / selectRefs / ref maps', () => {
  it('shortens known ref namespaces and hides symbolic remote HEAD', () => {
    expect(shortRef('refs/heads/feature/x')).toBe('feature/x');
    expect(shortRef('refs/remotes/origin/main')).toBe('origin/main');
    expect(shortRef('refs/remotes/origin/HEAD')).toBeNull();
    expect(shortRef('refs/tags/v1.2.3')).toBe('v1.2.3');
    expect(shortRef('refs/notes/commits')).toBeNull();
    expect(shortRef('HEAD')).toBeNull();
  });

  it('selects locals+tags, all refs, or drops remotes based on settings', () => {
    const all = refs(
      ['main', 'local'],
      ['develop', 'local'],
      ['origin/main', 'remote'],
      ['origin/develop', 'remote'],
      ['v1', 'tag'],
      ['v2', 'tag'],
    );

    expect(selectRefs(all, { showRemoteRefs: false, dedupeTrackingRefs: true })).toEqual([
      'main',
      'develop',
      'v1',
      'v2',
    ]);
    expect(selectRefs(all, { showRemoteRefs: true, dedupeTrackingRefs: true })).toEqual([
      'main',
      'develop',
      'v1',
      'v2',
    ]);
    expect(selectRefs(all, { showRemoteRefs: true, dedupeTrackingRefs: false })).toEqual([
      'main',
      'develop',
      'origin/main',
      'origin/develop',
      'v1',
      'v2',
    ]);
    expect(selectRefs([], { showRemoteRefs: true, dedupeTrackingRefs: false })).toEqual([]);
  });

  it('builds a ref map for locals, remotes and peeled annotated tags', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    const base = commit(repo, 'base');
    git(repo, 'branch', 'feature');
    git(repo, 'tag', 'v1.0.0');
    git(repo, 'tag', '-a', 'v2.0.0', '-m', 'annotated');
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
    git(repo, 'update-ref', 'refs/remotes/origin/HEAD', 'refs/heads/main');

    const infos = await getRefInfos(repo);
    const baseRefs = infos.get(base) ?? [];

    expect(baseRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'main', kind: 'local' }),
        expect.objectContaining({ name: 'feature', kind: 'local' }),
        expect.objectContaining({ name: 'v1.0.0', kind: 'tag' }),
        expect.objectContaining({ name: 'v2.0.0', kind: 'tag' }),
      ]),
    );
    expect(baseRefs.some((ref) => ref.name === 'origin/HEAD')).toBe(false);

    const deduped = await getRefMap(repo, { showRemoteRefs: true, dedupeTrackingRefs: true });
    expect(deduped.get(base)).toEqual(expect.arrayContaining(['main', 'feature', 'v1.0.0', 'v2.0.0']));
    expect(deduped.get(base)).not.toContain('origin/main');

    const all = await getRefMap(repo, { showRemoteRefs: true, dedupeTrackingRefs: false });
    expect(all.get(base)).toEqual(expect.arrayContaining(['origin/main']));

    const localsOnly = await getRefMap(repo, { showRemoteRefs: false, dedupeTrackingRefs: false });
    expect(localsOnly.get(base)).toEqual(expect.arrayContaining(['main', 'feature', 'v1.0.0', 'v2.0.0']));
  });
});

describe('pagination and repository info', () => {
  const buildHistory = (repo: string, count: number): string[] => {
    const shas: string[] = [];
    for (let index = 0; index < count; index += 1) {
      write(repo, `f${index}.txt`, `value ${index}\n`);
      shas.push(commit(repo, `commit ${index}`));
    }
    return shas;
  };

  it('pages commits with limit/skip, clamps invalid values and reports the total', async () => {
    const repo = initRepo();
    const shas = buildHistory(repo, 6);

    expect(await countCommits(repo)).toBe(6);

    const first = await loadCommits(repo, 2);
    expect(first).toHaveLength(2);
    expect(first[0].sha).toBe(shas[5]);
    expect(first[1].sha).toBe(shas[4]);

    const second = await loadCommits(repo, 2, 2);
    expect(second.map((commit) => commit.sha)).toEqual([shas[3], shas[2]]);

    expect((await loadCommits(repo, 2, 4)).map((commit) => commit.sha)).toEqual([shas[1], shas[0]]);
    expect(await loadCommits(repo, 2, 100)).toEqual([]);
    expect((await loadCommits(repo, 0)).map((commit) => commit.sha)).toEqual([shas[5]]);
    expect((await loadCommits(repo, -5)).map((commit) => commit.sha)).toEqual([shas[5]]);
  });

  it('reports repo root, branch and HEAD, and fails safely outside a repository', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    const head = commit(repo, 'base');

    const info = await getRepoInfo(repo);
    expect(info).toMatchObject({ headSha: head, branch: 'main', isRepo: true });
    expect(basename(info.repoRoot)).toBe(basename(repo));

    git(repo, 'checkout', '-q', '--detach', head);
    const detached = await getRepoInfo(repo);
    expect(detached.headSha).toBe(head);
    expect(detached.branch).toBeNull();

    const notARepo = mkdtempSync(join(tmpdir(), 'gnl-not-repo-'));
    repos.push(notARepo);
    const missing = await getRepoInfo(notARepo);
    expect(missing.isRepo).toBe(false);
    expect(missing.headSha).toBeNull();
    expect(missing.branch).toBeNull();
  });
});

describe('getCommitFiles', () => {
  it('lists root commit files without a parent and counts additions/deletions', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\ntwo\n');
    write(repo, 'sub/b.txt', 'three\n');
    write(repo, 'empty.txt', '');
    const root = commit(repo, 'root');

    const files = await getCommitFiles(repo, root);

    expect(files).toHaveLength(3);
    expect(files.find((file) => file.path === 'a.txt')).toMatchObject({
      status: 'A',
      additions: 2,
      deletions: 0,
      binary: false,
    });
    expect(files.find((file) => file.path === 'sub/b.txt')).toMatchObject({ status: 'A', additions: 1 });
    expect(files.find((file) => file.path === 'empty.txt')).toMatchObject({ status: 'A', additions: 0 });
    expect(files.every((file) => file.oldPath === undefined)).toBe(true);
  });

  it('reports adds, edits, deletes, binary files and renames for a normal commit', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\ntwo\n');
    write(repo, 'b.txt', 'two\n');
    write(repo, 'c.txt', 'three\n');
    commit(repo, 'base');

    write(repo, 'a.txt', 'one\nchanged\n');
    write(repo, 'd.txt', 'new\n');
    rmSync(join(repo, 'b.txt'));
    git(repo, 'mv', 'c.txt', 'renamed.txt');
    write(repo, 'blob.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]));
    const head = commit(repo, 'changes');

    const files = await getCommitFiles(repo, head);
    const byPath = new Map(files.map((file) => [file.path, file]));

    expect(byPath.get('a.txt')).toMatchObject({ status: 'M', additions: 1, deletions: 1 });
    expect(byPath.get('d.txt')).toMatchObject({ status: 'A', additions: 1, deletions: 0 });
    expect(byPath.get('b.txt')).toMatchObject({ status: 'D', additions: 0, deletions: 1 });
    expect(byPath.get('renamed.txt')).toMatchObject({ status: 'R', oldPath: 'c.txt', additions: 0, deletions: 0 });
    expect(byPath.get('blob.bin')).toMatchObject({ status: 'A', binary: true, additions: 0, deletions: 0 });
  });

  it('uses the first parent for merge commits instead of the combined diff', async () => {
    const repo = initRepo();
    write(repo, 'base.txt', 'base\n');
    const base = commit(repo, 'base');

    git(repo, 'checkout', '-q', '-b', 'feature', base);
    write(repo, 'feature.txt', 'feature\n');
    commit(repo, 'feature work');

    git(repo, 'checkout', '-q', 'main');
    write(repo, 'main.txt', 'main\n');
    const mainHead = commit(repo, 'main work');

    git(repo, 'merge', '--no-ff', '-m', 'merge feature', 'feature');
    const mergeSha = git(repo, 'rev-parse', 'HEAD').trim();
    const files = await getCommitFiles(repo, mergeSha);

    // The first parent already contains main.txt; the merge's first-parent diff is
    // what the merged side brought into mainline, so feature.txt must appear and
    // main.txt must not.
    expect(files.some((file) => file.path === 'feature.txt')).toBe(true);
    expect(files.some((file) => file.path === 'main.txt')).toBe(false);
    expect(mergeSha).not.toBe(mainHead);
  });

  it('rejects invalid commit identifiers before running git', async () => {
    const repo = initRepo();
    await expect(getCommitFiles(repo, 'not-a-sha')).rejects.toThrow('Invalid commit identifier.');
    await expect(getCommitFiles(repo, '')).rejects.toThrow('Invalid commit identifier.');
    await expect(getCommitFiles(repo, '--all')).rejects.toThrow('Invalid commit identifier.');
  });

  it('parses brace-notation renames and rejects unsafe revisions and branch names', async () => {
    const repo = initRepo();
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/old.txt'), 'old\n');
    const base = commit(repo, 'base');
    git(repo, 'mv', 'src/old.txt', 'src/new.txt');
    const head = commit(repo, 'rename brace');

    const files = await getCommitFiles(repo, head);
    const renamed = files.find((file) => file.path === 'src/new.txt');
    expect(renamed).toMatchObject({ status: 'R', oldPath: 'src/old.txt', additions: 0, deletions: 0 });

    await expect(checkout(repo, 'feature..main')).rejects.toThrow('Invalid revision.');
    await expect(checkout(repo, 'main@{1}')).rejects.toThrow('Invalid revision.');
    await expect(checkout(repo, 'main\\x')).rejects.toThrow('Invalid revision.');
    await expect(checkout(repo, 'bad name')).rejects.toThrow('Invalid revision.');
    await expect(createBranch(repo, 'bad~name', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, 'bad@{1}', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, 'bad\\name', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, 'bad.lock', base)).rejects.toThrow('Invalid branch name.');
    expect(head).not.toBe(base);
  });
});

describe('getCompareFiles', () => {
  it('compares add/edit/delete/rename/binary changes and returns empty for identical SHAs', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    write(repo, 'b.txt', 'two\n');
    const base = commit(repo, 'base');

    write(repo, 'c.txt', 'three\n');
    rmSync(join(repo, 'b.txt'));
    git(repo, 'mv', 'a.txt', 'renamed.txt');
    write(repo, 'blob.bin', Buffer.from([0, 1, 2, 3, 255]));
    const head = commit(repo, 'changes');

    const files = await getCompareFiles(repo, base, head);
    const byPath = new Map(files.map((file) => [file.path, file]));

    expect(byPath.get('renamed.txt')).toMatchObject({ status: 'R', oldPath: 'a.txt', additions: 0, deletions: 0 });
    expect(byPath.get('c.txt')).toMatchObject({ status: 'A', additions: 1 });
    expect(byPath.get('b.txt')).toMatchObject({ status: 'D', additions: 0, deletions: 1 });
    expect(byPath.get('blob.bin')).toMatchObject({ status: 'A', binary: true });
    expect(await getCompareFiles(repo, base, base)).toEqual([]);

    await expect(getCompareFiles(repo, 'bad', head)).rejects.toThrow('Invalid commit identifier.');
    await expect(getCompareFiles(repo, base, 'bad')).rejects.toThrow('Invalid commit identifier.');
  });
});

describe('write operations', () => {
  it('checks out branches and rejects unsafe revisions', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'main\n');
    const mainHead = commit(repo, 'main');
    git(repo, 'checkout', '-q', '-b', 'feature', mainHead);
    write(repo, 'a.txt', 'feature\n');
    const featureHead = commit(repo, 'feature');

    git(repo, 'checkout', '-q', 'main');
    expect(await checkout(repo, 'feature')).toBeTypeOf('string');
    expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(featureHead);
    expect(await checkout(repo, 'main')).toBeTypeOf('string');
    expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(mainHead);

    await expect(checkout(repo, '--help')).rejects.toThrow('Invalid revision.');
    await expect(checkout(repo, 'missing-branch')).rejects.toThrow();
  });

  it('creates branches safely and rejects invalid names', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    const base = commit(repo, 'base');

    await createBranch(repo, 'feature/x', base);
    expect(git(repo, 'rev-parse', 'feature/x').trim()).toBe(base);

    await expect(createBranch(repo, '--force', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, 'bad name', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, 'bad..name', base)).rejects.toThrow('Invalid branch name.');
    await expect(createBranch(repo, '.hidden', base)).rejects.toThrow('Invalid branch name.');
  });

  it('merges a branch and cherry-picks a commit with validation', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'base\n');
    const base = commit(repo, 'base');

    git(repo, 'checkout', '-q', '-b', 'feature', base);
    write(repo, 'feature.txt', 'feature\n');
    const featureHead = commit(repo, 'feature change');

    git(repo, 'checkout', '-q', 'main');
    write(repo, 'main.txt', 'main\n');
    commit(repo, 'main change');

    await merge(repo, 'feature');
    const mergeSha = git(repo, 'rev-parse', 'HEAD').trim();
    expect(git(repo, 'rev-list', '--parents', '-n', '1', mergeSha).trim().split(' ')).toHaveLength(3);
    expect(git(repo, 'show', 'HEAD:feature.txt')).toContain('feature');

    git(repo, 'checkout', '-q', '-b', 'cherry', base);
    write(repo, 'cherry-base.txt', 'base marker\n');
    commit(repo, 'cherry base');
    await cherryPick(repo, featureHead);
    const picked = git(repo, 'rev-parse', 'HEAD').trim();
    expect(picked).not.toBe(featureHead);
    expect(git(repo, 'show', 'HEAD:feature.txt')).toContain('feature');

    await expect(merge(repo, '--no-ff')).rejects.toThrow('Invalid revision.');
    await expect(cherryPick(repo, 'bad')).rejects.toThrow('Invalid commit identifier.');
  });

  it('fetches all remotes and rejects an invalid remote', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');
    expect(await fetchAll(repo)).toBe('');

    git(repo, 'remote', 'add', 'origin', '/definitely/not/a/repo');
    await expect(fetchAll(repo)).rejects.toThrow();
  });
});

describe('showFileContent', () => {
  it('reads revisions, returns empty for missing files/revisions and tolerates bad paths', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'one\n');
    write(repo, 'sub/b.txt', 'two\n');
    const base = commit(repo, 'base');
    write(repo, 'a.txt', 'two\n');
    const head = commit(repo, 'change');

    expect(await showFileContent(repo, head, 'a.txt')).toBe('two\n');
    expect(await showFileContent(repo, base, 'a.txt')).toBe('one\n');
    expect(await showFileContent(repo, head, 'sub/b.txt')).toBe('two\n');
    expect(await showFileContent(repo, head, 'missing.txt')).toBe('');
    expect(await showFileContent(repo, '', 'a.txt')).toBe('');
    expect(await showFileContent(repo, 'does-not-exist', 'a.txt')).toBe('');
    expect(base).not.toBe(head);
  });

  it('returns unescaped Turkish/Unicode filenames from getCommitFiles and reads their content', async () => {
    const repo = initRepo();
    write(repo, 'türkçe dosya.txt', 'merhaba dünya\n');
    const head = commit(repo, 'feat: unicode filename');

    const files = await getCommitFiles(repo, head);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('türkçe dosya.txt');
    expect(await showFileContent(repo, head, files[0].path)).toBe('merhaba dünya\n');
  });

  it('handles -z renames with spaces, quotes and Turkish characters in getCommitFiles and getCompareFiles', async () => {
    const repo = initRepo();
    write(repo, "eski 'dosya' adı.txt", 'içerik bir\niçerik iki\n');
    const base = commit(repo, 'base special filename');

    git(repo, 'mv', "eski 'dosya' adı.txt", "yeni 'dosya' adı.txt");
    const head = commit(repo, 'rename special filename');

    const files = await getCommitFiles(repo, head);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      status: 'R',
      oldPath: "eski 'dosya' adı.txt",
      path: "yeni 'dosya' adı.txt",
      additions: 0,
      deletions: 0,
    });

    const compared = await getCompareFiles(repo, base, head);
    expect(compared).toEqual(files);
  });

  it('switches to local branch, remote tracking branch (--track), and detached commit/tag (--detach)', async () => {
    const remote = mkdtempSync(join(tmpdir(), 'gnl-bare-'));
    repos.push(remote);
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = initRepo();
    git(repo, 'remote', 'add', 'origin', remote);

    write(repo, 'a.txt', 'one\n');
    const base = commit(repo, 'base');
    git(repo, 'tag', 'v1.0.0');
    git(repo, 'push', '-q', '-u', 'origin', 'main');

    git(repo, 'checkout', '-q', '-b', 'remote-only', base);
    write(repo, 'r.txt', 'remote\n');
    const remoteSha = commit(repo, 'remote commit');
    git(repo, 'push', '-q', 'origin', 'remote-only');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'branch', '-D', 'remote-only');

    // Local branch switch
    await checkout(repo, 'main');
    expect((await getRepoInfo(repo)).branch).toBe('main');

    // Remote tracking branch switch (--track creates local tracking branch)
    await checkout(repo, 'origin/remote-only');
    expect((await getRepoInfo(repo)).branch).toBe('remote-only');
    expect((await getRepoInfo(repo)).headSha).toBe(remoteSha);

    // Detached commit SHA switch
    await checkout(repo, base);
    const detachedSha = await getRepoInfo(repo);
    expect(detachedSha.branch).toBeNull();
    expect(detachedSha.headSha).toBe(base);

    // Detached tag switch
    await checkout(repo, 'v1.0.0');
    const detachedTag = await getRepoInfo(repo);
    expect(detachedTag.branch).toBeNull();
    expect(detachedTag.headSha).toBe(base);
  });

  it('captures committerDate, tree hash, and applies .mailmap via %aN/%aE', async () => {
    const repo = initRepo();
    write(repo, '.mailmap', 'Canonical Name <canon@example.com> <alias@example.com>\n');
    write(repo, 'a.txt', 'hello\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'mailmap commit', '--author', 'Old Alias <alias@example.com>');

    const loaded = await loadCommits(repo, 10);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].authorName).toBe('Canonical Name');
    expect(loaded[0].authorEmail).toBe('canon@example.com');
    expect(loaded[0].committerDate).toBeGreaterThan(0);
    expect(loaded[0].tree).toMatch(/^[0-9a-f]{40}$/);
  });

  it('ignores inherited GIT_DIR and GIT_WORK_TREE environment variables', async () => {
    const repo = initRepo();
    write(repo, 'a.txt', 'clean\n');
    const head = commit(repo, 'clean commit');

    const prevDir = process.env.GIT_DIR;
    const prevTree = process.env.GIT_WORK_TREE;
    process.env.GIT_DIR = '/nonexistent/git-dir';
    process.env.GIT_WORK_TREE = '/nonexistent/work-tree';
    try {
      const info = await getRepoInfo(repo);
      expect(info.isRepo).toBe(true);
      expect(info.headSha).toBe(head);
    } finally {
      if (prevDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prevDir;
      if (prevTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = prevTree;
    }
  });
});

describe('LRUCache', () => {
  it('evicts the least recently used entry, refreshes on read and clears', () => {
    const cache = new LRUCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);

    cache.clear();
    expect(cache.get('a')).toBeUndefined();
  });

  it('handles a zero-capacity cache and missing keys', () => {
    const cache = new LRUCache<string, number>(0);
    cache.set('a', 1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('missing')).toBeUndefined();
  });
});
