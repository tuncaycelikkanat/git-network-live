import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Commit, FileChange, ThemePreference, Viewport } from '../src/types';
import { buildGraphLayout } from '../src/graphLayout';
import type { MenuTarget, PaneProps, RevealRequest } from './contracts';
import { CommitList } from './components/CommitList';
import { ContextMenu } from './components/ContextMenu';
import { DetailsPanel, type DetailsContent } from './components/DetailsPanel';
import { DockPanel } from './components/DockPanel';
import { FindingsPanel } from './components/FindingsPanel';
import { Minimap } from './components/Minimap';
import { OperationBanner } from './components/OperationBanner';
import { ShortcutHelp } from './components/ShortcutHelp';
import { Splitter } from './components/Splitter';
import { Message, SkeletonRows } from './components/States';
import { SettingsPanel } from './components/SettingsPanel';
import { StatusLine } from './components/StatusLine';
import { Toast } from './components/Toast';
import { Toolbar, type AuthorOption, type RefOption } from './components/Toolbar';
import { reachableFrom, useCommitFilters } from './hooks/useCommitFilters';
import { styleLayout, styleSpec } from './graphStyles';
import { measureText } from './measure';
import { useCommitSizes } from './hooks/useCommitSizes';
import { useExport } from './hooks/useExport';
import { useFindings } from './hooks/useFindings';
import { useForecasts } from './hooks/useForecasts';
import { useHistorySearch } from './hooks/useHistorySearch';
import { useHost } from './hooks/useHost';
import { useMatches } from './hooks/useMatches';
import { usePaneSizes } from './hooks/usePaneSizes';
import { useRepository } from './hooks/useRepository';
import { useSelection } from './hooks/useSelection';
import { useShortcuts } from './hooks/useShortcuts';
import { useToast } from './hooks/useToast';
import { NO_FILTERS, useViewPrefs } from './hooks/useViewPrefs';
import {
  busyReason,
  commitMenu,
  fileMenu,
  refMenu,
  stashMenu,
  workingMenu,
  type MenuContext,
  type MenuEntry,
} from './menus';
import { NetworkCanvas } from './NetworkCanvas';
import { applyThemeToDocument, normalizeThemePreference, resolveEffectiveTheme } from './theme';
import { shortSha } from './utils';

interface OpenMenu {
  x: number;
  y: number;
  title: string;
  code?: string;
  entries: MenuEntry[];
}

const REF_ORDER = { local: 0, remote: 1, tag: 2 } as const;

/** Loaded commits, then older ones that search found or that are pinned because they are selected. */
function withOlder(commits: Commit[], older: Commit[]): Commit[] {
  if (older.length === 0) return commits;
  const known = new Set(commits.map((commit) => commit.sha));
  const extra: Commit[] = [];
  for (const commit of older) {
    if (known.has(commit.sha)) continue;
    known.add(commit.sha);
    extra.push(commit);
  }
  return extra.length > 0 ? [...commits, ...extra.sort((a, b) => b.date - a.date)] : commits;
}

