import { lstat } from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { withIntegration } from './branchIntegration';
import { findCleanupCandidates, integrationTarget } from './findings';
import * as ops from './gitOps';
import { GitOpError, type OpResult } from './gitOps';
import { runGit } from './gitRunner';
import { getWorkingTreeStatus } from './repoStatus';
import { collectRepoSnapshot } from './snapshotCollector';
import type { GitAction, RefTarget } from './types';

/** Reverses one finished action. `run` fails instead of guessing when the repository has moved on. */
export interface UndoEntry {
  label: string;
  run: () => Promise<OpResult>;
}

/** An action the user has agreed to and that is ready to run. */
interface Plan {
  progress: string;
  success: string;
  run: () => Promise<OpResult>;
  /** Built after the run; null when the action cannot be reversed. */
  undo?: () => Promise<UndoEntry | null>;
}

export interface ActionOutcome {
  message: string;
  warning?: string;
  undo: UndoEntry | null;
}

const short = (sha: string) => sha.slice(0, 8);
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** Output of `rev-list --count`, which is empty when git could not tell. */
const countText = (count: string) => (count ? plural(Number(count), 'commit') : 'An unknown number of commits');

/** Names come from the repository; keep control and direction characters out of dialogs. */
function label(value: string, max = 120): string {
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0]/gu, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const pushUrls = (remote: ops.RemoteInfo | undefined): string =>
  (remote?.pushUrl ?? '')
    .split('\n')
    .map((url) => label(url, 300))
    .join('\n');

async function confirm(message: string, detail: string, button: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button;
}

async function pick<T extends string>(
  title: string,
  items: Array<{ label: string; detail: string; value: T }>,
): Promise<T | undefined> {
  return (await vscode.window.showQuickPick(items, { title, ignoreFocusOut: true }))?.value;
}

async function askName(title: string, value: string): Promise<string | undefined> {
  const name = await vscode.window.showInputBox({ title, value, ignoreFocusOut: true });
  return name?.trim() || undefined;
}

const read = async (repo: string, args: string[]): Promise<string> => (await runGit('read', repo, args)).trim();
const readOr = (repo: string, args: string[], fallback: string) => read(repo, args).catch(() => fallback);

