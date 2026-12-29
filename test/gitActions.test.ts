import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitAction, RefTarget } from '../src/types';

const ui = vi.hoisted(() => ({
  showWarningMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  showQuickPick: vi.fn(),
  showInputBox: vi.fn(),
  showOpenDialog: vi.fn(),
  executeCommand: vi.fn(),
}));
vi.mock('vscode', () => ({
  window: { ...ui, withProgress: (_options: unknown, task: () => Promise<unknown>) => task() },
  commands: { executeCommand: ui.executeCommand },
  ProgressLocation: { Window: 10 },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));

import { runGitAction, type UndoEntry } from '../src/gitActions';

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-actions-'));
  dirs.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
let clock = 1_700_000_000;
const commit = (cwd: string, file: string, content: string): string => {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', '-A');
  clock += 60;
  const date = `${clock} +0000`;
  execFileSync('git', ['commit', '-qm', `${file} ${content}`], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  return git(cwd, 'rev-parse', 'HEAD');
};
const configure = (cwd: string) => {
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'commit.gpgsign', 'false');
  git(cwd, 'config', 'core.autocrlf', 'false');
};
const initRepo = (): string => {
  const dir = temp();
  git(dir, 'init', '-q', '-b', 'main');
  configure(dir);
  return dir;
};
const local = (repo: string, name: string): RefTarget => ({
  name,
  kind: 'local',
  sha: git(repo, 'rev-parse', `refs/heads/${name}`),
});
const act = (repo: string, action: GitAction, undo: UndoEntry | null = null) =>
  runGitAction(repo, action, undo, () => true);
/** Agree to every dialog by pressing its own button, and record what was shown. */
const agree = () =>
  ui.showWarningMessage.mockImplementation(async (_message: string, _options: unknown, button: string) => button);
const choose = (value: string) =>
  ui.showQuickPick.mockImplementation(async (items: Array<{ value: string }>) => items.find((i) => i.value === value));
const dialogText = (call = 0) => {
  const [message, options] = ui.showWarningMessage.mock.calls[call] as [string, { detail: string }];
  return `${message}\n${options.detail}`;
};

beforeEach(() => Object.values(ui).forEach((mock) => mock.mockReset()));
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('git actions', () => {
  it('names the commits lost by deleting an unmerged branch, and restores it', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    commit(repo, 'b.txt', '1');
    commit(repo, 'b.txt', '2');
    git(repo, 'checkout', '-q', 'main');
    const ref = local(repo, 'topic');

    ui.showWarningMessage.mockResolvedValue(undefined);
    expect(await act(repo, { kind: 'deleteBranch', ref })).toBeNull();
    expect(dialogText()).toContain('2 commits on this branch are not on any other branch');
    expect(dialogText()).toContain(ref.sha.slice(0, 8));
    expect(git(repo, 'branch', '--list', 'topic')).not.toBe('');

    agree();
    const outcome = await act(repo, { kind: 'deleteBranch', ref });
    expect(git(repo, 'branch', '--list', 'topic')).toBe('');
    await act(repo, { kind: 'undo' }, outcome!.undo);
    expect(local(repo, 'topic').sha).toBe(ref.sha);
  });

  it('undoes a reset, and refuses the undo once new commits exist', async () => {
    const repo = initRepo();
    const first = commit(repo, 'a.txt', '1');
    const second = commit(repo, 'a.txt', '2');
    writeFileSync(join(repo, 'a.txt'), 'uncommitted');
    agree();
    choose('hard');
    const outcome = await act(repo, { kind: 'reset', sha: first });
    expect(dialogText()).toContain('Uncommitted changes in 1 file will be lost');
    expect(dialogText()).toContain('1 commit will leave main');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(first);
    await act(repo, { kind: 'undo' }, outcome!.undo);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(second);

    choose('mixed');
    const again = await act(repo, { kind: 'reset', sha: first });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('2');
    const newer = commit(repo, 'c.txt', '1');
    await expect(act(repo, { kind: 'undo' }, again!.undo)).rejects.toThrow();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(newer);
  });

  it('does not lose uncommitted work when undoing a merge', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    commit(repo, 'b.txt', '1');
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'c.txt', '1');
    choose('default');
    const outcome = await act(repo, { kind: 'merge', ref: local(repo, 'topic') });
    const merged = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'b.txt'), 'edited after the merge');
    await expect(act(repo, { kind: 'undo' }, outcome!.undo)).rejects.toThrow();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(merged);
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('edited after the merge');
  });

  it('offers to stash when a checkout would overwrite changes', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    commit(repo, 'a.txt', '2');
    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'a.txt'), 'mine');
    const action: GitAction = { kind: 'checkoutRef', ref: local(repo, 'topic') };

    ui.showWarningMessage.mockResolvedValue(undefined);
    await expect(act(repo, action)).rejects.toThrow();
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('mine');

    agree();
    expect((await act(repo, action))!.warning).toContain('stashed');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('topic');
    expect(git(repo, 'show', 'stash@{0}:a.txt')).toBe('mine');
  });

  it('shows the push destination without credentials and guards force pushes', async () => {
    const remote = temp();
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = initRepo();
    const first = commit(repo, 'a.txt', '1');
    git(repo, 'remote', 'add', 'origin', remote);
    agree();
    await act(repo, { kind: 'push' });
    expect(dialogText()).toContain('origin/main');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');

    const second = commit(repo, 'a.txt', '2');
    await act(repo, { kind: 'push' });
    git(repo, 'reset', '-q', '--hard', first);
    const rewritten = commit(repo, 'a.txt', '3');

    ui.showWarningMessage.mockReset().mockResolvedValueOnce('Push').mockResolvedValueOnce(undefined);
    await expect(act(repo, { kind: 'push' })).rejects.toThrow();
    expect(dialogText(1)).toContain('1 commit that main does not');
    expect(git(remote, 'rev-parse', 'main')).toBe(second);

    agree();
    await act(repo, { kind: 'push' });
    expect(git(remote, 'rev-parse', 'main')).toBe(rewritten);

    // Someone else pushes something we have not fetched: no force push may be offered.
    const other = temp();
    git(other, 'clone', '-q', remote, 'clone');
    const clone = join(other, 'clone');
    configure(clone);
    const theirs = commit(clone, 'theirs.txt', '1');
    git(clone, 'push', '-q', 'origin', 'main');
    commit(repo, 'mine.txt', '1');
    ui.showWarningMessage.mockClear();
    await expect(act(repo, { kind: 'push' })).rejects.toThrow('not fetched');
    expect(ui.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(git(remote, 'rev-parse', 'main')).toBe(theirs);
  });

  it('cleans up finished branches, leaves unmerged ones unticked, and restores them', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    for (const name of ['merged-one', 'merged-two']) git(repo, 'branch', name);
    git(repo, 'checkout', '-q', '-b', 'gone');
    commit(repo, 'gone.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'active', 'main');
    commit(repo, 'active.txt', '1');
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'a.txt', '2');
    git(repo, 'config', 'branch.gone.remote', 'origin');
    git(repo, 'config', 'branch.gone.merge', 'refs/heads/gone');
    git(repo, 'config', 'remote.origin.url', repo);
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');

    agree();
    let offered: Array<{ label: string; picked: boolean }> = [];
    ui.showQuickPick.mockImplementation(async (items: typeof offered) => {
      offered = items;
      return items.filter((item) => item.picked);
    });
    const outcome = await act(repo, { kind: 'cleanupBranches' });
    expect(offered.map(({ label, picked }) => [label, picked])).toEqual([
      ['merged-one', true],
      ['merged-two', true],
      ['gone', false],
    ]);
    const branches = () => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
    expect(branches()).toEqual(['active', 'gone', 'main']);
    await act(repo, { kind: 'undo' }, outcome!.undo);
    expect(branches()).toEqual(['active', 'gone', 'main', 'merged-one', 'merged-two']);
  });

  it('restores annotated tags and dropped stashes unchanged', async () => {
    const repo = initRepo();
    const sha = commit(repo, 'a.txt', '1');
    git(repo, 'tag', '-a', 'v1', '-m', 'release notes');
    const object = git(repo, 'rev-parse', 'refs/tags/v1');
    writeFileSync(join(repo, 'a.txt'), 'stash me');
    git(repo, 'stash', 'push', '-q', '-m', 'wip');
    const stash = git(repo, 'rev-parse', 'refs/stash');
    agree();

    const tag = await act(repo, { kind: 'deleteTag', ref: { name: 'v1', kind: 'tag', sha } });
    expect(git(repo, 'tag', '--list')).toBe('');
    await act(repo, { kind: 'undo' }, tag!.undo);
    expect(git(repo, 'rev-parse', 'refs/tags/v1')).toBe(object);

    const dropped = await act(repo, { kind: 'stashDrop', sha: stash });
    expect(git(repo, 'stash', 'list')).toBe('');
    await act(repo, { kind: 'undo' }, dropped!.undo);
    expect(git(repo, 'rev-parse', 'refs/stash')).toBe(stash);
  });

  it('creates and removes worktrees, and only touches known ones', async () => {
    const repo = initRepo();
    const sha = commit(repo, 'a.txt', '1');
    const parent = temp();
    ui.showInputBox.mockResolvedValue('feature/x');
    ui.showOpenDialog.mockResolvedValue([{ fsPath: parent }]);
    await act(repo, { kind: 'addWorktree', sha });
    const listed = git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice(9));
    expect(listed).toHaveLength(2);
    writeFileSync(join(listed[1], 'untracked.txt'), 'x');

    agree();
    await expect(act(repo, { kind: 'removeWorktree', path: parent })).rejects.toThrow('not a linked worktree');
    await expect(act(repo, { kind: 'removeWorktree', path: listed[0] })).rejects.toThrow('not a linked worktree');
    await act(repo, { kind: 'removeWorktree', path: listed[1] });
    expect(dialogText(1)).toContain('will be lost for good');
    expect(existsSync(listed[1])).toBe(false);
    expect(git(repo, 'branch', '--list', 'feature/x')).not.toBe('');
  });

  it('does nothing when the panel moved on while a dialog was open', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'branch', 'topic');
    agree();
    expect(await runGitAction(repo, { kind: 'deleteBranch', ref: local(repo, 'topic') }, null, () => false)).toBeNull();
    expect(git(repo, 'branch', '--list', 'topic')).not.toBe('');
  });

  it('names untracked files that a hard reset would replace', async () => {
    const repo = initRepo();
    const tracked = commit(repo, 'notes.txt', 'old');
    git(repo, 'rm', '-q', 'notes.txt');
    git(repo, 'commit', '-qm', 'remove notes');
    writeFileSync(join(repo, 'notes.txt'), 'new and never committed');
    writeFileSync(join(repo, 'other.txt'), 'untouched');
    choose('hard');
    ui.showWarningMessage.mockResolvedValue(undefined);
    expect(await act(repo, { kind: 'reset', sha: tracked })).toBeNull();
    expect(dialogText()).toContain('Untracked files will be replaced for good: notes.txt.');
    expect(dialogText()).not.toContain('No uncommitted changes');
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('new and never committed');
  });

  it('works when tags are named like branches', async () => {
    const remote = temp();
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = initRepo();
    const base = commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    const hostile = commit(repo, 'b.txt', '1');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'tag', 'main', base);
    git(repo, 'tag', 'heads/main', hostile);
    git(repo, 'remote', 'add', 'origin', remote);

    const outcome = await act(repo, { kind: 'checkoutRef', ref: local(repo, 'topic') });
    await act(repo, { kind: 'undo' }, outcome!.undo);
    expect(git(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);

    agree();
    await act(repo, { kind: 'push' });
    expect(dialogText()).toContain('Push main to origin/main?');
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(base);
  });

  it('restores the other branches when one of them exists again', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    for (const name of ['x1', 'x2', 'x3']) git(repo, 'branch', name);
    agree();
    ui.showQuickPick.mockImplementation(async (items: unknown[]) => items);
    const outcome = await act(repo, { kind: 'cleanupBranches' });
    git(repo, 'branch', 'x1');
    const restored = await act(repo, { kind: 'undo' }, outcome!.undo);
    expect(restored!.warning).toContain('x1');
    expect(git(repo, 'branch', '--list', 'x*').split('\n')).toHaveLength(3);
  });

  it('warns about commits that only a detached worktree has', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    const tree = join(temp(), 'tree');
    git(repo, 'worktree', 'add', '-q', '--detach', tree);
    const lost = commit(tree, 'b.txt', '1');
    const path = git(tree, 'rev-parse', '--show-toplevel');
    ui.showWarningMessage.mockResolvedValue(undefined);
    await act(repo, { kind: 'removeWorktree', path });
    expect(dialogText()).toContain('1 commit may exist only there');
    expect(dialogText()).toContain(lost.slice(0, 8));
  });

  it('asks which branch to use when a remote branch has a local one, or a branch tracks another name', async () => {
    const remote = temp();
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const main = git(remote, 'rev-parse', 'main');
    git(repo, 'checkout', '-q', '-b', 'topic', '--track', 'origin/main');

    choose('local');
    await act(repo, { kind: 'checkoutRef', ref: { name: 'origin/main', kind: 'remote', sha: main } });
    expect(git(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');

    git(repo, 'checkout', '-q', 'topic');
    const own = commit(repo, 'b.txt', '1');
    agree();
    choose('own');
    await act(repo, { kind: 'push' });
    expect(git(remote, 'rev-parse', 'main')).toBe(main);
    expect(git(remote, 'rev-parse', 'topic')).toBe(own);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'topic@{upstream}')).toBe('origin/topic');
  });

  it('refuses to merge a branch that moved while a dialog was open', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    commit(repo, 'b.txt', '1');
    const seen = local(repo, 'topic');
    commit(repo, 'unseen.txt', '1');
    git(repo, 'checkout', '-q', 'main');
    choose('default');
    await expect(act(repo, { kind: 'merge', ref: seen })).rejects.toThrow('has moved');
    expect(existsSync(join(repo, 'unseen.txt'))).toBe(false);
  });

  it('shows every address a push goes to, and does not offer to abort nothing', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'remote', 'add', 'origin', 'https://user:secret@example.com/a.git');
    git(repo, 'remote', 'set-url', '--add', '--push', 'origin', 'https://example.com/one.git?private_token=secret');
    git(repo, 'remote', 'set-url', '--add', '--push', 'origin', 'https://example.com/two.git');
    ui.showWarningMessage.mockResolvedValue(undefined);
    await act(repo, { kind: 'push' });
    expect(dialogText()).toContain('https://example.com/one.git\nhttps://example.com/two.git');
    expect(dialogText()).not.toContain('secret');
    await expect(act(repo, { kind: 'abortOperation' })).rejects.toThrow('Nothing is in progress');
  });

  it('does not warn about tracked files that change between file and folder', async () => {
    const repo = initRepo();
    const file = commit(repo, 'x', 'file');
    git(repo, 'rm', '-q', 'x');
    mkdirSync(join(repo, 'x'));
    const folder = commit(repo, 'x/y', 'inside');
    choose('hard');
    ui.showWarningMessage.mockResolvedValue(undefined);
    await act(repo, { kind: 'reset', sha: file });
    expect(dialogText()).toContain('No uncommitted changes will be lost.');
    writeFileSync(join(repo, 'x', 'mine'), 'untracked');
    await act(repo, { kind: 'reset', sha: file });
    expect(dialogText(1)).toContain('Untracked files will be replaced for good: x/mine.');

    rmSync(join(repo, 'x', 'mine'));
    git(repo, 'reset', '-q', '--hard', file);
    await act(repo, { kind: 'reset', sha: folder });
    expect(dialogText(2)).toContain('No uncommitted changes will be lost.');
  });

  it('checks out remote branches that no remote owns', async () => {
    const repo = initRepo();
    const sha = commit(repo, 'a.txt', '1');
    git(repo, 'update-ref', 'refs/remotes/svn/trunk', sha);
    await act(repo, { kind: 'checkoutRef', ref: { name: 'svn/trunk', kind: 'remote', sha } });
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('goes straight to a hard reset when only that clears the conflicts', async () => {
    const repo = initRepo();
    commit(repo, 'a.txt', '1');
    git(repo, 'checkout', '-q', '-b', 'topic');
    commit(repo, 'a.txt', 'theirs');
    git(repo, 'checkout', '-q', 'main');
    const head = commit(repo, 'a.txt', 'ours');
    choose('squash');
    await expect(act(repo, { kind: 'merge', ref: local(repo, 'topic') })).rejects.toThrow();
    ui.showQuickPick.mockReset();
    agree();
    await act(repo, { kind: 'reset', sha: head });
    expect(ui.showQuickPick).not.toHaveBeenCalled();
    expect(dialogText()).not.toContain('will leave');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});