export function App() {
  const host = useHost();
  const repo = useRepository(host);
  const { commits, data, config, working } = repo;
  const headSha = data?.headSha ?? null;
  const currentBranch = data?.branch ?? null;
  const [prefs, patchPrefs] = useViewPrefs(host, repo.currentRepo ?? data?.repoName ?? '');
  const findings = useFindings(host);
  const { toast, show: showToast, close: closeToast, act } = useToast(host, working, data !== null);
  const forecasts = useForecasts(host, { commits, headSha, branch: currentBranch, forecast: repo.forecast });

  // ---------- commits, search and selection ----------

  const [search, setSearch] = useState('');
  const query = search.trim();
  const history = useHistorySearch(host, { query, commits, hasMore: data?.hasMore ?? false, branches: prefs.branches });
  const pinned = useRef<Commit[]>([]);
  const knownCommits = useMemo(
    () => withOlder(commits, [...(history.results?.commits ?? []), ...pinned.current]),
    [commits, history.results],
  );
  const selection = useSelection(host, knownCommits);
  const { selectedSha, compareA, compareB, comparing, clear: clearSelection } = selection;
  const { listCommits, loadedCommits, loaded } = useCommitFilters({ commits, knownCommits, prefs });

  // Loaded commits are never pinned, so one that leaves the repository (an amend, for example) leaves the view too.
  pinned.current = knownCommits.filter(
    (commit) => !loaded.has(commit.sha) && [selectedSha, compareA, compareB].includes(commit.sha),
  );

  const bySha = useMemo(() => new Map(knownCommits.map((commit) => [commit.sha, commit])), [knownCommits]);
  const childrenOf = useMemo(() => {
    const map = new Map<string, Commit[]>();
    for (const commit of knownCommits) {
      for (const parent of commit.parents) {
        const list = map.get(parent);
        if (list) list.push(commit);
        else map.set(parent, [commit]);
      }
    }
    return map;
  }, [knownCommits]);
  const headHistory = useMemo(() => reachableFrom(commits, (commit) => commit.sha === headSha), [commits, headSha]);

  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const revealCommit = useCallback((sha: string, ifHidden = true) => {
    setReveal((previous) => ({ sha, seq: (previous?.seq ?? 0) + 1, ifHidden }));
  }, []);

  const { matches, matchCount, activeMatch, activeIndex, step } = useMatches({
    query,
    commits: listCommits,
    historyCommits: history.results?.commits,
    selectedSha,
    onReveal: revealCommit,
  });
  const olderMatches = useMemo(
    () => (matches ? [...matches].filter((sha) => !loaded.has(sha)).length : 0),
    [matches, loaded],
  );
  const filtered = Boolean(prefs.branches.length || prefs.authors.length || prefs.dateFrom || prefs.dateTo);
  const clearFilters = useCallback(() => patchPrefs(NO_FILTERS), [patchPrefs]);
  const rows = useMemo(
    () => (prefs.onlyMatches && matches ? listCommits.filter((commit) => matches.has(commit.sha)) : listCommits),
    [listCommits, matches, prefs.onlyMatches],
  );

  // ---------- theme ----------

  const [themePreference, setThemePreference] = useState<ThemePreference>('auto');
  useEffect(() => {
    if (config) setThemePreference(normalizeThemePreference(config.theme));
  }, [config]);
  const hostThemeKind = config?.hostThemeKind;
  const theme = useMemo(() => resolveEffectiveTheme(themePreference, hostThemeKind), [themePreference, hostThemeKind]);
  useEffect(() => applyThemeToDocument(themePreference, hostThemeKind), [themePreference, hostThemeKind]);

  // ---------- network ----------

  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, k: 1 });
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 600 });
  const [latestToken, setLatestToken] = useState(0);
  useEffect(() => {
    if (repo.loads === 0) return;
    // A full load can be another repository, so nothing about the old commits applies.
    setLatestToken((token) => token + 1);
    setSearch('');
    clearSelection();
  }, [repo.loads, clearSelection]);

  const { graphStyle, showTags } = prefs;
  const buildLayout = useCallback(
    () =>
      buildGraphLayout(loadedCommits, {
        layoutMode: prefs.layoutMode,
        showRemoteRefs: config?.showRemoteRefs ?? true,
        dedupeTrackingRefs: config?.dedupeTrackingRefs ?? true,
        minSlotPx: 40,
      }),
    [loadedCommits, prefs.layoutMode, config?.showRemoteRefs, config?.dedupeTrackingRefs],
  );
  const networkVisible = prefs.view !== 'list';
  const plainLayout = useMemo(() => (networkVisible ? buildLayout() : null), [networkVisible, buildLayout]);
  const layout = useMemo(
    () => plainLayout && styleLayout(plainLayout, graphStyle, { showTags, measure: measureText }),
    [plainLayout, graphStyle, showTags],
  );
  const [pendingExport, setPendingExport] = useState<'svg' | 'png' | null>(null);
  const needsSizes = styleSpec(graphStyle).sizes === true;
  const { sizes: commitSizes, complete: sizesComplete } = useCommitSizes(
    host,
    loadedCommits,
    needsSizes && (networkVisible || pendingExport !== null),
    // A full load can drop a request that is still running, so it starts over as well.
    `${repo.currentRepo}\n${repo.loads}`,
  );
  const exportNetwork = useExport(host, {
    getLayout: () => layout ?? styleLayout(buildLayout(), graphStyle, { showTags, measure: measureText }),
    options: {
      dark: theme.isDark,
      palette: theme.palette,
      showTags,
      headSha,
      currentBranch,
      forecasts,
      graphStyle,
      sizes: commitSizes,
    },
    onError: (message) => showToast(message, 'error'),
  });
  // The picture shows how big each commit is, so it waits until all of them are counted.
  const mayExport = !needsSizes || sizesComplete;
  useEffect(() => {
    if (!pendingExport || !mayExport) return;
    setPendingExport(null);
    void exportNetwork(pendingExport);
  }, [pendingExport, mayExport, exportNetwork]);
  const startExport = (format: 'svg' | 'png') => {
    if (!mayExport) showToast('Counting changed lines for the picture…');
    setPendingExport(format);
  };

  // ---------- details and health ----------

  /** Takes the place of the commit details while it is open. */
  const [panel, setPanel] = useState<'health' | 'settings' | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const panesRef = useRef<HTMLDivElement>(null);
  const sizes = usePaneSizes(prefs, patchPrefs, panesRef, panel !== null);
  const selectedCommit = selectedSha ? (bySha.get(selectedSha) ?? null) : null;
  const detailsOpen = !panel && Boolean(comparing || selectedCommit || (selection.workingSelected && working));
  const dockOpen = panel !== null || detailsOpen;

  // Opening the dock shrinks the panes, which can push the selected commit out of view.
  const selectedRef = useRef(selectedSha);
  selectedRef.current = selectedSha;
  useEffect(() => {
    if (!dockOpen) return;
    const frame = requestAnimationFrame(() => selectedRef.current && revealCommit(selectedRef.current));
    return () => cancelAnimationFrame(frame);
  }, [dockOpen, sizes.dock, revealCommit]);

  const focusPane = () =>
    panesRef.current?.querySelector<HTMLElement>('[tabindex="0"]:not([role="separator"])')?.focus();

  const closeDock = () => {
    const hadFocus = document.activeElement?.closest('.dock') !== null;
    if (panel) setPanel(null);
    else clearSelection();
    if (hadFocus) focusPane();
  };

  const { select, selectWorking, toggleCompare, compare } = selection;
  const selectCommit = useCallback(
    (sha: string, toggle: boolean) => {
      setPanel(null);
      if (toggle) {
        toggleCompare(sha);
        return;
      }
      select(sha);
      revealCommit(sha);
    },
    [select, toggleCompare, revealCommit],
  );
  const openDetails = useCallback(
    (sha: string) => {
      if (selectedRef.current !== sha || comparing) selectCommit(sha, false);
      setPanel(null);
      setFocusToken((token) => token + 1);
    },
    [selectCommit, comparing],
  );
  const openWorking = useCallback(() => {
    setPanel(null);
    selectWorking();
  }, [selectWorking]);
  const openCompare = (a: string, b: string) => {
    setPanel(null);
    compare(a, b);
  };

  /** Follows a link to a commit that may be filtered out or not loaded. */
  const goTo = (prefix: string, keepPanel = false) => {
    const target = bySha.get(prefix) ?? knownCommits.find((commit) => commit.sha.startsWith(prefix));
    if (!target) {
      showToast(`${shortSha(prefix)} is not among the loaded commits`, 'info', {
        label: 'Search for it',
        run: () => setSearch(prefix),
      });
      return;
    }
    select(target.sha);
    if (!keepPanel) setPanel(null);
    if (rows.some((commit) => commit.sha === target.sha)) {
      revealCommit(target.sha);
    } else {
      showToast(`${shortSha(target.sha)} is hidden by the filters`, 'info', {
        label: 'Show all commits',
        run: () => {
          patchPrefs({ ...NO_FILTERS, onlyMatches: false });
          revealCommit(target.sha);
        },
      });
    }
  };

  /** Leaves only the commits that were made under the given `Name <email>` identities. */
  const showIdentities = (identities: string[]) => {
    const wanted = new Set(identities);
    const keys = new Set(
      knownCommits
        .filter(({ identity, authorName, authorEmail }) =>
          wanted.has(identity ?? (authorEmail ? `${authorName} <${authorEmail}>` : authorName)),
        )
        .map((commit) => commit.authorKey),
    );
    if (keys.size === 0) showToast('None of their commits are loaded');
    else patchPrefs({ ...NO_FILTERS, onlyMatches: false, authors: [...keys] });
  };

  const showHead = () => {
    if (headSha && rows.some((commit) => commit.sha === headSha)) revealCommit(headSha, false);
    else if (headSha) goTo(headSha);
  };

  // ---------- hover ----------

  const [hoveredSha, setHoveredSha] = useState<string | null>(null);

  // ---------- menus ----------

  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(
      () => showToast(`${what} copied`),
      () => showToast(`Could not copy: the clipboard is not available`, 'error'),
    );
  };
  const menuContext: MenuContext = {
    currentBranch,
    headSha,
    working,
    forecasts,
    markedSha: comparing ? null : (compareA ?? compareB),
    inHead: (sha) => headHistory.has(sha),
    post: host.post,
    act,
    copy,
    openDetails,
    openWorking,
    compare: openCompare,
    mark: toggleCompare,
  };
  const latestMenuContext = useRef(menuContext);
  latestMenuContext.current = menuContext;

  const onMenu = useCallback((target: MenuTarget, x: number, y: number) => {
    const context = latestMenuContext.current;
    if (target.type === 'commit') {
      const { sha, subject } = target.commit;
      setMenu({ x, y, code: shortSha(sha), title: subject, entries: commitMenu(target.commit, context) });
    } else if (target.type === 'ref') {
      setMenu({ x, y, title: target.ref.name, entries: refMenu(target.ref, context) });
    } else if (target.type === 'stash') {
      const stash = context.working?.stashes.find((item) => item.sha === target.sha);
      if (stash) setMenu({ x, y, title: stash.message, entries: stashMenu(stash, context) });
    } else {
      setMenu({ x, y, title: 'Uncommitted changes', entries: workingMenu(context) });
    }
  }, []);

  const [helpOpen, setHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  // ---------- keyboard ----------

  const searchRef = useRef<HTMLInputElement>(null);
  const stepMatch = (direction: 1 | -1) => {
    const sha = step(direction);
    if (!sha) return;
    revealCommit(sha);
    // An open panel follows the search; a closed one stays closed.
    if (detailsOpen && !comparing) select(sha);
  };
  const setLayoutMode = (layoutMode: typeof prefs.layoutMode) => patchPrefs({ layoutMode });

  useShortcuts({
    focusSearch: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
    stepMatch,
    escape: () => {
      if (menu) closeMenu();
      else if (helpOpen) closeHelp();
      else if (dockOpen) closeDock();
      else if (compareA || compareB) selection.clearCompare();
      else if (search) setSearch('');
    },
    toggleHelp: () => setHelpOpen((open) => !open),
    toggleAuthorLayout: () => setLayoutMode(prefs.layoutMode === 'author' ? 'branch' : 'author'),
    toggleMinimap: () => patchPrefs({ showMinimap: !prefs.showMinimap }),
  });

  // ---------- toolbar data ----------

  const authors = useMemo<AuthorOption[]>(() => {
    const map = new Map<string, AuthorOption>();
    for (const commit of commits) {
      const existing = map.get(commit.authorKey);
      if (existing) existing.count += 1;
      else {
        map.set(commit.authorKey, {
          key: commit.authorKey,
          name: commit.authorName,
          color: theme.isDark ? commit.authorColor : commit.authorColorLight,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [commits, theme.isDark]);

  const refs = useMemo<RefOption[]>(() => {
    const map = new Map<string, RefOption>();
    for (const commit of commits) {
      for (const name of commit.refs) map.set(name, { name, kind: commit.refKinds?.[name] ?? 'local' });
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        REF_ORDER[a.kind] - REF_ORDER[b.kind] ||
        Number(b.name === currentBranch) - Number(a.name === currentBranch) ||
        a.name.localeCompare(b.name),
    );
  }, [commits, currentBranch]);

  const [highlightedAuthor, setHighlightedAuthor] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const toggleFullscreen = () => {
    setFullscreen(!fullscreen);
    host.post({ type: 'toggleFullscreen' });
  };

  // Every hook above listens before the host is told to start.
  useLayoutEffect(() => host.post({ type: 'ready' }), [host]);

  // ---------- panes ----------

  const paneProps: Omit<PaneProps, 'commits' | 'onHover'> = {
    headSha,
    currentBranch,
    selectedSha,
    compareA,
    compareB,
    hoveredSha,
    matches,
    activeMatch,
    reveal,
    forecasts,
    dark: theme.isDark,
    palette: theme.palette,
    showTags: prefs.showTags,
    onSelect: selectCommit,
    onOpenDetails: openDetails,
    onMenu,
    hasMore: data?.hasMore ?? false,
    loadingMore: repo.loadingMore,
    onLoadMore: repo.loadMore,
  };

  const laneColors = useMemo(
    () =>
      layout &&
      new Map(
        Array.from(layout.nodes.values(), (node) => [node.sha, theme.isDark ? node.railColor : node.railColorLight]),
      ),
    [layout, theme.isDark],
  );

  const networkPane = layout && (
    <div
      className="pane network-pane"
      style={prefs.view === 'split' ? { flex: `0 0 ${prefs.splitRatio * 100}%` } : undefined}
    >
      {loadedCommits.length === 0 ? (
        <NoCommits filtered={filtered} onClearFilters={clearFilters} />
      ) : (
        <NetworkCanvas
          {...paneProps}
          commits={loadedCommits}
          onHover={setHoveredSha}
          layout={layout}
          viewport={viewport}
          onViewportChange={setViewport}
          onSizeChange={setCanvasSize}
          highlightedAuthor={highlightedAuthor}
          latestToken={latestToken}
          graphStyle={graphStyle}
          wheel={prefs.wheel}
          sizes={commitSizes}
        />
      )}
      {prefs.showMinimap && loadedCommits.length > 0 && (
        <Minimap
          layout={layout}
          viewport={viewport}
          viewSize={canvasSize}
          dark={theme.isDark}
          palette={theme.palette}
          onViewportChange={setViewport}
        />
      )}
    </div>
  );

  const listPane = prefs.view !== 'network' && (
    <div className="pane list-pane">
      {rows.length > 0 ? (
        <CommitList
          {...paneProps}
          commits={rows}
          onHover={setHoveredSha}
          working={working}
          workingSelected={selection.workingSelected}
          onSelectWorking={openWorking}
          colors={laneColors ?? undefined}
        />
      ) : (
        <Message
          title={history.pending ? 'Searching older commits…' : 'No matches'}
          detail={history.pending ? undefined : `No commit matches “${query}”.`}
        >
          <button type="button" className="btn outline" onClick={() => setSearch('')}>
            Clear search
          </button>
        </Message>
      )}
    </div>
  );

  const errorButtons = (
    <>
      <button type="button" className="btn outline" onClick={repo.retry}>
        Retry
      </button>
      <button type="button" className="btn outline" onClick={() => host.post({ type: 'showLog' })}>
        Show log
      </button>
    </>
  );

  let content;
  if (repo.loading) {
    content = <SkeletonRows label="Loading repository" />;
  } else if (!data) {
    content = (
      <Message title="Could not load the repository" detail={repo.loadError ?? undefined}>
        {errorButtons}
      </Message>
    );
  } else if (commits.length === 0) {
    content = (
      <Message title="No commits yet" detail="The graph appears after the first commit.">
        <button type="button" className="btn outline" onClick={() => host.post({ type: 'openScm' })}>
          Open Source Control
        </button>
      </Message>
    );
  } else if (listCommits.length === 0) {
    content = <NoCommits filtered={filtered} onClearFilters={clearFilters} />;
  } else {
    content = (
      <>
        {networkPane}
        {prefs.view === 'split' && <Splitter {...sizes.split} />}
        {listPane}
      </>
    );
  }

  const subjectOf = (sha: string) => bySha.get(sha)?.subject;
  const detailsContent = (): DetailsContent | null => {
    if (comparing) {
      return {
        kind: 'compare',
        a: compareA!,
        b: compareB!,
        subjectOf,
        onSwap: () => compare(compareB!, compareA!),
      };
    }
    if (selection.workingSelected && working) {
      return {
        kind: 'working',
        working,
        onOpenChange: (file) => host.post({ type: 'openChange', path: file.path, state: file.state }),
        onStash: () => act({ kind: 'stashPush' }),
        onOpenScm: () => host.post({ type: 'openScm' }),
        onStashMenu: (stash, x, y) =>
          setMenu({ x, y, title: stash.message, entries: stashMenu(stash, latestMenuContext.current) }),
        onOpenWorktree: (path) => act({ kind: 'openWorktree', path }),
        onRemoveWorktree: (path) => act({ kind: 'removeWorktree', path }),
      };
    }
    if (!selectedCommit) return null;
    const web = Boolean(working?.webUrl);
    const { sha } = selectedCommit;
    return {
      kind: 'commit',
      commit: selectedCommit,
      children: childrenOf.get(sha) ?? [],
      subjectOf,
      isHead: sha === headSha,
      dark: theme.isDark,
      onGoTo: goTo,
      onCopySha: (value) => copy(value, 'SHA'),
      onOpenIssue: web ? (value) => host.post({ type: 'openWeb', page: 'issue', value }) : null,
      onOpenWeb: web ? () => host.post({ type: 'openWeb', page: 'commit', value: sha }) : null,
    };
  };
  const openFile = (path: string) => host.post({ type: 'openFile', path });
  const copyPath = (path: string) => copy(path, 'Path');
  const openDiff = (a: string, b: string, file: FileChange) =>
    host.post({
      type: 'openDiff',
      a,
      b,
      path: file.path,
      oldPath: file.oldPath,
      title: `${file.path.slice(-440)} (${shortSha(a)} → ${shortSha(b)})`,
    });
  const details = detailsOpen ? detailsContent() : null;

  return (
    <div className="app">
      <Toolbar
        repos={repo.repos}
        currentRepo={repo.currentRepo}
        onSelectRepo={repo.selectRepo}
        branch={currentBranch}
        headSha={headSha}
        working={working}
        onShowHead={showHead}
        onAction={act}
        onFetch={() => host.post({ type: 'fetch' })}
        refs={refs}
        branchFilter={prefs.branches}
        onBranchFilter={(branches) => patchPrefs({ branches })}
        authors={authors}
        authorFilter={prefs.authors}
        onAuthorFilter={(keys) => patchPrefs({ authors: keys })}
        onHighlightAuthor={setHighlightedAuthor}
        dateFrom={prefs.dateFrom}
        dateTo={prefs.dateTo}
        onDates={patchPrefs}
        search={{
          inputRef: searchRef,
          value: search,
          onChange: setSearch,
          matchCount,
          activeIndex,
          pending: history.pending,
          onStep: stepMatch,
          onlyMatches: prefs.onlyMatches,
          onlyMatchesDisabled: prefs.view === 'network' ? 'Only matches applies to the list' : undefined,
          onOnlyMatchesChange: (onlyMatches) => patchPrefs({ onlyMatches }),
        }}
        view={prefs.view}
        onViewChange={(view) => patchPrefs({ view })}
        problemCount={findings.problemCount}
        healthOpen={panel === 'health'}
        onToggleHealth={() => setPanel(panel === 'health' ? null : 'health')}
        settingsOpen={panel === 'settings'}
        onToggleSettings={() => setPanel(panel === 'settings' ? null : 'settings')}
        onShowWorking={openWorking}
        onExportSvg={() => startExport('svg')}
        onExportPng={() => startExport('png')}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        onShowShortcuts={() => setHelpOpen(true)}
      />

      {data && repo.loadError && (
        <div className="banner error" role="alert">
          <span className="banner-text">Could not refresh: {repo.loadError}</span>
          <span className="banner-actions">{errorButtons}</span>
        </div>
      )}
      <OperationBanner working={working} headSha={headSha} onAction={act} onShowFiles={openWorking} />

      <div className={`main dock-${sizes.dock}`}>
        <div ref={panesRef} className="panes">
          {content}
        </div>
        {dockOpen && <Splitter {...sizes.details} />}
        {dockOpen && (
          <div className="dock-slot" style={sizes.dockStyle}>
            {panel === 'settings' ? (
              <DockPanel title="Settings" focusToken={focusToken} onClose={closeDock}>
                <SettingsPanel
                  wheel={prefs.wheel}
                  onWheelChange={(wheel) => patchPrefs({ wheel })}
                  layoutMode={prefs.layoutMode}
                  onLayoutModeChange={setLayoutMode}
                  graphStyle={graphStyle}
                  onGraphStyleChange={(style) => patchPrefs({ graphStyle: style })}
                  dark={theme.isDark}
                  theme={themePreference}
                  onThemeChange={(next) => {
                    setThemePreference(next);
                    host.post({ type: 'setTheme', theme: next });
                  }}
                  showTags={prefs.showTags}
                  onShowTagsChange={(showTags) => patchPrefs({ showTags })}
                  showMinimap={prefs.showMinimap}
                  onShowMinimapChange={(showMinimap) => patchPrefs({ showMinimap })}
                />
              </DockPanel>
            ) : panel === 'health' ? (
              <DockPanel title="Repository health" focusToken={focusToken} onClose={closeDock}>
                <FindingsPanel
                  findings={findings.findings}
                  suppressed={findings.suppressed}
                  deepScanned={findings.deepScanned}
                  deepScanning={findings.deepScanning}
                  deepSkipped={findings.deepSkipped}
                  onRunDeepScan={findings.runDeepScan}
                  branchTips={findings.branchTips}
                  onFocusSha={(sha) => goTo(sha, true)}
                  onOpenFile={(file) => host.post({ type: 'openFound', ...file })}
                  onShowIdentities={showIdentities}
                  onCleanup={() => act({ kind: 'cleanupBranches' })}
                  cleanupDisabled={busyReason(working)}
                  onSuppress={findings.suppress}
                  onUnsuppress={findings.unsuppress}
                />
              </DockPanel>
            ) : details ? (
              <DetailsPanel
                content={details}
                files={selection.files.files}
                filesError={selection.files.error}
                fileTree={prefs.fileTree}
                onFileTreeChange={(fileTree) => patchPrefs({ fileTree })}
                focusToken={focusToken}
                onClose={closeDock}
                onOpenDiff={openDiff}
                onOpenFile={openFile}
                onCopyPath={copyPath}
                onFileMenu={(file, diff, x, y) =>
                  setMenu({ x, y, title: file.path, entries: fileMenu(file, { openDiff: diff, openFile, copyPath }) })
                }
              />
            ) : null}
          </div>
        )}
      </div>

      {data && !repo.loading && commits.length > 0 && (
        <StatusLine
          shown={listCommits.length}
          loaded={data.loadedCommits}
          total={data.totalCommits}
          filtered={filtered}
          onClearFilters={clearFilters}
          markedSha={comparing ? null : (compareA ?? compareB)}
          onClearMark={selection.clearCompare}
          search={
            history.active && (history.pending || history.results)
              ? {
                  pending: history.pending,
                  failed: history.results?.failed ?? false,
                  truncated: history.results?.truncated ?? false,
                  olderMatches,
                }
              : null
          }
          onShowInList={prefs.view === 'network' ? () => patchPrefs({ view: 'split' }) : null}
        />
      )}

      {menu && (
        <ContextMenu
          key={`${menu.x}:${menu.y}:${menu.title}`}
          x={menu.x}
          y={menu.y}
          title={menu.title}
          code={menu.code}
          entries={menu.entries}
          onClose={closeMenu}
        />
      )}
      {helpOpen && <ShortcutHelp onClose={closeHelp} />}
      {toast && <Toast key={toast.id} toast={toast} onClose={closeToast} />}
    </div>
  );
}

function NoCommits({ filtered, onClearFilters }: { filtered: boolean; onClearFilters: () => void }) {
  if (!filtered) return <Message title="No commits to show" />;
  return (
    <Message title="No commits match the filters" detail="Older commits that are not loaded may still match.">
      <button type="button" className="btn outline" onClick={onClearFilters}>
        Clear filters
      </button>
    </Message>
  );
}
