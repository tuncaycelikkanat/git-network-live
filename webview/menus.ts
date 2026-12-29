import type { BranchForecast, Commit, GitAction, RefTarget, WebviewToHost, WorkingState } from '../src/types';
import { plural, shortSha } from './utils';

export interface MenuItem {
  label: string;
  run: () => void;
  /** Why the item cannot be used right now. */
  disabled?: string;
  title?: string;
  /** Short text on the right. */
  note?: string;
  noteLevel?: 'warn';
  danger?: boolean;
}

export type MenuEntry = MenuItem | 'separator';

export interface MenuContext {
  currentBranch: string | null;
  headSha: string | null;
  working: WorkingState | null;
  forecasts: Record<string, BranchForecast>;
  /** The single commit marked for compare, if any. */
  markedSha: string | null;
  /** True when the commit is known to be part of the current branch. */
  inHead: (sha: string) => boolean;
  post: (message: WebviewToHost) => void;
  act: (action: GitAction) => void;
  copy: (text: string, what: string) => void;
  openDetails: (sha: string) => void;
  openWorking: () => void;
  compare: (a: string, b: string) => void;
  mark: (sha: string) => void;
}

/** Reason that nothing which moves HEAD can run, or undefined. A bisect does not block other work. */
export function busyReason(working: WorkingState | null): string | undefined {
  const kind = working?.operation.kind ?? 'none';
  if (kind !== 'none' && kind !== 'bisect') return `Finish or abort the ${kind} first`;
  return working && working.counts.conflicted > 0 ? 'Resolve the conflicted files first' : undefined;
}

const noRemote = (working: WorkingState | null): string | undefined =>
  working && working.remotes.length === 0 ? 'This repository has no remote' : undefined;

/** `origin/feature/x` on remote `origin` is the branch `feature/x`. */
function withoutRemote(name: string, working: WorkingState | null): { remote: string; branch: string } {
  const remote =
    working?.remotes.filter((item) => name.startsWith(`${item}/`)).sort((a, b) => b.length - a.length)[0] ??
    name.split('/')[0];
  return { remote, branch: name.slice(remote.length + 1) };
}

/** Where another worktree has this branch checked out. Git refuses to switch to it or delete it. */
const otherWorktree = (name: string, working: WorkingState | null) =>
  working?.worktrees.find((tree) => tree.branch === name && !tree.current);

function mergeNote(forecast: BranchForecast | undefined): Partial<MenuItem> {
  if (forecast?.status === 'conflict') {
    return {
      note: forecast.files.length > 0 ? `Conflicts in ${plural(forecast.files.length, 'file')}` : 'Conflicts expected',
      noteLevel: 'warn',
      title: forecast.files.length > 0 ? `Conflicts expected in:\n${forecast.files.join('\n')}` : undefined,
    };
  }
  return forecast?.status === 'clean' ? { note: 'No conflicts expected' } : {};
}

/** Any ref on the commit that the current branch could be rebased onto. */
function rebaseTarget(commit: Commit, currentBranch: string | null): RefTarget | null {
  const name = commit.refs.find((ref) => ref !== currentBranch && commit.refKinds?.[ref]);
  const kind = name ? commit.refKinds?.[name] : undefined;
  return name && kind ? { name, kind, sha: commit.sha } : null;
}

