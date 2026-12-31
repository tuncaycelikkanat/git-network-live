import type { ComponentChildren } from 'preact';
import type { GitAction, RepoChoice, WorkingState } from '../../src/types';
import type { ViewMode } from '../contracts';
import { busyReason } from '../menus';
import { plural, shortSha } from '../utils';
import { AuthorFilter, BranchFilter, DateFilter } from './FilterMenus';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  GitBranchIcon,
  ListIcon,
  MoreIcon,
  NetworkIcon,
  PulseIcon,
  RefreshIcon,
  RepoIcon,
  SettingsIcon,
  SplitIcon,
} from './Icons';
import { Popover } from './Popover';
import { SearchBox, type SearchBoxProps } from './SearchBox';

export interface AuthorOption {
  key: string;
  name: string;
  color: string;
  count: number;
}

export interface RefOption {
  name: string;
  kind: 'local' | 'remote' | 'tag';
}

export interface ToolbarProps {
  repos: RepoChoice[];
  currentRepo: string | null;
  onSelectRepo: (root: string) => void;
  branch: string | null;
  headSha: string | null;
  working: WorkingState | null;
  onShowHead: () => void;
  onAction: (action: GitAction) => void;
  onFetch: () => void;

  refs: RefOption[];
  branchFilter: string[];
  onBranchFilter: (branches: string[]) => void;
  authors: AuthorOption[];
  authorFilter: string[];
  onAuthorFilter: (authors: string[]) => void;
  onHighlightAuthor: (author: string | null) => void;
  dateFrom: string;
  dateTo: string;
  onDates: (dates: { dateFrom: string; dateTo: string }) => void;

  search: SearchBoxProps;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;

  problemCount: number;
  healthOpen: boolean;
  onToggleHealth: () => void;

  settingsOpen: boolean;
  onToggleSettings: () => void;
  onShowWorking: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onShowShortcuts: () => void;
}

const VIEWS: Array<{ mode: ViewMode; label: string; icon: ComponentChildren }> = [
  { mode: 'list', label: 'List', icon: <ListIcon /> },
  { mode: 'split', label: 'Split', icon: <SplitIcon /> },
  { mode: 'network', label: 'Network', icon: <NetworkIcon /> },
];

function MenuButton({
  children,
  checked,
  radio = false,
  shortcut,
  title,
  onClick,
}: {
  children: ComponentChildren;
  checked?: boolean;
  radio?: boolean;
  shortcut?: string;
  title?: string;
  onClick: () => void;
}) {
  const role = checked === undefined ? 'menuitem' : radio ? 'menuitemradio' : 'menuitemcheckbox';
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      tabIndex={-1}
      className="popover-item"
      title={title}
      onClick={onClick}
    >
      <span className="popover-check">{checked && <CheckIcon />}</span>
      <span className="popover-text">{children}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  );
}

function RepoPicker({
  repos,
  currentRepo,
  onSelectRepo,
}: Pick<ToolbarProps, 'repos' | 'currentRepo' | 'onSelectRepo'>) {
  if (repos.length < 2) return null;
  const current = repos.find((repo) => repo.root === currentRepo);
  return (
    <Popover
      label={`Repository: ${current?.name ?? 'choose'}`}
      title={current?.root}
      buttonClass="repo-button"
      button={
        <>
          <RepoIcon />
          <span className="btn-text">{current?.name ?? 'Choose repository'}</span>
          <ChevronDownIcon size={10} />
        </>
      }
    >
      {(close) =>
        repos.map((repo) => (
          <MenuButton
            key={repo.root}
            radio
            checked={repo.root === currentRepo}
            title={repo.root}
            onClick={() => {
              close();
              if (repo.root !== currentRepo) onSelectRepo(repo.root);
            }}
          >
            {repo.name}
          </MenuButton>
        ))
      }
    </Popover>
  );
}

function BranchStatus({
  branch,
  headSha,
  working,
  onShowHead,
}: Pick<ToolbarProps, 'branch' | 'headSha' | 'working' | 'onShowHead'>) {
  if (!branch && !headSha) return null;
  const ahead = working?.ahead ?? 0;
  const behind = working?.behind ?? 0;
  const tracking = !working
    ? ''
    : working.upstream
      ? ahead || behind
        ? `${ahead} ahead of and ${behind} behind ${working.upstream}.`
        : `Up to date with ${working.upstream}.`
      : branch
        ? 'Not published.'
        : '';
  return (
    <button
      type="button"
      className="btn branch-status"
      onClick={onShowHead}
      title={`${branch ? `Current branch: ${branch}.` : 'No branch is checked out.'} ${tracking}\nClick to show HEAD.`}
    >
      <GitBranchIcon />
      <span className="btn-text">{branch ?? `Detached at ${shortSha(headSha!)}`}</span>
    </button>
  );
}

