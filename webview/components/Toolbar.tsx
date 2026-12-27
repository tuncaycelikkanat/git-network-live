import { useEffect, useRef, useState } from 'preact/hooks';
import type { LayoutMode } from '../../src/graphLayout';
import type { ThemePreference } from '../../src/types';
import { THEME_CHOICES } from '../theme';
import {
  AlertIcon,
  ArrowRightEndIcon,
  CheckIcon,
  CollapseIcon,
  DownloadIcon,
  ExpandIcon,
  FilterIcon,
  MapIcon,
  MoreIcon,
  PaletteIcon,
  RefreshIcon,
  SearchIcon,
  SidebarIcon,
  SlidersIcon,
  TagIcon,
} from './Icons';

export type LabelMode = 'on' | 'hover' | 'off';

export interface AuthorOption {
  key: string;
  name: string;
  color: string;
  count: number;
}

export interface ToolbarProps {
  search: string;
  searchInputRef?: { current: HTMLInputElement | null };
  onSearchChange: (value: string) => void;
  authors: AuthorOption[];
  authorFilter: Set<string>;
  onToggleAuthor: (key: string) => void;
  branches: string[];
  branchFilter: Set<string>;
  onToggleBranch: (branch: string) => void;
  dateFrom: string;
  dateTo: string;
  onDateFrom: (value: string) => void;
  onDateTo: (value: string) => void;
  onResetFilters: () => void;
  onFetch: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onFocusLatest: () => void;
  loadedCommits: number;
  totalCommits: number;
  live: boolean;
  lastUpdate: number | null;
  showFilters: boolean;
  onToggleFilters: () => void;
  onCloseFilters?: () => void;
  layoutMode?: LayoutMode;
  onLayoutModeChange?: (mode: LayoutMode) => void;
  labelMode?: LabelMode;
  onLabelModeChange?: (mode: LabelMode) => void;
  showTags?: boolean;
  onToggleTags?: () => void;
  showAuthors?: boolean;
  onToggleAuthors?: () => void;
  showMinimap?: boolean;
  onToggleMinimap?: () => void;
  findingsCount?: number;
  findingsWarnCount?: number;
  showFindings?: boolean;
  onToggleFindings?: () => void;
  themePreference?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

export function Toolbar({
  search,
  searchInputRef,
  onSearchChange,
  authors,
  authorFilter,
  onToggleAuthor,
  branches,
  branchFilter,
  onToggleBranch,
  dateFrom,
  dateTo,
  onDateFrom,
  onDateTo,
  onResetFilters,
  onFetch,
  onExportSvg,
  onExportPng,
  onFocusLatest,
  loadedCommits,
  totalCommits,
  live,
  lastUpdate,
  showFilters,
  onToggleFilters,
  onCloseFilters,
  layoutMode = 'branch',
  onLayoutModeChange,
  labelMode = 'on',
  onLabelModeChange,
  showTags = true,
  onToggleTags,
  showAuthors = true,
  onToggleAuthors,
  showMinimap = true,
  onToggleMinimap,
  findingsCount = 0,
  findingsWarnCount = 0,
  showFindings = false,
  onToggleFindings,
  themePreference = 'auto',
  onThemeChange,
  fullscreen = false,
  onToggleFullscreen,
}: ToolbarProps) {
  const [openMenu, setOpenMenu] = useState<'theme' | 'view' | 'more' | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const filterCount = authorFilter.size + branchFilter.size + (dateFrom || dateTo ? 1 : 0);
  const visibleBranches = branches.slice(0, 400);
  const statusTitle = lastUpdate
    ? `${live ? 'Watching repository' : 'Paused'} · updated ${new Date(lastUpdate).toLocaleTimeString()}`
    : live
      ? 'Watching repository'
      : 'Paused';

  useEffect(() => {
    if (!showFilters && !openMenu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null);
        onCloseFilters?.();
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
        if (showFilters) onCloseFilters?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [showFilters, openMenu, onCloseFilters]);

  const toggleMenu = (menu: 'theme' | 'view' | 'more') => {
    if (showFilters) onCloseFilters?.();
    setOpenMenu((prev) => (prev === menu ? null : menu));
  };

  return (
    <div ref={toolbarRef} className="toolbar">
      {onToggleAuthors && (
        <button
          type="button"
          className={`btn icon-only ${showAuthors ? 'active' : ''}`}
          onClick={onToggleAuthors}
          aria-pressed={showAuthors}
          aria-label="Toggle authors sidebar"
          title="Toggle authors sidebar"
        >
          <SidebarIcon />
        </button>
      )}

      <span className="status-indicator" title={statusTitle} aria-label={statusTitle}>
        <span className={`live-dot ${live ? 'on' : ''}`} />
      </span>

      <div className="search-wrap">
        <span className="search-icon">
          <SearchIcon />
        </span>
        <input
          ref={searchInputRef as unknown as undefined}
          className="search-input"
          type="search"
          aria-label="Search commits"
          value={search}
          placeholder="Search commits… (/)"
          onInput={(event) => onSearchChange((event.target as HTMLInputElement).value)}
          spellcheck={false}
        />
      </div>

      <div className="toolbar-spacer" />

      {onLayoutModeChange && (
        <div className="mode-toggle" role="group" aria-label="Graph layout mode">
          <button
            type="button"
            className={layoutMode === 'branch' ? 'active' : ''}
            aria-pressed={layoutMode === 'branch'}
            onClick={() => onLayoutModeChange('branch')}
            title="Branch layout"
          >
            Branch
          </button>
          <button
            type="button"
            className={layoutMode === 'author' ? 'active' : ''}
            aria-pressed={layoutMode === 'author'}
            onClick={() => onLayoutModeChange('author')}
            title="Author layout"
          >
            Author
          </button>
        </div>
      )}

      <div className="popover-anchor">
        <button
          type="button"
          className={`btn outline ${filterCount > 0 || showFilters ? 'active' : ''}`}
          aria-expanded={showFilters}
          aria-label="Filters"
          onClick={() => {
            setOpenMenu(null);
            onToggleFilters();
          }}
        >
          <FilterIcon />
          <span className="btn-label">Filters</span>
          {filterCount > 0 && <span className="count-badge">{filterCount}</span>}
        </button>

        {showFilters && (
          <div className="filter-panel" role="dialog" aria-label="Filters">
            <div className="filter-head">
              <span>Filters</span>
              <button type="button" className="btn tiny outline" onClick={onResetFilters}>
                Reset
              </button>
            </div>

            <div className="filter-group">
              <div className="section-label">Authors</div>
              <div className="filter-list">
                {authors.map((author) => (
                  <label key={author.key} className="filter-row">
                    <input
                      type="checkbox"
                      checked={authorFilter.has(author.key)}
                      onChange={() => onToggleAuthor(author.key)}
                    />
                    <span className="mini-dot" style={{ background: author.color }} />
                    <span className="filter-name">{author.name}</span>
                    <span className="filter-count">{author.count}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="filter-group">
              <div className="section-label">Refs</div>
              <div className="filter-list">
                {visibleBranches.map((branch) => (
                  <label key={branch} className="filter-row">
                    <input type="checkbox" checked={branchFilter.has(branch)} onChange={() => onToggleBranch(branch)} />
                    <span className="filter-name">{branch}</span>
                  </label>
                ))}
              </div>
              {branches.length > visibleBranches.length && (
                <div className="filter-note">+{branches.length - visibleBranches.length} more refs</div>
              )}
            </div>

            <div className="filter-group">
              <div className="section-label">Date range</div>
              <div className="date-row">
                <input
                  type="date"
                  aria-label="From date"
                  value={dateFrom}
                  onChange={(event) => onDateFrom((event.target as HTMLInputElement).value)}
                />
                <span className="muted">–</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={dateTo}
                  onChange={(event) => onDateTo((event.target as HTMLInputElement).value)}
                />
              </div>
            </div>

            <div className="filter-footer">
              {loadedCommits} of {totalCommits} commits
            </div>
          </div>
        )}
      </div>

      {onToggleFindings && (
        <button
          type="button"
          className={`btn outline findings-btn ${showFindings ? 'active' : ''} ${findingsWarnCount > 0 ? 'has-warn' : ''}`}
          aria-pressed={showFindings}
          aria-label="Findings"
          title="Show repository findings"
          onClick={onToggleFindings}
        >
          <AlertIcon />
          <span>{findingsCount}</span>
        </button>
      )}

      <span className="toolbar-sep" aria-hidden="true" />

      <button type="button" className="btn" onClick={onFetch} title="Fetch all remotes and prune">
        <RefreshIcon />
        <span className="btn-label">Fetch</span>
      </button>

      <button type="button" className="btn" onClick={onFocusLatest} title="Jump to latest commit (0)">
        <ArrowRightEndIcon />
        <span className="btn-label">Latest</span>
      </button>

      {onThemeChange && (
        <div className="popover-anchor">
          <button
            type="button"
            className={`btn icon-only ${openMenu === 'theme' ? 'active' : ''}`}
            aria-expanded={openMenu === 'theme'}
            aria-label="Color theme"
            title="Switch color theme"
            onClick={() => toggleMenu('theme')}
          >
            <PaletteIcon />
          </button>

          {openMenu === 'theme' && (
            <div className="popover-menu theme-menu" role="menu" aria-label="Color themes">
              <div className="popover-section-label">Theme</div>
              {THEME_CHOICES.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={themePreference === choice.id}
                  className="popover-item"
                  onClick={() => {
                    onThemeChange(choice.id);
                    setOpenMenu(null);
                  }}
                >
                  <span className="popover-item-left">
                    <span className="theme-swatches" aria-hidden="true">
                      {choice.swatches.map((hex, idx) => (
                        <span key={idx} className="theme-swatch" style={{ background: hex }} />
                      ))}
                    </span>
                    <span>{choice.label}</span>
                  </span>
                  {themePreference === choice.id && <CheckIcon />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="popover-anchor">
        <button
          type="button"
          className={`btn icon-only ${openMenu === 'view' ? 'active' : ''}`}
          aria-expanded={openMenu === 'view'}
          aria-label="View options"
          title="View options"
          onClick={() => toggleMenu('view')}
        >
          <SlidersIcon />
        </button>

        {openMenu === 'view' && (
          <div className="popover-menu" role="menu" aria-label="View options">
            {onLabelModeChange && (
              <>
                <div className="popover-section-label">Ref labels</div>
                {(['on', 'hover', 'off'] as LabelMode[]).map((mode) => {
                  const label = mode === 'on' ? 'Always show' : mode === 'hover' ? 'On hover' : 'Hidden';
                  return (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={labelMode === mode}
                      className="popover-item"
                      onClick={() => {
                        onLabelModeChange(mode);
                        setOpenMenu(null);
                      }}
                    >
                      <span>{label}</span>
                      {labelMode === mode && <CheckIcon />}
                    </button>
                  );
                })}
                <div className="popover-sep" />
              </>
            )}

            {onToggleTags && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showTags}
                className="popover-item"
                onClick={() => {
                  onToggleTags();
                  setOpenMenu(null);
                }}
              >
                <span className="popover-item-left">
                  <TagIcon />
                  <span>Show tags</span>
                </span>
                {showTags && <CheckIcon />}
              </button>
            )}

            {onToggleMinimap && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showMinimap}
                className="popover-item"
                onClick={() => {
                  onToggleMinimap();
                  setOpenMenu(null);
                }}
              >
                <span className="popover-item-left">
                  <MapIcon />
                  <span>Minimap</span>
                </span>
                <span className="popover-item-left">
                  {showMinimap && <CheckIcon />}
                  <span className="kbd">M</span>
                </span>
              </button>
            )}

            {onToggleFullscreen && (
              <button
                type="button"
                role="menuitem"
                className="popover-item"
                onClick={() => {
                  onToggleFullscreen();
                  setOpenMenu(null);
                }}
              >
                <span className="popover-item-left">
                  {fullscreen ? <CollapseIcon /> : <ExpandIcon />}
                  <span>{fullscreen ? 'Exit full screen' : 'Full screen'}</span>
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="popover-anchor">
        <button
          type="button"
          className={`btn icon-only ${openMenu === 'more' ? 'active' : ''}`}
          aria-expanded={openMenu === 'more'}
          aria-label="More actions"
          title="Export and more"
          onClick={() => toggleMenu('more')}
        >
          <MoreIcon />
        </button>

        {openMenu === 'more' && (
          <div className="popover-menu" role="menu" aria-label="Export actions">
            <div className="popover-section-label">Export</div>
            <button
              type="button"
              role="menuitem"
              className="popover-item"
              onClick={() => {
                onExportSvg();
                setOpenMenu(null);
              }}
            >
              <span className="popover-item-left">
                <DownloadIcon />
                <span>Export SVG</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="popover-item"
              onClick={() => {
                onExportPng();
                setOpenMenu(null);
              }}
            >
              <span className="popover-item-left">
                <DownloadIcon />
                <span>Export PNG</span>
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
