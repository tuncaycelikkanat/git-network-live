/** Props shared by the panes that App composes. Selection, search and compare state live in App. */
import type { GraphLayout } from '../src/graphLayout';
import type { BranchForecast, Commit, LineCounts, RefTarget, Viewport, WorkingState } from '../src/types';
import type { GraphStyleId } from './graphStyles';
import type { GraphPalette } from './theme';

export type ViewMode = 'list' | 'split' | 'network';

/** `sha` null means the working copy (the "Uncommitted changes" row). */
export type MenuTarget =
  | { type: 'commit'; commit: Commit }
  | { type: 'ref'; ref: RefTarget; commit: Commit }
  | { type: 'working' }
  | { type: 'stash'; sha: string };

/** Bump `seq` to scroll or pan to a commit again. `ifHidden` moves only when it is off-screen. */
export interface RevealRequest {
  sha: string;
  seq: number;
  ifHidden: boolean;
}

export interface PaneProps {
  /** Newest first. Never filtered by search; search dims through `matches`. */
  commits: Commit[];
  headSha: string | null;
  currentBranch: string | null;
  selectedSha: string | null;
  compareA: string | null;
  compareB: string | null;
  hoveredSha: string | null;
  /** Commits matching the active search, or null when there is no search. */
  matches: ReadonlySet<string> | null;
  /** The match that Enter / Shift+Enter is on. */
  activeMatch: string | null;
  reveal: RevealRequest | null;
  forecasts: Record<string, BranchForecast>;
  dark: boolean;
  palette: GraphPalette;
  showTags: boolean;
  /** `toggleCompare` is true for Ctrl/Cmd+click and Space. */
  onSelect: (sha: string, toggleCompare: boolean) => void;
  /** Enter or double-click: move focus into the details panel. */
  onOpenDetails: (sha: string) => void;
  onHover: (sha: string | null) => void;
  onMenu: (target: MenuTarget, x: number, y: number) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}

export interface CommitListProps extends PaneProps {
  working: WorkingState | null;
  workingSelected: boolean;
  onSelectWorking: () => void;
  /** Commit SHA to branch colour, already chosen for the light or dark theme. Others use the list's own palette. */
  colors?: ReadonlyMap<string, string>;
}

export interface NetworkCanvasProps extends PaneProps {
  layout: GraphLayout;
  viewport: Viewport;
  onViewportChange: (viewport: Viewport) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  highlightedAuthor: string | null;
  /** Bump to fit the graph to the pane. */
  /** Bump to jump to the newest commit. */
  latestToken: number;
  graphStyle?: GraphStyleId;
  /** Whether the plain wheel moves the graph or zooms at the pointer. */
  wheel?: 'move' | 'zoom';
  /** Changed lines per commit, once the host has counted them. */
  sizes?: Record<string, LineCounts> | null;
}
