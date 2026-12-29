import type { BranchForecast, Commit, RefTarget } from '../../src/types';
import { AlertIcon, CheckIcon, TagIcon } from './Icons';
import '../list.css';

/** `head` marks a detached HEAD. */
export type RefChipKind = RefTarget['kind'] | 'head' | 'stash';

export interface RefChipProps {
  name: string;
  kind: RefChipKind;
  /** The checked-out branch, or a detached HEAD. */
  current?: boolean;
  /** Shows a warning mark when the status is `conflict`. */
  forecast?: BranchForecast;
  /** Remote refs on the same commit, such as `origin/main`. Shown as a second segment. */
  syncedWith?: string[];
  /** Commits ahead of and behind the upstream, for a branch that is not in sync. */
  ahead?: number;
  behind?: number;
  /** Replaces the generated tooltip. */
  title?: string;
  onClick?: (event: MouseEvent) => void;
  onContextMenu?: (event: MouseEvent) => void;
  onRemoteContextMenu?: (remote: string, event: MouseEvent) => void;
}

const MAX_TOOLTIP_FILES = 10;

export function forecastText(name: string, forecast: BranchForecast | undefined): string | null {
  if (forecast?.status !== 'conflict') return null;
  const files = forecast.files.slice(0, MAX_TOOLTIP_FILES).map((file) => `  ${file}`);
  const rest = forecast.files.length - files.length;
  if (rest > 0) files.push(`  and ${rest} more`);
  return [`Merging ${name} would conflict${files.length > 0 ? ' in:' : ''}`, ...files].join('\n');
}

const KIND_LABEL: Record<RefChipKind, string> = {
  local: 'Branch',
  remote: 'Remote branch',
  tag: 'Tag',
  head: 'Detached',
  stash: 'Stash',
};

export function refTooltip(props: Omit<RefChipProps, 'title'>): string {
  const { name, kind, current, syncedWith, ahead = 0, behind = 0 } = props;
  const lines = [`${current && kind === 'local' ? 'Current branch' : KIND_LABEL[kind]}: ${name}`];
  if (syncedWith && syncedWith.length > 0) lines.push(`In sync with ${syncedWith.join(', ')}`);
  if (ahead > 0 || behind > 0) lines.push(`${ahead} to push, ${behind} to pull`);
  const conflict = forecastText(name, props.forecast);
  if (conflict) lines.push(conflict);
  return lines.join('\n');
}

export function splitRemote(ref: string): { remote: string; branch: string } {
  const slash = ref.indexOf('/');
  return slash === -1 ? { remote: ref, branch: ref } : { remote: ref.slice(0, slash), branch: ref.slice(slash + 1) };
}

export function RefChip(props: RefChipProps) {
  const { name, kind, current, forecast, syncedWith = [], ahead = 0, behind = 0, title } = props;
  const conflict = forecast?.status === 'conflict';
  return (
    <span
      className={`ref-chip ref-${kind}${current ? ' is-current' : ''}`}
      title={title ?? refTooltip(props)}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
    >
      {current && <CheckIcon size={10} />}
      {kind === 'tag' && <TagIcon size={10} />}
      {conflict && (
        <span className="ref-chip-warning">
          <AlertIcon size={11} />
        </span>
      )}
      <span className="ref-chip-name">{name}</span>
      {(ahead > 0 || behind > 0) && (
        <span className="ref-chip-count">
          {ahead > 0 && `↑${ahead}`}
          {behind > 0 && `↓${behind}`}
        </span>
      )}
      {syncedWith.map((remote) => (
        <span
          key={remote}
          className="ref-chip-remote"
          onContextMenu={props.onRemoteContextMenu && ((event) => props.onRemoteContextMenu?.(remote, event))}
        >
          {splitRemote(remote).remote}
        </span>
      ))}
    </span>
  );
}

export interface RefGroup {
  name: string;
  kind: RefChipKind;
  current: boolean;
  syncedWith: string[];
}

export interface GroupRefsOptions {
  headSha: string | null;
  currentBranch: string | null;
  showTags: boolean;
  /** Upstream of the current branch when nothing is left to push or pull. */
  syncedUpstream?: string | null;
}

/** Refs of one commit, most important first, with matching remote branches folded into the local one. */
export function groupRefs(commit: Commit, options: GroupRefsOptions): RefGroup[] {
  const names = [...new Set(commit.refs)];
  const kindOf = (name: string) => commit.refKinds?.[name] ?? 'local';
  const isHead = commit.sha === options.headSha;
  const remotes = new Set([...names.filter((name) => kindOf(name) === 'remote'), ...(commit.syncedRemotes ?? [])]);
  const groups: RefGroup[] = [];

  for (const name of names) {
    if (kindOf(name) !== 'local') continue;
    const current = isHead && name === options.currentBranch;
    const syncedWith = [...remotes].filter((remote) => splitRemote(remote).branch === name);
    // An upstream may have another name than the local branch.
    if (current && options.syncedUpstream && !syncedWith.includes(options.syncedUpstream)) {
      syncedWith.push(options.syncedUpstream);
    }
    for (const remote of syncedWith) remotes.delete(remote);
    groups.push({ name, kind: 'local', current, syncedWith });
  }
  groups.sort((a, b) => Number(b.current) - Number(a.current));
  if (isHead && !groups[0]?.current) groups.unshift({ name: 'HEAD', kind: 'head', current: true, syncedWith: [] });
  for (const name of remotes) groups.push({ name, kind: 'remote', current: false, syncedWith: [] });
  if (options.showTags) {
    for (const name of names) {
      if (kindOf(name) === 'tag') groups.push({ name, kind: 'tag', current: false, syncedWith: [] });
    }
  }
  return groups;
}