function SyncButtons({
  branch,
  working,
  onAction,
  onFetch,
}: Pick<ToolbarProps, 'branch' | 'working' | 'onAction' | 'onFetch'>) {
  const offline = working && working.remotes.length === 0 ? 'This repository has no remote' : undefined;
  const detached = branch ? undefined : 'Check out a branch first';
  const unpublished = Boolean(branch && working && !working.upstream);
  const pullReason =
    offline ?? detached ?? busyReason(working) ?? (unpublished ? `${branch} has no upstream branch` : undefined);
  const pushReason = offline ?? detached;
  const { ahead = 0, behind = 0 } = working ?? {};
  const count = (value: number) => value > 0 && <span className="sync-count">{value.toLocaleString()}</span>;
  return (
    <div className="button-group" role="group" aria-label="Sync">
      <button
        type="button"
        className={`btn ${behind > 0 ? 'has-count' : ''}`}
        aria-label={behind > 0 ? `Pull, ${behind} behind` : 'Pull'}
        disabled={Boolean(pullReason)}
        title={pullReason ?? (behind > 0 ? `Pull ${plural(behind, 'commit')} into ${branch}` : `Pull into ${branch}`)}
        onClick={() => onAction({ kind: 'pull' })}
      >
        <ArrowDownIcon />
        <span className="wide-label">Pull</span>
        {count(behind)}
      </button>
      <button
        type="button"
        className={`btn ${ahead > 0 ? 'has-count' : ''}`}
        aria-label={ahead > 0 ? `Push, ${ahead} ahead` : 'Push'}
        disabled={Boolean(pushReason)}
        title={
          pushReason ??
          (unpublished
            ? `Publish ${branch}`
            : ahead > 0
              ? `Push ${plural(ahead, 'commit')} of ${branch}`
              : `Push ${branch}`)
        }
        onClick={() => onAction({ kind: 'push' })}
      >
        <ArrowUpIcon />
        <span className="wide-label">Push</span>
        {count(ahead)}
      </button>
      <button
        type="button"
        className="btn icon-only"
        aria-label="Fetch"
        disabled={Boolean(offline)}
        title={offline ?? 'Fetch all remotes and remove deleted remote branches'}
        onClick={onFetch}
      >
        <RefreshIcon />
      </button>
    </div>
  );
}

function MoreMenu(props: ToolbarProps) {
  const { working, fullscreen } = props;
  return (
    <Popover label="More" buttonClass="icon-only" panelClass="more-popover" button={<MoreIcon />}>
      {(close) => {
        const run = (action: () => void) => () => {
          close();
          action();
        };
        const stashes = working?.stashes.length ?? 0;
        return (
          <>
            {working?.undoLabel && (
              <MenuButton onClick={run(() => props.onAction({ kind: 'undo' }))}>{working.undoLabel}</MenuButton>
            )}
            {working && (
              <MenuButton onClick={run(props.onShowWorking)}>
                Working copy{stashes > 0 ? ` and stashes (${stashes})` : ''}
              </MenuButton>
            )}
            {working && <div className="popover-sep" role="separator" />}
            <MenuButton onClick={run(props.onExportSvg)}>Export network as SVG</MenuButton>
            <MenuButton onClick={run(props.onExportPng)}>Export network as PNG</MenuButton>
            <div className="popover-sep" role="separator" />
            <MenuButton checked={fullscreen} onClick={run(props.onToggleFullscreen)}>
              Full screen
            </MenuButton>
            <MenuButton shortcut="?" onClick={run(props.onShowShortcuts)}>
              Keyboard shortcuts
            </MenuButton>
          </>
        );
      }}
    </Popover>
  );
}

/**
 * Three groups that keep their place at every width: where you are, what you look for, and how you look at it.
 */
export function Toolbar(props: ToolbarProps) {
  const { view, problemCount, healthOpen, settingsOpen } = props;
  return (
    <div className="toolbar">
      <div className="toolbar-repo">
        <RepoPicker {...props} />
        <BranchStatus {...props} />
        <SyncButtons {...props} />
      </div>
      <SearchBox {...props.search}>
        <BranchFilter refs={props.refs} selected={props.branchFilter} onChange={props.onBranchFilter} />
        <AuthorFilter
          authors={props.authors}
          selected={props.authorFilter}
          onChange={props.onAuthorFilter}
          onHighlight={props.onHighlightAuthor}
        />
        <DateFilter from={props.dateFrom} to={props.dateTo} onChange={props.onDates} />
      </SearchBox>
      <div className="toolbar-actions">
        <div className="segmented view-switch" role="group" aria-label="View">
          {VIEWS.map(({ mode, label, icon }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view === mode}
              aria-label={label}
              title={`${label} view`}
              onClick={() => props.onViewChange(mode)}
            >
              {icon}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`btn icon-only health-button ${healthOpen ? 'active' : ''}`}
          aria-label={problemCount > 0 ? `Health, ${problemCount} to look at` : 'Health'}
          aria-pressed={healthOpen}
          title={problemCount > 0 ? `Repository health: ${problemCount} to look at` : 'Repository health'}
          onClick={props.onToggleHealth}
        >
          <PulseIcon />
          {problemCount > 0 && <span className="corner-badge">{problemCount > 99 ? '99+' : problemCount}</span>}
        </button>
        <button
          type="button"
          className={`btn icon-only ${settingsOpen ? 'active' : ''}`}
          aria-label="Settings"
          aria-pressed={settingsOpen}
          title="Settings: theme, graph style and mouse wheel"
          onClick={props.onToggleSettings}
        >
          <SettingsIcon />
        </button>
        <MoreMenu {...props} />
      </div>
    </div>
  );
}