export function commitMenu(commit: Commit, ctx: MenuContext): MenuEntry[] {
  const { sha } = commit;
  const short = shortSha(sha);
  const busy = busyReason(ctx.working);
  const branch = ctx.currentBranch;
  const isHead = sha === ctx.headSha;
  const target = branch ?? 'HEAD';
  const onto = rebaseTarget(commit, branch);
  const marked = ctx.markedSha;
  const conflictsOnly = ctx.working?.operation.kind === 'none' && ctx.working.counts.conflicted > 0;

  return [
    { label: 'Open details', run: () => ctx.openDetails(sha) },
    {
      label: 'Compare with HEAD',
      disabled: !ctx.headSha ? 'There is no HEAD commit' : isHead ? 'This commit is HEAD' : undefined,
      run: () => ctx.compare(sha, ctx.headSha!),
    },
    marked && marked !== sha
      ? { label: `Compare with ${shortSha(marked)}`, note: 'marked', run: () => ctx.compare(marked, sha) }
      : marked === sha
        ? { label: 'Remove compare mark', run: () => ctx.mark(sha) }
        : { label: 'Mark for compare', run: () => ctx.mark(sha) },
    ...(ctx.working?.stashes.some((stash) => stash.baseSha === sha)
      ? [{ label: 'Show stashes', run: ctx.openWorking }]
      : []),
    'separator',
    {
      label: `Checkout ${short}`,
      note: 'detached',
      disabled: busy ?? (isHead && !branch ? 'This commit is already checked out' : undefined),
      run: () => ctx.act({ kind: 'checkoutCommit', sha }),
    },
    { label: `Create branch at ${short}…`, run: () => ctx.act({ kind: 'createBranch', sha }) },
    { label: `Create tag at ${short}…`, run: () => ctx.act({ kind: 'createTag', sha }) },
    { label: `Create worktree at ${short}…`, run: () => ctx.act({ kind: 'addWorktree', sha }) },
    'separator',
    {
      label: `Cherry-pick ${short} onto ${target}`,
      disabled: busy ?? (ctx.inHead(sha) ? `${target} already contains this commit` : undefined),
      run: () => ctx.act({ kind: 'cherryPick', shas: [sha] }),
    },
    { label: `Revert ${short}`, disabled: busy, run: () => ctx.act({ kind: 'revert', sha }) },
    {
      label: branch ? `Rebase ${branch} onto ${onto?.name ?? short}` : `Rebase onto ${onto?.name ?? short}`,
      disabled:
        busy ??
        (!branch
          ? 'Check out a branch first'
          : isHead
            ? `${branch} is already here`
            : onto
              ? undefined
              : 'No other branch or tag points to this commit'),
      run: () => onto && ctx.act({ kind: 'rebaseOnto', ref: onto }),
    },
    {
      label: `Reset ${target} to ${short}…`,
      danger: true,
      // Resetting is also the way out of conflicts that have nothing to abort.
      disabled: conflictsOnly ? undefined : (busy ?? (isHead ? `${target} is already here` : undefined)),
      run: () => ctx.act({ kind: 'reset', sha }),
    },
    'separator',
    { label: 'Copy SHA', run: () => ctx.copy(sha, 'SHA') },
    { label: 'Copy message', run: () => ctx.copy(commit.message, 'Message') },
    {
      label: 'Open on web',
      disabled: ctx.working?.webUrl ? undefined : 'No web page is known for the remote',
      run: () => ctx.post({ type: 'openWeb', page: 'commit', value: sha }),
    },
  ];
}

function integrateEntries(ref: RefTarget, ctx: MenuContext): MenuEntry[] {
  const { currentBranch: branch } = ctx;
  const blocked =
    busyReason(ctx.working) ??
    (!branch
      ? 'Check out a branch first'
      : ref.kind === 'local' && ref.name === branch
        ? 'This is the current branch'
        : ref.sha === ctx.headSha
          ? `${branch} is already at the same commit`
          : undefined);
  return [
    {
      label: `Merge ${ref.name} into ${branch ?? 'HEAD'}`,
      disabled: blocked ?? (ctx.inHead(ref.sha) ? `${branch} already contains ${ref.name}` : undefined),
      ...(ref.kind === 'local' && !blocked && !ctx.inHead(ref.sha) ? mergeNote(ctx.forecasts[ref.name]) : {}),
      run: () => ctx.act({ kind: 'merge', ref }),
    },
    {
      label: `Rebase ${branch ?? 'HEAD'} onto ${ref.name}`,
      disabled: blocked ?? (ctx.inHead(ref.sha) ? `${branch} already contains ${ref.name}` : undefined),
      run: () => ctx.act({ kind: 'rebaseOnto', ref }),
    },
    {
      label: 'Compare with HEAD',
      disabled: !ctx.headSha
        ? 'There is no HEAD commit'
        : ref.sha === ctx.headSha
          ? 'Both are the same commit'
          : undefined,
      run: () => ctx.compare(ref.sha, ctx.headSha!),
    },
  ];
}

const copyName = (ref: RefTarget, ctx: MenuContext): MenuItem => ({
  label: 'Copy name',
  run: () => ctx.copy(ref.name, 'Name'),
});

