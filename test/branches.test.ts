import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { withIntegration } from '../src/branchIntegration';
import { runDeepScan } from '../src/deepScan';
import { findCleanupCandidates } from '../src/findings';
import { analyzeRepository } from '../src/historyScan';
import { collectRepoSnapshot } from '../src/snapshotCollector';

const dirs: string[] = [];
let clock = 0;

function git(cwd: string, ...args: string[]): string {
  const date = `${clock} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] });
}

function commit(dir: string, message: string, files: Record<string, string> = {}): string {
  clock += 60;
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD').trim();
}

const lines = (changes: Record<number, string> = {}) =>
  Array.from({ length: 20 }, (_, i) => changes[i] ?? `line ${i}`).join('\n') + '\n';

function initRepo(): string {
  clock = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  const dir = mkdtempSync(join(tmpdir(), 'gnl-branches-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'core.autocrlf', 'false');
  commit(dir, 'start', { f: lines(), g: '1\n' });
  return dir;
}

function branch(dir: string, name: string, files: Record<string, string>, from = 'main'): string {
  git(dir, 'switch', '-q', '-c', name, from);
  const sha = commit(dir, `work on ${name}`, files);
  git(dir, 'switch', '-q', from);
  return sha;
}

function squash(dir: string, name: string): string {
  git(dir, 'merge', '-q', '--squash', name);
  return commit(dir, `${name} (#1)`);
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('branches that arrived without a merge', () => {
  const finished = async (dir: string) =>
    findCleanupCandidates(await withIntegration(await collectRepoSnapshot(dir))).map((item) => item.name);

  it('recognizes a squash merge and a rebase after the target moved', async () => {
    const dir = initRepo();
    branch(dir, 'squashed', { f: lines({ 3: 'squashed' }) });
    branch(dir, 'rebased', { new: '1' });
    branch(dir, 'open', { other: '1' });
    commit(dir, 'main moved', { g: '2\n' });
    squash(dir, 'squashed');
    clock += 60;
    git(dir, 'cherry-pick', 'rebased');
    commit(dir, 'main moved again', { h: '1' });
    expect(await finished(dir)).toEqual(['rebased', 'squashed']);
    const { findings } = await analyzeRepository(await collectRepoSnapshot(dir));
    expect(findings.find((finding) => finding.rule === 'content-integrated')?.untrusted.branches).toEqual([
      'rebased',
      'squashed',
    ]);
  });

  it('finds where the work arrived when the same lines were changed again', async () => {
    const dir = initRepo();
    branch(dir, 'topic', { f: lines({ 3: 'topic' }) });
    commit(dir, 'main moved', { g: '2\n' });
    const arrived = squash(dir, 'topic');
    commit(dir, 'same line again', { f: lines({ 3: 'better' }) });
    const { integrated } = await withIntegration(await collectRepoSnapshot(dir));
    expect([...integrated!.values()]).toEqual([{ into: 'default', commit: arrived }]);
    const { findings } = await analyzeRepository(await collectRepoSnapshot(dir));
    expect(findings.find((finding) => finding.rule === 'content-integrated')).toMatchObject({
      conf: 'likely',
      evidence: [{ fact: 'changes_arrived_in', sha: arrived.slice(0, 8) }],
    });
  });

  it('never takes unfinished work for finished', async () => {
    const dir = initRepo();
    branch(dir, 'reverted', { f: lines({ 3: 'reverted' }) });
    squash(dir, 'reverted');
    clock += 60;
    git(dir, 'revert', '--no-edit', 'HEAD');
    branch(dir, 'half', { f: lines({ 9: 'half' }), extra: '1' });
    commit(dir, 'only one of the two files', { f: lines({ 9: 'half' }) });
    branch(dir, 'conflicting', { g: 'branch\n' });
    commit(dir, 'main edits g', { g: 'main\n' });
    git(dir, 'branch', 'nothing', 'main~1');
    git(dir, 'switch', '-q', 'nothing');
    commit(dir, 'try', { try: '1' });
    git(dir, 'rm', '-q', 'try');
    commit(dir, 'undo the try');
    git(dir, 'switch', '-q', 'main');
    expect(await finished(dir)).toEqual([]);
  });

  it('does not select a branch for deletion whose changes may be gone again', async () => {
    const dir = initRepo();
    const reasons = async () =>
      findCleanupCandidates(await withIntegration(await collectRepoSnapshot(dir))).map(({ name, reason }) => [
        name,
        reason,
      ]);
    branch(dir, 'topic', { f: lines({ 3: 'topic' }) });
    commit(dir, 'main moved', { g: '2\n' });
    squash(dir, 'topic');
    expect(await reasons()).toEqual([['topic', 'integrated']]);
    clock += 60;
    git(dir, 'revert', '--no-edit', 'HEAD');
    expect(await reasons()).toEqual([]);
    commit(dir, 'something else instead', { f: lines({ 3: 'instead' }) });
    expect(await reasons()).toEqual([['topic', 'arrived']]);
  });

  it('does not go by an old state of develop when the branch conflicts with main', async () => {
    const dir = initRepo();
    git(dir, 'branch', 'develop');
    branch(dir, 'topic', { f: lines({ 3: 'topic' }) });
    commit(dir, 'main edits the same line', { f: lines({ 3: 'main' }) });
    git(dir, 'switch', '-q', 'develop');
    squash(dir, 'topic');
    clock += 60;
    git(dir, 'revert', '--no-edit', 'HEAD');
    git(dir, 'switch', '-q', 'main');
    expect(await finished(dir)).toEqual([]);
  });

  it('looks at develop too, and leaves everything out when git cannot tell', async () => {
    const dir = initRepo();
    git(dir, 'switch', '-q', '-c', 'develop');
    branch(dir, 'topic', { new: '1' }, 'develop');
    commit(dir, 'develop moved', { g: '2\n' });
    squash(dir, 'topic');
    const snapshot = await collectRepoSnapshot(dir);
    expect((await withIntegration(snapshot, { signal: AbortSignal.abort() })).integrated?.size).toBe(0);
    expect([...(await withIntegration(snapshot)).integrated!.values()]).toEqual([{ into: 'develop' }]);
  });
});

describe('conflicts between branches', () => {
  const scan = async (dir: string) =>
    (await runDeepScan(await collectRepoSnapshot(dir), { includeConflictForecast: true })).findings;

  it('compares with develop where it is in use, but hotfixes with the default branch', async () => {
    const dir = initRepo();
    git(dir, 'switch', '-q', '-c', 'develop');
    branch(dir, 'feat/x', { f: lines({ 3: 'x' }) }, 'develop');
    commit(dir, 'develop edits', { f: lines({ 3: 'develop' }) });
    git(dir, 'switch', '-q', 'main');
    branch(dir, 'hotfix/1', { g: 'hotfix\n' });
    commit(dir, 'main edits', { g: 'main\n' });
    const found = (await scan(dir)).filter((finding) => finding.rule === 'conflict-forecast');
    expect(found.map((finding) => [finding.untrusted, finding.summary]).sort()).toEqual([
      [{ branch: 'feat/x', files: ['f'] }, 'Merging branch into develop would produce conflicts'],
      [{ branch: 'hotfix/1', files: ['g'] }, 'Merging branch into main would produce conflicts'],
    ]);
  });

  it('finds open branches that conflict with each other, also with one on a remote', async () => {
    const dir = initRepo();
    branch(dir, 'mine', { f: lines({ 3: 'mine' }) });
    const theirs = branch(dir, 'theirs', { f: lines({ 3: 'theirs' }) });
    const more = branch(dir, 'more', { f: lines({ 3: 'more' }) });
    git(dir, 'update-ref', 'refs/remotes/origin/theirs', theirs);
    git(dir, 'update-ref', 'refs/remotes/origin/more', more);
    // A copy of a local branch is not somebody else's work.
    git(dir, 'update-ref', 'refs/remotes/origin/mine', git(dir, 'rev-parse', 'mine').trim());
    git(dir, 'branch', '-q', '-D', 'theirs', 'more');
    branch(dir, 'apart', { f: lines({ 15: 'apart' }) });
    branch(dir, 'notes-1', { 'CHANGELOG.md': 'one\n' });
    branch(dir, 'notes-2', { 'CHANGELOG.md': 'two\n' });
    const found = (await scan(dir)).filter((finding) => finding.rule === 'branches-conflict');
    expect(found.map((finding) => [finding.untrusted, finding.summary])).toEqual([
      [
        { branch: 'mine', conflicts_with: ['origin/more', 'origin/theirs'], files: ['f'] },
        'Branch conflicts with 2 other unmerged branches',
      ],
    ]);
    expect(new Set(found.map((finding) => finding.sev))).toEqual(new Set(['info']));
  });

  it('names both branches of a pair when both are yours', async () => {
    const dir = initRepo();
    for (const name of ['one', 'two', 'three']) branch(dir, name, { f: lines({ 3: name }) });
    const found = (await scan(dir)).filter((finding) => finding.rule === 'branches-conflict');
    expect(found.map(({ untrusted }) => [untrusted.branch, [...untrusted.conflicts_with].sort()]).sort()).toEqual([
      ['one', ['three', 'two']],
      ['three', ['one', 'two']],
      ['two', ['one', 'three']],
    ]);
  });

  it('still checks a hotfix against the default branch when it is only on develop', async () => {
    const dir = initRepo();
    git(dir, 'branch', 'develop');
    branch(dir, 'feat/x', { new: '1' });
    branch(dir, 'hotfix/1', { g: 'hotfix\n' });
    commit(dir, 'main edits', { g: 'main\n' });
    git(dir, 'switch', '-q', 'develop');
    commit(dir, 'develop moved', { h: '1' });
    squash(dir, 'hotfix/1');
    const found = (await scan(dir)).filter((finding) => finding.rule === 'conflict-forecast');
    expect(found.map((finding) => finding.untrusted.branch)).toContain('hotfix/1');
  });

  it('says nothing about a branch that already arrived', async () => {
    const dir = initRepo();
    branch(dir, 'done', { f: lines({ 3: 'done' }) });
    squash(dir, 'done');
    commit(dir, 'same line again', { f: lines({ 3: 'better' }) });
    branch(dir, 'open', { f: lines({ 3: 'open' }) });
    const rules = (await scan(dir)).map((finding) => finding.rule);
    expect(rules).not.toContain('conflict-forecast');
    expect(rules).not.toContain('branches-conflict');
  });
});