async function readHead(repo: string): Promise<{ sha: string; branch: string | null }> {
  const [sha, branch] = await Promise.all([
    readOr(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], ''),
    // Not --short: it returns `heads/main` when a tag is called `main` too.
    readOr(repo, ['symbolic-ref', '--quiet', 'HEAD'], ''),
  ]);
  return { sha, branch: branch.replace(/^refs\/heads\//, '') || null };
}

/** Commits that no branch, remote branch or tag would reach any more once `branch` is gone. Null when unknown. */
async function countOnlyOn(repo: string, branch: string): Promise<number | null> {
  const args = ['rev-list', '--count', `refs/heads/${branch}`, '--not', `--exclude=${branch}`];
  const count = await readOr(repo, [...args, '--branches', '--remotes', '--tags', '--'], '');
  return count ? Number(count) : null;
}

/** Stops when a ref no longer points to the commit that the user saw. */
async function requireUnmoved(repo: string, ref: RefTarget): Promise<void> {
  const sha = await readOr(repo, ['rev-parse', '--verify', '--quiet', `${fullName(ref)}^{commit}`], '');
  if (!sha) throw new GitOpError('not-found', `"${label(ref.name)}" does not exist.`);
  if (sha !== ref.sha) {
    throw new GitOpError('changed', `"${label(ref.name)}" has moved since you last saw it. Refresh and try again.`);
  }
}

function splitRemoteRef(name: string, remotes: string[]): { remote: string; branch: string } {
  const remote = remotes.filter((item) => name.startsWith(`${item}/`)).sort((a, b) => b.length - a.length)[0];
  if (!remote) throw new GitOpError('not-found', `No remote matches "${name}".`);
  return { remote, branch: name.slice(remote.length + 1) };
}

async function chooseRemote(repo: string, branch: string | null): Promise<ops.RemoteInfo | undefined> {
  const remotes = await ops.listRemotes(repo);
  if (remotes.length === 0) throw new GitOpError('not-found', 'This repository has no remote.');
  if (remotes.length === 1) return remotes[0];
  if (branch) {
    const configured = await readOr(repo, ['config', '--get', `branch.${branch}.remote`], '');
    const match = remotes.find((item) => item.name === configured);
    if (match) return match;
  }
  const name = await pick(
    'Choose a remote',
    remotes.map((item) => ({ label: item.name, detail: pushUrls(item).replace(/\n/g, ', '), value: item.name })),
  );
  return remotes.find((item) => item.name === name);
}

/** Undo for anything that moved the current branch. */
function headUndo(
  repo: string,
  before: { sha: string; branch: string | null },
  what: string,
  mode: 'soft' | 'mixed' | 'keep' = 'keep',
): () => Promise<UndoEntry | null> {
  return async () => {
    const after = await readHead(repo);
    if (!before.branch || after.branch !== before.branch || after.sha === before.sha || !before.sha) return null;
    const target = { branch: before.branch, sha: before.sha, expectedHead: after.sha, mode };
    return { label: `Undo ${what}`, run: () => ops.restoreHead(repo, target) };
  };
}

const restoreBranchUndo =
  (repo: string, ref: { name: string; sha: string }, upstream: string) => async (): Promise<UndoEntry> => ({
    label: `Undo delete ${label(ref.name)}`,
    run: async () => {
      const result = await ops.createBranch(repo, ref.name, ref.sha);
      // The upstream may be gone, which is no reason to fail the restore.
      if (upstream) await ops.setUpstream(repo, ref.name, upstream).catch(() => undefined);
      return result;
    },
  });

const readUpstream = (repo: string, branch: string) =>
  readOr(repo, ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`], '');

async function planCheckout(repo: string, target: string, name: string): Promise<Plan> {
  const before = await readHead(repo);
  let stashed = false;
  return {
    progress: `Checking out ${name}`,
    success: `Checked out ${name}`,
    run: async () => {
      try {
        return await ops.checkout(repo, target);
      } catch (error) {
        if (!(error instanceof GitOpError) || error.kind !== 'dirty') throw error;
        const button = 'Stash and check out';
        const agreed = await confirm(
          `Your uncommitted changes conflict with ${name}.`,
          'They can be stashed first. The stash stays in the graph so that you can apply it later.',
          button,
        );
        if (!agreed) throw error;
        await ops.stashPush(repo, { message: `Before checking out ${name}`, includeUntracked: true });
        stashed = true;
        const note = 'Your changes were stashed.';
        try {
          const result = await ops.checkout(repo, target);
          return { ...result, warning: result.warning ? `${note} ${result.warning}` : note };
        } catch (failure) {
          const reason = failure instanceof Error ? failure.message : String(failure);
          throw new GitOpError('failed', `${note} The checkout failed: ${reason}`);
        }
      }
    },
    undo: async () => {
      const back = before.branch ? `refs/heads/${before.branch}` : before.sha;
      const after = await readHead(repo);
      if (!back || stashed || (after.branch === before.branch && after.sha === before.sha)) return null;
      return {
        label: `Go back to ${before.branch ? label(before.branch) : short(before.sha)}`,
        run: () => ops.checkout(repo, back),
      };
    },
  };
}

async function planMerge(repo: string, ref: RefTarget): Promise<Plan | null> {
  const before = await readHead(repo);
  const name = label(ref.name);
  const into = before.branch ? label(before.branch) : 'the detached HEAD';
  const mode = await pick<ops.MergeMode>(`Merge ${name} into ${into}`, [
    { label: 'Merge', detail: 'Fast-forward when possible, otherwise create a merge commit', value: 'default' },
    { label: 'Always create a merge commit', detail: '--no-ff', value: 'no-ff' },
    { label: 'Fast-forward only', detail: 'Fail when a merge commit would be needed', value: 'ff-only' },
    { label: 'Squash', detail: 'Stage the combined changes without committing', value: 'squash' },
  ]);
  if (!mode) return null;
  return {
    progress: `Merging ${name}`,
    success: mode === 'squash' ? `Staged the changes of ${name}` : `Merged ${name} into ${into}`,
    run: async () => {
      await requireUnmoved(repo, ref);
      return ops.merge(repo, fullName(ref), { mode });
    },
    undo: headUndo(repo, before, `merge of ${name}`),
  };
}

const fullName = (ref: RefTarget) =>
  `refs/${ref.kind === 'local' ? 'heads' : ref.kind === 'remote' ? 'remotes' : 'tags'}/${ref.name}`;

async function planDeleteBranch(repo: string, ref: RefTarget): Promise<Plan | null> {
  const name = label(ref.name);
  const upstream = await readUpstream(repo, ref.name);
  const lost = await countOnlyOn(repo, ref.name);
  const recover = `To recover, create a branch at ${short(ref.sha)}.`;
  let detail = `Its commits stay reachable from other branches. Last commit: ${short(ref.sha)}.`;
  if (lost === null) detail = `Could not check whether its commits are on another branch. ${recover}`;
  else if (lost > 0) {
    const verb = lost === 1 ? 'is' : 'are';
    detail = `${plural(lost, 'commit')} on this branch ${verb} not on any other branch or tag and would leave the graph. ${recover}`;
  }
  const button = lost ? `Delete and drop ${plural(lost, 'commit')}` : 'Delete branch';
  if (!(await confirm(`Delete branch ${name}?`, detail, button))) return null;
  return {
    progress: `Deleting ${name}`,
    success: `Deleted ${name} (was ${short(ref.sha)})`,
    run: () => ops.deleteBranch(repo, ref.name, ref.sha, { force: true }),
    undo: restoreBranchUndo(repo, ref, upstream),
  };
}

async function planPush(repo: string, ref: RefTarget | undefined): Promise<Plan | null> {
  const branch = ref?.name ?? (await readHead(repo)).branch;
  if (!branch) throw new GitOpError('invalid', 'Check out a branch before pushing.');
  const upstream = await readUpstream(repo, branch);
  const remote = await chooseRemote(repo, branch);
  if (!remote) return null;
  const prefix = `refs/remotes/${remote.name}/`;
  const tracked = upstream.startsWith(prefix) ? upstream.slice(prefix.length) : branch;
  const name = label(branch);
  let remoteBranch = tracked;
  if (tracked !== branch) {
    const choice = await pick(`${name} tracks ${label(remote.name)}/${label(tracked)}`, [
      { label: `Push to ${label(remote.name)}/${name}`, detail: 'And track it from now on', value: 'own' },
      {
        label: `Push to ${label(remote.name)}/${label(tracked)}`,
        detail: 'The branch it tracks now',
        value: 'tracked',
      },
    ]);
    if (!choice) return null;
    if (choice === 'own') remoteBranch = branch;
  }
  const track = !upstream.startsWith(prefix) || remoteBranch !== tracked;
  const place = `${label(remote.name)}/${label(remoteBranch)}`;
  const agreed = await confirm(
    `Push ${name} to ${place}?`,
    `${pushUrls(remote)}${track ? `\n${name} will track ${place}.` : ''}`,
    'Push',
  );
  if (!agreed) return null;
  const options = { remote: remote.name, branch, remoteBranch, setUpstream: track };
  return {
    progress: `Pushing ${name}`,
    success: `Pushed ${name} to ${place}`,
    run: async () => {
      try {
        return await ops.push(repo, options);
      } catch (error) {
        if (!(error instanceof GitOpError) || error.kind !== 'rejected') throw error;
        const seen = await readOr(repo, ['rev-parse', '--verify', '--quiet', `${prefix}${remoteBranch}`], '');
        if (!seen) throw error;
        const overwritten = Number(
          await readOr(repo, ['rev-list', '--count', `refs/heads/${branch}..${seen}`, '--'], '0'),
        );
        // Without fetched commits to show, the user cannot know what a force push would remove.
        if (overwritten === 0) {
          throw new GitOpError('rejected', `${place} has commits you have not fetched. Fetch or pull first.`);
        }
        const button = 'Force push';
        const force = await confirm(
          `${place} has ${plural(overwritten, 'commit')} that ${name} does not.`,
          `Pull to keep them. A force push removes them from ${place} for everyone. It stops if anyone has pushed since your last fetch. Current remote commit: ${short(seen)}.`,
          button,
        );
        if (!force) throw error;
        return ops.push(repo, { ...options, forceWithLease: { expectedRemoteSha: seen } });
      }
    },
  };
}

async function planPull(repo: string): Promise<Plan> {
  const before = await readHead(repo);
  return {
    progress: 'Pulling',
    success: 'Pulled',
    run: async () => {
      try {
        return await ops.pull(repo, { mode: 'ff-only' });
      } catch (error) {
        if (!(error instanceof GitOpError) || error.kind !== 'diverged') throw error;
        const mode = await pick<ops.PullMode>('Your branch and its upstream both have new commits', [
          { label: 'Rebase', detail: 'Replay your commits on top of the upstream', value: 'rebase' },
          { label: 'Merge', detail: 'Create a merge commit', value: 'merge' },
        ]);
        if (!mode) throw error;
        return ops.pull(repo, { mode });
      }
    },
    undo: headUndo(repo, before, 'pull'),
  };
}

/** Files git does not track that a hard reset would replace, because the target commit has something at their path. */
async function untrackedInTheWay(repo: string, sha: string): Promise<string[]> {
  const args = ['diff-index', '--cached', '--name-only', '--no-renames', '--diff-filter=D', '-z', sha, '--'];
  const paths = (await runGit('read', repo, args)).split('\0').filter(Boolean);
  const blockers = new Set<string>();
  for (const file of paths) {
    let at = file;
    while (at !== '.') {
      try {
        await lstat(path.join(repo, at));
        blockers.add(at);
        break;
      } catch (error) {
        // Where the commit has a folder there may be a file, so look one level up.
        if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') break;
        at = path.posix.dirname(at);
      }
    }
  }
  // Tracked files count as uncommitted changes when they were edited, so only the rest matters here.
  const found: string[] = [];
  const list = [...blockers];
  for (let i = 0; i < list.length; i += 200) {
    const args = ['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...list.slice(i, i + 200)];
    found.push(...(await runGit('read', repo, args)).split('\0').filter(Boolean));
  }
  return found;
}

async function planReset(repo: string, sha: string): Promise<Plan | null> {
  const before = await readHead(repo);
  const name = before.branch ? label(before.branch) : 'HEAD';
  const { kind, conflictedFiles } = await ops.getOperationState(repo);
  // Conflicts of a squash merge or a stash: a hard reset is the only one that gets rid of them.
  const conflictsOnly = kind === 'none' && conflictedFiles.length > 0;
  const mode = conflictsOnly
    ? 'hard'
    : await pick<ops.ResetMode>(`Reset ${name} to ${short(sha)}`, [
        { label: 'Mixed', detail: 'Keep changes in the working tree, unstaged', value: 'mixed' },
        { label: 'Soft', detail: 'Keep changes staged', value: 'soft' },
        { label: 'Hard', detail: 'Discard all uncommitted changes', value: 'hard' },
      ]);
  if (!mode) return null;
  if (mode === 'hard') {
    const [status, dropped, overwritten] = await Promise.all([
      getWorkingTreeStatus(repo, { limit: Infinity }),
      readOr(repo, ['rev-list', '--count', `${sha}..${before.sha}`, '--'], ''),
      untrackedInTheWay(repo, sha),
    ]);
    const files = new Set(
      [status.staged, status.unstaged, status.conflicted].flatMap((group) => group.files.map((file) => file.path)),
    ).size;
    const names = overwritten.slice(0, 5).map((file) => label(file));
    if (overwritten.length > names.length) names.push(`and ${overwritten.length - names.length} more`);
    const detail = [
      ...(files > 0 ? [`Uncommitted changes in ${plural(files, 'file')} will be lost for good.`] : []),
      ...(names.length > 0 ? [`Untracked files will be replaced for good: ${names.join(', ')}.`] : []),
      ...(files + names.length === 0 ? ['No uncommitted changes will be lost.'] : []),
      ...(dropped === '0'
        ? []
        : [`${countText(dropped)} will leave ${name}. To get back, reset to ${short(before.sha)}.`]),
    ].join('\n');
    if (!(await confirm(`Hard reset ${name} to ${short(sha)}?`, detail, 'Hard reset'))) return null;
  }
  return {
    progress: `Resetting ${name}`,
    success: `Reset ${name} to ${short(sha)}`,
    run: () => ops.resetTo(repo, sha, mode, before.sha),
    undo: headUndo(repo, before, mode === 'hard' ? 'reset (commits only)' : 'reset', mode === 'hard' ? 'keep' : mode),
  };
}

async function planRebase(repo: string, ref: RefTarget): Promise<Plan | null> {
  const before = await readHead(repo);
  if (!before.branch) throw new GitOpError('invalid', 'Check out a branch before rebasing.');
  const branch = label(before.branch);
  const onto = label(ref.name);
  const [count, published] = await Promise.all([
    readOr(repo, ['rev-list', '--count', '--no-merges', `${ref.sha}..${before.sha}`, '--'], ''),
    readOr(repo, ['for-each-ref', '--count=1', '--contains', before.sha, 'refs/remotes'], ''),
  ]);
  const detail = [
    `${countText(count)} will be rewritten.`,
    published ? `${branch} is already on a remote, so you would need to force push afterwards.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  if (!(await confirm(`Rebase ${branch} onto ${onto}?`, detail, 'Rebase'))) return null;
  return {
    progress: `Rebasing ${branch}`,
    success: `Rebased ${branch} onto ${onto}`,
    run: async () => {
      await requireUnmoved(repo, ref);
      return ops.rebase(repo, fullName(ref), { expectedHead: before.sha });
    },
    undo: headUndo(repo, before, `rebase of ${branch}`),
  };
}

async function planCleanup(repo: string): Promise<Plan | null> {
  const snapshot = await withIntegration(await collectRepoSnapshot(repo));
  const candidates = findCleanupCandidates(snapshot);
  if (candidates.length === 0) {
    void vscode.window.showInformationMessage('No merged or gone branches to clean up.');
    return null;
  }
  const target = label(integrationTarget(snapshot));
  const reasons = {
    merged: `Merged into ${target}`,
    integrated: `Squash-merged or rebased: the same content is on ${target}`,
    arrived: `Check first. Its changes were on ${target}, but the same lines changed again or were removed since`,
    gone: 'Not merged. Its upstream branch was deleted',
  };
  const chosen = await vscode.window.showQuickPick(
    candidates.map((item) => ({
      label: label(item.name),
      description: short(item.sha),
      detail: reasons[item.reason],
      picked: item.reason === 'merged' || item.reason === 'integrated',
      item,
    })),
    { title: 'Delete local branches', canPickMany: true, ignoreFocusOut: true },
  );
  if (!chosen?.length) return null;
  const branches = chosen.map((entry) => entry.item);
  const unmerged = branches.filter((item) => item.reason === 'gone').length;
  const changed = branches.filter((item) => item.reason === 'arrived').length;
  const agreed = await confirm(
    `Delete ${branches.length} local ${branches.length === 1 ? 'branch' : 'branches'}?`,
    [
      ...(unmerged > 0 ? [`${unmerged} of them ${unmerged === 1 ? 'is' : 'are'} not merged.`] : []),
      ...(changed > 0 ? [`For ${changed} of them it is not certain that ${target} still has the changes.`] : []),
      'Remote branches are not touched.',
    ].join(' '),
    'Delete',
  );
  if (!agreed) return null;
  const upstreams = new Map<string, string>();
  for (const item of branches) upstreams.set(item.name, await readUpstream(repo, item.name));
  const deleted: typeof branches = [];
  return {
    progress: 'Deleting branches',
    success: 'Branches deleted',
    run: async () => {
      const failed: string[] = [];
      for (const item of branches) {
        try {
          await ops.deleteBranch(repo, item.name, item.sha, { force: true });
          deleted.push(item);
        } catch (error) {
          failed.push(`${label(item.name)}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (deleted.length === 0) throw new GitOpError('failed', failed.join('\n'));
      return {
        output: '',
        ...(failed.length > 0 ? { warning: `Deleted ${deleted.length}. Not deleted: ${failed.join('; ')}` } : {}),
      };
    },
    undo: async () => ({
      label: `Restore ${plural(deleted.length, 'branch').replace('branchs', 'branches')}`,
      run: async () => {
        const failed: string[] = [];
        for (const item of deleted.splice(0)) {
          try {
            const undo = await restoreBranchUndo(repo, item, upstreams.get(item.name) ?? '')();
            await undo.run();
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            failed.push(`${label(item.name)} (was ${short(item.sha)}): ${reason}`);
          }
        }
        return { output: '', ...(failed.length > 0 ? { warning: `Not restored: ${failed.join('; ')}` } : {}) };
      },
    }),
  };
}

async function planWorktree(repo: string, sha: string): Promise<Plan | null> {
  const name = await askName(`New branch for a worktree at ${short(sha)}`, '');
  if (!name) return null;
  const parent = await vscode.window.showOpenDialog({
    title: 'Choose the folder that will contain the worktree',
    openLabel: 'Create worktree here',
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: vscode.Uri.file(path.dirname(repo)),
  });
  if (!parent?.[0]) return null;
  const target = path.join(parent[0].fsPath, `${path.basename(repo)}-${name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}`);
  return {
    progress: 'Creating worktree',
    success: `Created a worktree in ${target}`,
    run: () => ops.addWorktree(repo, { path: target, ref: sha, newBranch: name }),
  };
}

async function planRemoveWorktree(repo: string, target: string): Promise<Plan | null> {
  const known = (await ops.listWorktrees(repo)).find((item) => item.path === target);
  if (!known || known.isMain) throw new GitOpError('not-found', 'That is not a linked worktree of this repository.');
  let kept = '';
  if (known.branch) kept = `Branch ${label(known.branch)} is kept.`;
  else if (known.head) {
    const count = await readOr(
      repo,
      ['rev-list', '--count', known.head, '--not', 'HEAD', '--branches', '--remotes', '--tags', '--'],
      '',
    );
    if (count !== '0') {
      const what = count ? plural(Number(count), 'commit') : 'Some commits';
      kept = `${what} may exist only there. To recover, create a branch at ${short(known.head)}.`;
    }
  }
  const agreed = await confirm(
    `Remove the worktree ${label(target)}?`,
    `The folder is deleted with everything in it, including ignored files such as .env. ${kept}`.trim(),
    'Remove worktree',
  );
  if (!agreed) return null;
  return {
    progress: 'Removing worktree',
    success: 'Worktree removed',
    run: async () => {
      try {
        return await ops.removeWorktree(repo, target);
      } catch (error) {
        if (!(error instanceof GitOpError) || error.kind !== 'dirty') throw error;
        const force = await confirm(
          'This worktree has uncommitted changes.',
          `Modified and untracked files in ${target} will be lost for good.`,
          'Discard changes and remove',
        );
        if (!force) throw error;
        return ops.removeWorktree(repo, target, { force: true });
      }
    },
  };
}

async function planStash(repo: string, action: Extract<GitAction, { sha: string }>): Promise<Plan | null> {
  const stash = (await ops.listStashes(repo)).find((item) => item.sha === action.sha);
  if (!stash) throw new GitOpError('not-found', 'That stash no longer exists.');
  const name = label(stash.message) || `stash ${stash.index}`;
  switch (action.kind) {
    case 'stashApply':
      return { progress: 'Applying stash', success: 'Stash applied', run: () => ops.stashApply(repo, stash.sha) };
    case 'stashPop':
      return { progress: 'Popping stash', success: 'Stash popped', run: () => ops.stashPop(repo, stash.sha) };
    case 'stashDrop':
      if (!(await confirm(`Drop the stash "${name}"?`, 'Its changes are removed from the stash list.', 'Drop stash'))) {
        return null;
      }
      return {
        progress: 'Dropping stash',
        success: 'Stash dropped',
        run: () => ops.stashDrop(repo, stash.sha),
        undo: async () => ({
          label: 'Undo drop stash',
          run: () => ops.restoreStash(repo, stash.sha, stash.message),
        }),
      };
    default: {
      const branch = await askName(`New branch from the stash "${name}"`, '');
      if (!branch) return null;
      return {
        progress: 'Creating branch from stash',
        success: `Created ${label(branch)} from the stash`,
        run: () => ops.stashBranch(repo, branch, stash.sha),
      };
    }
  }
}

async function planOperation(repo: string, step: 'continue' | 'skip' | 'abort'): Promise<Plan | null> {
  const { kind } = await ops.getOperationState(repo);
  if (kind === 'none') throw new GitOpError('changed', 'Nothing is in progress any more.');
  if (step === 'continue') {
    return { progress: 'Continuing', success: 'Done', run: () => ops.continueOperation(repo, kind) };
  }
  if (step === 'skip') return { progress: 'Skipping', success: 'Skipped', run: () => ops.skipOperation(repo, kind) };
  if (!(await confirm(`Abort the ${kind}?`, 'Conflict resolutions made so far are lost.', 'Abort'))) return null;
  return { progress: 'Aborting', success: `Aborted the ${kind}`, run: () => ops.abortOperation(repo, kind) };
}

async function planAction(repo: string, action: GitAction): Promise<Plan | null> {
  switch (action.kind) {
    case 'checkoutRef': {
      if (action.ref.kind === 'remote') {
        const names = (await ops.listRemotes(repo)).map((item) => item.name);
        // git-svn and others create remote branches without a remote.
        const known = names.some((name) => action.ref.name.startsWith(`${name}/`));
        const branch = known ? splitRemoteRef(action.ref.name, names).branch : '';
        if (branch && (await readOr(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], ''))) {
          const choice = await pick(`You already have a local ${label(branch)}`, [
            { label: `Check out ${label(branch)}`, detail: 'Your local branch', value: 'local' },
            { label: `Check out ${label(action.ref.name)}`, detail: 'Detached: not on any branch', value: 'remote' },
          ]);
          if (!choice) return null;
          if (choice === 'local') return planCheckout(repo, `refs/heads/${branch}`, label(branch));
        }
      }
      return planCheckout(repo, fullName(action.ref), label(action.ref.name));
    }
    case 'checkoutCommit':
      return planCheckout(repo, action.sha, short(action.sha));
    case 'merge':
      return planMerge(repo, action.ref);
    case 'rebaseOnto':
      return planRebase(repo, action.ref);
    case 'createBranch': {
      const name = await askName(`New branch at ${short(action.sha)}`, '');
      if (!name) return null;
      const next = await pick(`Create ${label(name)}`, [
        { label: 'Create and check out', detail: 'Switch to the new branch', value: 'checkout' },
        { label: 'Create only', detail: 'Stay on the current branch', value: 'stay' },
      ]);
      if (!next) return null;
      return {
        progress: 'Creating branch',
        success: `Created ${label(name)}`,
        run: () => ops.createBranch(repo, name, action.sha, { checkout: next === 'checkout' }),
        undo: async () =>
          next === 'checkout'
            ? null
            : {
                label: `Undo create ${label(name)}`,
                run: () => ops.deleteBranch(repo, name, action.sha, { force: true }),
              },
      };
    }
    case 'renameBranch': {
      const { ref } = action;
      const name = await askName(`Rename ${label(ref.name)}`, ref.name);
      if (!name || name === ref.name) return null;
      return {
        progress: 'Renaming branch',
        success: `Renamed to ${label(name)}`,
        run: () => ops.renameBranch(repo, ref.name, name, ref.sha),
        undo: async () => ({
          label: `Undo rename of ${label(ref.name)}`,
          run: () => ops.renameBranch(repo, name, ref.name, ref.sha),
        }),
      };
    }
    case 'deleteBranch':
      return planDeleteBranch(repo, action.ref);
    case 'deleteRemoteBranch': {
      const remotes = await ops.listRemotes(repo);
      const { remote, branch } = splitRemoteRef(
        action.ref.name,
        remotes.map((item) => item.name),
      );
      const url = pushUrls(remotes.find((item) => item.name === remote));
      const agreed = await confirm(
        `Delete ${label(branch)} from ${label(remote)}?`,
        `${url}\nThis removes the branch for everyone. Its last commit is ${short(action.ref.sha)}.`,
        'Delete remote branch',
      );
      if (!agreed) return null;
      return {
        progress: 'Deleting remote branch',
        success: `Deleted ${label(action.ref.name)} (was ${short(action.ref.sha)})`,
        run: () => ops.deleteRemoteBranch(repo, remote, branch, action.ref.sha),
      };
    }
    case 'createTag': {
      const name = await askName(`New tag at ${short(action.sha)}`, '');
      if (!name) return null;
      const message = await vscode.window.showInputBox({
        title: `Message for ${label(name)}`,
        prompt: 'Leave empty for a lightweight tag',
        ignoreFocusOut: true,
      });
      if (message === undefined) return null;
      return {
        progress: 'Creating tag',
        success: `Created tag ${label(name)}`,
        run: () => ops.createTag(repo, name, action.sha, message),
        undo: async () => ({
          label: `Undo create tag ${label(name)}`,
          run: () => ops.deleteTag(repo, name, action.sha),
        }),
      };
    }
    case 'deleteTag': {
      const { ref } = action;
      const object = await read(repo, ['rev-parse', '--verify', `refs/tags/${ref.name}`]);
      const agreed = await confirm(
        `Delete tag ${label(ref.name)}?`,
        `It points to ${short(ref.sha)}. A copy on a remote is not deleted.`,
        'Delete tag',
      );
      if (!agreed) return null;
      return {
        progress: 'Deleting tag',
        success: `Deleted tag ${label(ref.name)}`,
        run: () => ops.deleteTag(repo, ref.name, ref.sha),
        undo: async () => ({
          label: `Undo delete tag ${label(ref.name)}`,
          run: () => ops.restoreTag(repo, ref.name, object),
        }),
      };
    }
    case 'pushTag': {
      const remote = await chooseRemote(repo, null);
      if (!remote) return null;
      const agreed = await confirm(
        `Push tag ${label(action.ref.name)} to ${label(remote.name)}?`,
        pushUrls(remote),
        'Push tag',
      );
      if (!agreed) return null;
      return {
        progress: 'Pushing tag',
        success: `Pushed tag ${label(action.ref.name)}`,
        run: async () => {
          await requireUnmoved(repo, action.ref);
          return ops.pushTag(repo, remote.name, action.ref.name);
        },
      };
    }
    case 'cherryPick': {
      const before = await readHead(repo);
      const what = action.shas.length === 1 ? short(action.shas[0]) : plural(action.shas.length, 'commit');
      const onto = before.branch ? label(before.branch) : 'the detached HEAD';
      if (!(await confirm(`Cherry-pick ${what} onto ${onto}?`, 'New commits are created.', 'Cherry-pick'))) return null;
      return {
        progress: 'Cherry-picking',
        success: `Cherry-picked ${what}`,
        run: () => ops.cherryPick(repo, action.shas),
        undo: headUndo(repo, before, 'cherry-pick'),
      };
    }
    case 'revert': {
      const before = await readHead(repo);
      const agreed = await confirm(
        `Revert ${short(action.sha)}?`,
        'A new commit that undoes its changes is created. For a merge, the changes it brought into its first parent are undone.',
        'Revert',
      );
      if (!agreed) return null;
      return {
        progress: 'Reverting',
        success: `Reverted ${short(action.sha)}`,
        run: () => ops.revert(repo, action.sha),
        undo: headUndo(repo, before, 'revert'),
      };
    }
    case 'reset':
      return planReset(repo, action.sha);
    case 'push':
      return planPush(repo, action.ref);
    case 'pull':
      return planPull(repo);
    case 'stashPush': {
      const message = await vscode.window.showInputBox({
        title: 'Stash all changes, including untracked files',
        prompt: 'Message (optional)',
        ignoreFocusOut: true,
      });
      if (message === undefined) return null;
      return {
        progress: 'Stashing',
        success: 'Changes stashed',
        run: () => ops.stashPush(repo, { message, includeUntracked: true }),
      };
    }
    case 'stashApply':
    case 'stashPop':
    case 'stashDrop':
    case 'stashBranch':
      return planStash(repo, action);
    case 'addWorktree':
      return planWorktree(repo, action.sha);
    case 'removeWorktree':
      return planRemoveWorktree(repo, action.path);
    case 'openWorktree': {
      if (!(await ops.listWorktrees(repo)).some((item) => item.path === action.path)) {
        throw new GitOpError('not-found', 'That worktree no longer exists.');
      }
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(action.path), { forceNewWindow: true });
      return null;
    }
    case 'continueOperation':
      return planOperation(repo, 'continue');
    case 'skipOperation':
      return planOperation(repo, 'skip');
    case 'abortOperation':
      return planOperation(repo, 'abort');
    case 'cleanupBranches':
      return planCleanup(repo);
    case 'undo':
      // The caller owns the undo entry.
      return null;
  }
}

/** Resolves options, asks for confirmation and runs the action. Null when the user cancelled. */
export async function runGitAction(
  repo: string,
  action: GitAction,
  undo: UndoEntry | null,
  onStart: () => boolean,
): Promise<ActionOutcome | null> {
  const plan: Plan | null =
    action.kind === 'undo'
      ? undo && { progress: undo.label, success: `${undo.label}: done`, run: undo.run }
      : await planAction(repo, action);
  // The panel may have moved to another repository while a dialog was open.
  if (!plan || !onStart()) return null;
  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `${plan.progress}…` },
    plan.run,
  );
  return {
    message: plan.success,
    ...(result.warning ? { warning: result.warning } : {}),
    undo: plan.undo ? await plan.undo().catch(() => null) : null,
  };
}
