import type { LayoutMode } from '../../src/graphLayout';

export type LabelMode = 'on' | 'hover' | 'off';

export interface AuthorOption {
  key: string;
  name: string;
  color: string;
  count: number;
}

export interface ToolbarProps {
  search: string;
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
  layoutMode?: LayoutMode;
  onLayoutModeChange?: (mode: LayoutMode) => void;
  labelMode?: LabelMode;
  onLabelModeChange?: (mode: LabelMode) => void;
  showTags?: boolean;
  onToggleTags?: () => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

export function Toolbar({
  search,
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
  layoutMode = 'branch',
  onLayoutModeChange,
  labelMode = 'on',
  onLabelModeChange,
  showTags = true,
  onToggleTags,
  fullscreen = false,
  onToggleFullscreen,
}: ToolbarProps) {
  const filterCount = authorFilter.size + branchFilter.size + (dateFrom || dateTo ? 1 : 0);
  const visibleBranches = branches.slice(0, 400);

  return (
    <div className="toolbar">
      <div className="brand">
        <div className="brand-mark">⌥</div>
        <div className="brand-text">
          <div className="brand-title">Git Network Live</div>
          <div className="live-row">
            <span className={`live-dot ${live ? 'on' : ''}`} />
            <span className="live-label">{live ? 'LIVE' : 'PAUSED'}</span>
            <span className="muted">
              {lastUpdate ? `updated ${new Date(lastUpdate).toLocaleTimeString()}` : 'starting…'}
            </span>
          </div>
        </div>
      </div>

      <div className="search-wrap">
        <span className="search-icon">⌕</span>
        <input
          className="search-input"
          type="search"
          value={search}
          placeholder="Search SHA, message, author, ref…"
          onInput={(event) => onSearchChange((event.target as HTMLInputElement).value)}
          spellcheck={false}
        />
      </div>

      {onLayoutModeChange && (
        <div className="mode-toggle" role="group" aria-label="Graph layout mode">
          <button
            type="button"
            className={layoutMode === 'branch' ? 'active' : ''}
            onClick={() => onLayoutModeChange('branch')}
            title="GitHub-style branch rails with author-colored nodes"
          >
            Branch
          </button>
          <button
            type="button"
            className={layoutMode === 'author' ? 'active' : ''}
            onClick={() => onLayoutModeChange('author')}
            title="Author swimlanes with parallel branch sub-lanes"
          >
            Author
          </button>
        </div>
      )}

      {onLabelModeChange && (
        <div className="mode-toggle" role="group" aria-label="Ref label display mode">
          <button
            type="button"
            className={labelMode === 'on' ? 'active' : ''}
            onClick={() => onLabelModeChange('on')}
            title="Smart labels: top rail upward, lower rails downward"
          >
            Labels
          </button>
          <button
            type="button"
            className={labelMode === 'hover' ? 'active' : ''}
            onClick={() => onLabelModeChange('hover')}
            title="Compact dots; show horizontal names on hover"
          >
            Hover
          </button>
          <button
            type="button"
            className={labelMode === 'off' ? 'active' : ''}
            onClick={() => onLabelModeChange('off')}
            title="Hide all branch and tag labels"
          >
            Off
          </button>
        </div>
      )}

      {onToggleTags && (
        <button
          type="button"
          className={`btn tag-toggle ${showTags ? 'active' : ''}`}
          onClick={onToggleTags}
          title={showTags ? 'Hide version tags' : 'Show version tags'}
        >
          ◆ Tags
        </button>
      )}

      <button className={`chip-button ${filterCount > 0 ? 'active' : ''}`} onClick={onToggleFilters}>
        Filters
        {filterCount > 0 && <span className="count-badge">{filterCount}</span>}
      </button>

      <div className="toolbar-spacer" />

      <button className="btn" onClick={onFetch} title="Fetch all remotes and prune">
        Fetch all
      </button>
      <button className="btn" onClick={onFocusLatest} title="Scroll to the newest commit">
        Latest
      </button>
      <button className="btn" onClick={onExportSvg} title="Export graph as SVG">
        SVG
      </button>
      <button className="btn" onClick={onExportPng} title="Export graph as PNG">
        PNG
      </button>
      {onToggleFullscreen && (
        <button
          className={`btn ${fullscreen ? 'active' : ''}`}
          onClick={onToggleFullscreen}
          title={fullscreen ? 'Exit full screen' : 'Full screen'}
        >
          {fullscreen ? '⤡' : '⛶'} Full
        </button>
      )}

      {showFilters && (
        <div className="filter-panel">
          <div className="filter-head">
            <span>Filters</span>
            <button className="btn tiny" onClick={onResetFilters}>
              Reset
            </button>
          </div>

          <div className="filter-group">
            <div className="filter-label">Developers</div>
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
            <div className="filter-label">Branches / tags</div>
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
            <div className="filter-label">Date range</div>
            <div className="date-row">
              <input
                type="date"
                value={dateFrom}
                onChange={(event) => onDateFrom((event.target as HTMLInputElement).value)}
              />
              <span className="muted">→</span>
              <input
                type="date"
                value={dateTo}
                onChange={(event) => onDateTo((event.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          <div className="filter-footer">
            Showing {loadedCommits}/{totalCommits} commits loaded
          </div>
        </div>
      )}
    </div>
  );
}