export function refMenu(ref: RefTarget, ctx: MenuContext): MenuEntry[] {
  const { working } = ctx;
  const busy = busyReason(working);
  const offline = noRemote(working);
  const noWeb = working?.webUrl ? undefined : 'No web page is known for the remote';

  if (ref.kind === 'tag') {
    return [
      {
        label: `Checkout ${ref.name}`,
        note: 'detached',
        disabled: busy,
        run: () => ctx.act({ kind: 'checkoutRef', ref }),
      },
      ...integrateEntries(ref, ctx),
      'separator',
      { label: `Push ${ref.name}`, disabled: offline, run: () => ctx.act({ kind: 'pushTag', ref }) },
      { label: `Delete ${ref.name}…`, danger: true, run: () => ctx.act({ kind: 'deleteTag', ref }) },
      'separator',
      copyName(ref, ctx),
    ];
  }

  if (ref.kind === 'remote') {
    const { remote, branch } = withoutRemote(ref.name, working);
    return [
      { label: `Checkout ${ref.name}`, disabled: busy, run: () => ctx.act({ kind: 'checkoutRef', ref }) },
      ...integrateEntries(ref, ctx),
      'separator',
      {
        label: 'Create pull request',
        disabled: noWeb,
        run: () => ctx.post({ type: 'openWeb', page: 'pullRequest', value: branch }),
      },
      {
        label: `Delete ${branch} on ${remote}…`,
        danger: true,
        run: () => ctx.act({ kind: 'deleteRemoteBranch', ref }),
      },
      'separator',
      copyName(ref, ctx),
    ];
  }

  const isCurrent = ref.name === ctx.currentBranch;
  const elsewhere = otherWorktree(ref.name, working);
  const inUse = elsewhere ? `Checked out in ${elsewhere.path}` : undefined;
  return [
    {
      label: `Checkout ${ref.name}`,
      disabled: isCurrent ? 'This is the current branch' : (busy ?? inUse),
      run: () => ctx.act({ kind: 'checkoutRef', ref }),
    },
    ...(elsewhere
      ? [{ label: 'Open its worktree', run: () => ctx.act({ kind: 'openWorktree', path: elsewhere.path }) }]
      : []),
    ...integrateEntries(ref, ctx),
    'separator',
    { label: `Push ${ref.name}`, disabled: offline, run: () => ctx.act({ kind: 'push', ref }) },
    {
      label: 'Create pull request',
      disabled: noWeb,
      run: () => ctx.post({ type: 'openWeb', page: 'pullRequest', value: ref.name }),
    },
    'separator',
    { label: `Rename ${ref.name}…`, run: () => ctx.act({ kind: 'renameBranch', ref }) },
    {
      label: `Delete ${ref.name}…`,
      danger: true,
      disabled: isCurrent ? 'This is the current branch' : inUse,
      run: () => ctx.act({ kind: 'deleteBranch', ref }),
    },
    'separator',
    copyName(ref, ctx),
  ];
}

export function stashMenu(stash: WorkingState['stashes'][number], ctx: MenuContext): MenuEntry[] {
  const busy = busyReason(ctx.working);
  const { sha } = stash;
  return [
    { label: 'Apply and keep the stash', disabled: busy, run: () => ctx.act({ kind: 'stashApply', sha }) },
    { label: 'Pop: apply and remove', disabled: busy, run: () => ctx.act({ kind: 'stashPop', sha }) },
    { label: 'Create branch from stash…', disabled: busy, run: () => ctx.act({ kind: 'stashBranch', sha }) },
    { label: 'Drop stash…', danger: true, run: () => ctx.act({ kind: 'stashDrop', sha }) },
    'separator',
    { label: 'Copy SHA', run: () => ctx.copy(sha, 'SHA') },
  ];
}

export const changeCount = (working: WorkingState | null): number =>
  working ? Object.values(working.counts).reduce((sum, count) => sum + count, 0) : 0;

export function stashReason(working: WorkingState | null): string | undefined {
  if (changeCount(working) === 0) return 'There are no changes to stash';
  return busyReason(working);
}

export function workingMenu(ctx: MenuContext): MenuEntry[] {
  return [
    { label: 'Show changes', run: ctx.openWorking },
    { label: 'Open Source Control', run: () => ctx.post({ type: 'openScm' }) },
    'separator',
    {
      label: 'Stash changes…',
      disabled: stashReason(ctx.working),
      run: () => ctx.act({ kind: 'stashPush' }),
    },
  ];
}

export function fileMenu(
  file: { path: string; status: string },
  actions: { openDiff: () => void; openFile: (path: string) => void; copyPath: (path: string) => void },
): MenuEntry[] {
  return [
    { label: 'Open diff', run: actions.openDiff },
    {
      label: 'Open file',
      disabled: file.status === 'D' ? 'This change deleted the file' : undefined,
      run: () => actions.openFile(file.path),
    },
    { label: 'Copy path', run: () => actions.copyPath(file.path) },
  ];
}
