import type { ComponentChildren } from 'preact';
import type { LayoutMode } from '../../src/graphLayout';
import type { GitAction, RepoChoice, ThemePreference, WorkingState } from '../../src/types';
import type { ViewMode } from '../contracts';
import type { GraphStyleId } from '../graphStyles';
import { busyReason } from '../menus';
import { THEME_CHOICES } from '../theme';
import { shortSha } from '../utils';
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
  SplitIcon,
} from './Icons';
import { Popover } from './Popover';
import { SearchBox, type SearchBoxProps } from './SearchBox';
import { StylePicker } from './StylePicker';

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

  layoutMode: LayoutMode;
  onLayoutModeChange: (mode: LayoutMode) => void;
  graphStyle: GraphStyleId;
  onGraphStyleChange: (style: GraphStyleId) => void;
  dark: boolean;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  showTags: boolean;
  onShowTagsChange: (show: boolean) => void;
  showMinimap: boolean;
  onShowMinimapChange: (show: boolean) => void;
  onShowWorking: () => void;
  /** Null while the network is not shown. */
  onFitNetwork: (() => void) | null;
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
      {ahead > 0 && (
        <span className="sync-count" aria-label={`${ahead} ahead`}>
          <ArrowUpIcon size={11} />
          {ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="sync-count" aria-label={`${behind} behind`}>
          <ArrowDownIcon size={11} />
          {behind}
        </span>
      )}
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
  return (
    <div className="button-group" role="group" aria-label="Sync">
      <button
        type="button"
        className="btn"
        aria-label="Pull"
        disabled={Boolean(pullReason)}
        title={pullReason ?? `Pull into ${branch}`}
        onClick={() => onAction({ kind: 'pull' })}
      >
        <ArrowDownIcon />
        <span className="wide-label">Pull</span>
      </button>
      <button
        type="button"
        className="btn"
        aria-label="Push"
        disabled={Boolean(pushReason)}
        title={pushReason ?? (unpublished ? `Publish ${branch}` : `Push ${branch}`)}
        onClick={() => onAction({ kind: 'push' })}
      >
        <ArrowUpIcon />
        <span className="wide-label">Push</span>
      </button>
      <button
        type="button"
        className="btn"
        aria-label="Fetch"
        disabled={Boolean(offline)}
        title={offline ?? 'Fetch all remotes and remove deleted remote branches'}
        onClick={onFetch}
      >
        <RefreshIcon />
        <span className="wide-label">Fetch</span>
      </button>
    </div>
  );
}

function MoreMenu(props: ToolbarProps) {
  const { working, layoutMode, showTags, showMinimap, fullscreen } = props;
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
            {props.onFitNetwork && <MenuButton onClick={run(props.onFitNetwork)}>Fit network to window</MenuButton>}
            <MenuButton
              checked={layoutMode === 'author'}
              shortcut="L"
              onClick={run(() => props.onLayoutModeChange(layoutMode === 'author' ? 'branch' : 'author'))}
            >
              Group network by author
            </MenuButton>
            <MenuButton checked={showTags} onClick={run(() => props.onShowTagsChange(!showTags))}>
              Tags
            </MenuButton>
            <MenuButton checked={showMinimap} shortcut="M" onClick={run(() => props.onShowMinimapChange(!showMinimap))}>
              Minimap
            </MenuButton>
            <MenuButton checked={fullscreen} onClick={run(props.onToggleFullscreen)}>
              Full screen
            </MenuButton>
            <div className="popover-sep" role="separator" />
            <MenuButton onClick={run(props.onExportSvg)}>Export network as SVG</MenuButton>
            <MenuButton onClick={run(props.onExportPng)}>Export network as PNG</MenuButton>
            <MenuButton shortcut="?" onClick={run(props.onShowShortcuts)}>
              Keyboard shortcuts
            </MenuButton>
            <div className="popover-sep" role="separator" />
            <div className="popover-label">Theme</div>
            {THEME_CHOICES.map((choice) => (
              <MenuButton
                key={choice.id}
                radio
                checked={props.theme === choice.id}
                onClick={run(() => props.onThemeChange(choice.id))}
              >
                {choice.label}
              </MenuButton>
            ))}
          </>
        );
      }}
    </Popover>
  );
}

export function Toolbar(props: ToolbarProps) {
  const { view, problemCount, healthOpen } = props;
  return (
    <div className="toolbar">
      <div className="toolbar-repo">
        <RepoPicker {...props} />
        <BranchStatus {...props} />
      </div>
      <div className="toolbar-find">
        <BranchFilter refs={props.refs} selected={props.branchFilter} onChange={props.onBranchFilter} />
        <AuthorFilter
          authors={props.authors}
          selected={props.authorFilter}
          onChange={props.onAuthorFilter}
          onHighlight={props.onHighlightAuthor}
        />
        <DateFilter from={props.dateFrom} to={props.dateTo} onChange={props.onDates} />
        <SearchBox {...props.search} />
        <div className="view-switch" role="group" aria-label="View">
          {VIEWS.map(({ mode, label, icon }) => (
            <button
              key={mode}
              type="button"
              className={view === mode ? 'active' : ''}
              aria-pressed={view === mode}
              aria-label={label}
              title={`${label} view`}
              onClick={() => props.onViewChange(mode)}
            >
              {icon}
            </button>
          ))}
        </div>
      </div>
      <div className="toolbar-actions">
        <SyncButtons {...props} />
        <button
          type="button"
          className={`btn health-button ${healthOpen ? 'active' : ''}`}
          aria-pressed={healthOpen}
          title={problemCount > 0 ? `Repository health: ${problemCount} to look at` : 'Repository health'}
          onClick={props.onToggleHealth}
        >
          <PulseIcon />
          <span>Health</span>
          {problemCount > 0 && <span className="count-badge warn">{problemCount}</span>}
        </button>
        {view !== 'list' && (
          <StylePicker value={props.graphStyle} dark={props.dark} onChange={props.onGraphStyleChange} />
        )}
        <MoreMenu {...props} />
      </div>
    </div>
  );
}
