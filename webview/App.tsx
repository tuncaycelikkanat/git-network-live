import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  Commit,
  ExtensionSettings,
  FileChange,
  HostThemeKind,
  HostToWebview,
  ThemePreference,
  Viewport,
  WebviewToHost,
} from '../src/types';
import { buildGraphLayout, type LayoutCommit, type LayoutMode } from '../src/graphLayout';
import { Toolbar, type AuthorOption, type LabelMode } from './components/Toolbar';
import { NetworkCanvas } from './NetworkCanvas';
import { Minimap } from './components/Minimap';
import { Tooltip } from './components/Tooltip';
import { CommitDrawer } from './components/CommitDrawer';
import { ContextMenu, type ContextAction } from './components/ContextMenu';
import { FindingsPanel } from './components/FindingsPanel';
import type { Finding } from '../src/findings';
import { buildSvg, exportPng } from './export';
import { applyThemeToDocument, normalizeThemePreference, resolveEffectiveTheme } from './theme';
import { blobToBase64, formatDate, initials } from './utils';

interface VsCodeApi {
  postMessage(message: WebviewToHost): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface Toast {
  id: number;
  message: string;
  level: 'info' | 'warn' | 'error';
}

interface ContextMenuState {
  x: number;
  y: number;
  commit: Commit;
  targetRef: string;
}

export function App() {
  const vscode = useRef<VsCodeApi | null>(null);
  if (!vscode.current) vscode.current = acquireVsCodeApi();

  const [config, setConfig] = useState<ExtensionSettings | null>(null);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [totalCommits, setTotalCommits] = useState(0);
  const [loadedCommits, setLoadedCommits] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [headSha, setHeadSha] = useState<string | null>(null);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);

  const [search, setSearch] = useState('');
  const [authorFilter, setAuthorFilter] = useState<Set<string>>(new Set());
  const [branchFilter, setBranchFilter] = useState<Set<string>>(new Set());
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showFindings, setShowFindings] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [suppressedIds, setSuppressedIds] = useState<Set<string>>(new Set());
  const [showAuthors, setShowAuthors] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('branch');
  const [labelMode, setLabelMode] = useState<LabelMode>('on');
  const [showTags, setShowTags] = useState(true);
  const [highlightedAuthor, setHighlightedAuthor] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [compareA, setCompareA] = useState<string | null>(null);
  const [compareB, setCompareB] = useState<string | null>(null);
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [compareFiles, setCompareFiles] = useState<FileChange[] | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  const [hovered, setHovered] = useState<{ commit: Commit | null; x: number; y: number }>({
    commit: null,
    x: 0,
    y: 0,
  });
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, k: 1 });
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 600 });
  const [focusToken, setFocusToken] = useState(0);
  const [focusTarget, setFocusTarget] = useState<{ sha: string; seq: number } | null>(null);
  const [fitToken, setFitToken] = useState(1);
  const [themePreference, setThemePreference] = useState<ThemePreference>('auto');
  const [hostThemeKind, setHostThemeKind] = useState<HostThemeKind | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const initialFocusDone = useRef(false);

  const selectedShaRef = useRef<string | null>(null);
  const commitsRef = useRef<Commit[]>([]);
  const compareRef = useRef<{ a: string | null; b: string | null }>({ a: null, b: null });
  const filesRef = useRef<FileChange[] | null>(null);
  const compareFilesRef = useRef<FileChange[] | null>(null);

  const resolvedTheme = useMemo(
    () => resolveEffectiveTheme(themePreference, hostThemeKind),
    [themePreference, hostThemeKind],
  );
  const isDarkTheme = resolvedTheme.isDark;

  useEffect(() => {
    commitsRef.current = commits;
  }, [commits]);

  useEffect(() => {
    selectedShaRef.current = selectedSha;
  }, [selectedSha]);

  useEffect(() => {
    compareRef.current = { a: compareA, b: compareB };
  }, [compareA, compareB]);

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  useEffect(() => {
    compareFilesRef.current = compareFiles;
  }, [compareFiles]);

  const showToast = useCallback((message: string, level: Toast['level'] = 'info') => {
    setToast({ id: Date.now(), message, level });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    applyThemeToDocument(themePreference, hostThemeKind);
  }, [themePreference, hostThemeKind]);

  useEffect(() => {
    document.body.classList.toggle('is-fullscreen', fullscreen);
  }, [fullscreen]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data as HostToWebview;
      if (!message || typeof message !== 'object') return;
      switch (message.type) {
        case 'init':
          setConfig(message.config);
          setCommits(message.data.commits);
          setTotalCommits(message.data.totalCommits);
          setLoadedCommits(message.data.loadedCommits);
          setHasMore(message.data.hasMore);
          setHeadSha(message.data.headSha);
          setCurrentBranch(message.data.branch);
          setLastUpdate(Date.now());
          setThemePreference(normalizeThemePreference(message.config.theme));
          setHostThemeKind(message.config.hostThemeKind);
          setLoadingMore(false);
          setFocusToken((token) => token + 1);
          break;
        case 'update':
          setConfig(message.config);
          setTotalCommits(message.data.totalCommits);
          setLoadedCommits(message.data.loadedCommits);
          setHasMore(message.data.hasMore);
          setHeadSha(message.data.headSha);
          setCurrentBranch(message.data.branch);
          setLastUpdate(Date.now());
          setThemePreference(normalizeThemePreference(message.config.theme));
          setHostThemeKind(message.config.hostThemeKind);
          setLoadingMore(false);
          if (message.appended) {
            setCommits((previous) => {
              const seen = new Set(previous.map((commit) => commit.sha));
              const merged = [...previous];
              for (const commit of message.data.commits) {
                if (!seen.has(commit.sha)) {
                  seen.add(commit.sha);
                  merged.push(commit);
                }
              }
              return merged;
            });
          } else {
            setCommits(message.data.commits);
          }
          break;
        case 'commitFiles':
          if (selectedShaRef.current === message.sha) {
            setFilesError(null);
            setFiles(message.files);
          }
          break;
        case 'compareFiles':
          if (compareRef.current.a === message.a && compareRef.current.b === message.b) {
            setCompareError(null);
            setCompareFiles(message.files);
          }
          break;
        case 'findings':
          setFindings(message.findings);
          setSuppressedIds(new Set(message.suppressed));
          break;
        case 'toast':
          showToast(message.message, message.level);
          break;
        case 'exportSaved':
          showToast(message.message);
          break;
        case 'exportError':
          showToast(message.message, 'error');
          break;
        case 'error':
          setLoadingMore(false);
          if (selectedShaRef.current && !filesRef.current) setFilesError(message.message);
          if (compareRef.current.a && compareRef.current.b && !compareFilesRef.current) {
            setCompareError(message.message);
          }
          showToast(message.message, 'error');
          break;
      }
    };
    window.addEventListener('message', handler);
    vscode.current?.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', handler);
  }, [showToast]);

  const authors = useMemo<AuthorOption[]>(() => {
    const map = new Map<string, AuthorOption>();
    for (const commit of commits) {
      const existing = map.get(commit.authorKey);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(commit.authorKey, {
          key: commit.authorKey,
          name: commit.authorName,
          color: isDarkTheme ? commit.authorColor : commit.authorColorLight,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [commits, isDarkTheme]);

  const branches = useMemo(() => {
    const set = new Set<string>();
    for (const commit of commits) {
      for (const ref of commit.refs) set.add(ref);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [commits]);

  const fromTime = useMemo(() => (dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : -Infinity), [dateFrom]);
  const toTime = useMemo(() => (dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : Infinity), [dateTo]);

  const reachableForBranches = useMemo(() => {
    if (branchFilter.size === 0) return null;
    const bySha = new Map(commits.map((c) => [c.sha, c]));
    const reachable = new Set<string>();
    const stack: string[] = [];
    for (const commit of commits) {
      const matchesTip = Array.from(branchFilter).some(
        (branch) =>
          commit.refs.includes(branch) || commit.refs.some((ref) => ref === branch || ref.startsWith(`${branch}/`)),
      );
      if (matchesTip) stack.push(commit.sha);
    }
    while (stack.length > 0) {
      const sha = stack.pop()!;
      if (reachable.has(sha)) continue;
      reachable.add(sha);
      const commit = bySha.get(sha);
      if (commit) {
        for (const parent of commit.parents) {
          if (bySha.has(parent) && !reachable.has(parent)) stack.push(parent);
        }
      }
    }
    return reachable;
  }, [commits, branchFilter]);

  const filteredCommits = useMemo(() => {
    const query = search.trim().toLowerCase();
    return commits.filter((commit) => {
      if (authorFilter.size > 0 && !authorFilter.has(commit.authorKey)) return false;
      if (reachableForBranches && !reachableForBranches.has(commit.sha)) return false;
      if (commit.date < fromTime || commit.date > toTime) return false;
      if (query) {
        const haystack = [
          commit.sha,
          commit.subject,
          commit.message,
          commit.authorName,
          commit.authorEmail,
          commit.refs.join(' '),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [commits, search, authorFilter, reachableForBranches, fromTime, toTime]);

  const layout = useMemo(() => {
    const layoutCommits: LayoutCommit[] = filteredCommits.map((commit) => ({
      sha: commit.sha,
      parents: commit.parents,
      authorKey: commit.authorKey,
      authorName: commit.authorName,
      authorColor: commit.authorColor,
      authorColorLight: commit.authorColorLight,
      date: commit.date,
      subject: commit.subject,
      refs: commit.refs,
      refKinds: commit.refKinds,
      isMerge: commit.isMerge,
    }));
    return buildGraphLayout(layoutCommits, {
      layoutMode,
      showRemoteRefs: config?.showRemoteRefs ?? true,
      dedupeTrackingRefs: config?.dedupeTrackingRefs ?? true,
      minSlotPx: 40,
    });
  }, [filteredCommits, config, layoutMode]);

  const dateTicks = useMemo(() => {
    const nodes = Array.from(layout.nodes.values()).sort((a, b) => a.x - b.x);
    if (nodes.length === 0) return [];
    const minSpacingPx = 130;
    const ticks: Array<{ sha: string; x: number; label: string }> = [];
    let lastScreenX = -Infinity;
    for (const node of nodes) {
      const screenX = node.x * viewport.k + viewport.x;
      if (screenX < 68 || screenX > canvasSize.width - 70) continue;
      if (screenX - lastScreenX < minSpacingPx) continue;
      ticks.push({ sha: node.sha, x: screenX, label: formatDate(node.date) });
      lastScreenX = screenX;
    }
    return ticks;
  }, [layout, viewport, canvasSize.width]);

  useEffect(() => {
    if (initialFocusDone.current || commits.length === 0) return;
    initialFocusDone.current = true;
    setFocusToken((token) => token + 1);
  }, [commits]);

  const selectedCommit = useMemo(
    () => commits.find((commit) => commit.sha === selectedSha) ?? null,
    [commits, selectedSha],
  );
  const comparing = Boolean(compareA && compareB);
  const drawerCommit = comparing ? null : selectedCommit;
  const drawerCompare = comparing ? { a: compareA as string, b: compareB as string } : null;
  const drawerFiles = comparing ? compareFiles : files;
  const drawerError = comparing ? compareError : filesError;
  const drawerLoading = !drawerError && (comparing ? !compareFiles : !selectedCommit || !files);

  useEffect(() => {
    if (selectedSha && !commits.some((commit) => commit.sha === selectedSha)) {
      setSelectedSha(null);
      setFiles(null);
      setFilesError(null);
    }
    if (
      (compareA && !commits.some((commit) => commit.sha === compareA)) ||
      (compareB && !commits.some((commit) => commit.sha === compareB))
    ) {
      setCompareA(null);
      setCompareB(null);
      setCompareFiles(null);
      setCompareError(null);
    }
  }, [commits, selectedSha, compareA, compareB]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const isEditing =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (event.key === 'Escape') {
        if (contextMenu) return;
        if (showFilters) {
          setShowFilters(false);
        } else if (showFindings) {
          setShowFindings(false);
        } else if (selectedSha || compareA || compareB) {
          setSelectedSha(null);
          setCompareA(null);
          setCompareB(null);
          setFiles(null);
          setCompareFiles(null);
          setFilesError(null);
          setCompareError(null);
        }
        return;
      }

      if (isEditing) return;

      if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === '0') {
        setFocusToken((token) => token + 1);
      } else if (event.key === 'l' || event.key === 'L') {
        setLayoutMode((mode) => (mode === 'branch' ? 'author' : 'branch'));
      } else if (event.key === 'm' || event.key === 'M') {
        setShowMinimap((value) => !value);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contextMenu, showFilters, showFindings, selectedSha, compareA, compareB]);

  const post = useCallback((message: WebviewToHost) => {
    vscode.current?.postMessage(message);
  }, []);

  const toggleFullscreen = useCallback(() => {
    setFullscreen((value) => !value);
    setFitToken((token) => token + 1);
    post({ type: 'toggleFullscreen' });
  }, [post]);

  const selectCommit = useCallback(
    (sha: string, metaKey: boolean) => {
      setShowFindings(false);
      if (metaKey) {
        if (compareA === sha) {
          setCompareA(null);
          compareRef.current = { a: null, b: compareB };
        } else if (compareB === sha) {
          setCompareB(null);
          compareRef.current = { a: compareA, b: null };
        } else if (!compareA) {
          setCompareA(sha);
          compareRef.current = { a: sha, b: compareB };
        } else {
          setCompareB(sha);
          compareRef.current = { a: compareA, b: sha };
        }
        return;
      }
      selectedShaRef.current = sha;
      setSelectedSha(sha);
      setCompareA(null);
      setCompareB(null);
      setFiles(null);
      setCompareFiles(null);
      setFilesError(null);
      setCompareError(null);
      post({ type: 'loadCommitFiles', sha });
    },
    [compareA, compareB, post],
  );

  useEffect(() => {
    if (compareA && compareB) {
      post({ type: 'loadCompareFiles', a: compareA, b: compareB });
    }
  }, [compareA, compareB, post]);

  const updateViewport = useCallback((next: Viewport) => {
    setViewport(next);
  }, []);

  const handleHover = useCallback((sha: string | null, x: number, y: number) => {
    setHovered({
      commit: sha ? (commitsRef.current.find((commit) => commit.sha === sha) ?? null) : null,
      x,
      y,
    });
  }, []);

  const openContextMenu = useCallback((sha: string, x: number, y: number) => {
    const commit = commitsRef.current.find((item) => item.sha === sha);
    if (!commit) return;
    const targetRef = commit.refs.find((ref) => commit.refKinds?.[ref] === 'local') ?? commit.refs[0] ?? commit.sha;
    setContextMenu({ x, y, commit, targetRef });
  }, []);

  const runContextAction = useCallback(
    (action: ContextAction) => {
      if (!contextMenu) return;
      const { commit, targetRef } = contextMenu;
      setContextMenu(null);
      switch (action) {
        case 'copySha':
          navigator.clipboard
            .writeText(commit.sha)
            .then(() => showToast('SHA copied'))
            .catch(() => showToast('Could not copy SHA', 'error'));
          break;
        case 'copyMessage':
          navigator.clipboard
            .writeText(commit.message)
            .then(() => showToast('Commit message copied'))
            .catch(() => showToast('Could not copy message', 'error'));
          break;
        case 'compareHead':
          if (!headSha) break;
          setShowFindings(false);
          setSelectedSha(null);
          setFiles(null);
          setFilesError(null);
          setCompareError(null);
          compareRef.current = { a: commit.sha, b: headSha };
          setCompareA(commit.sha);
          setCompareB(headSha);
          setCompareFiles(null);
          post({ type: 'loadCompareFiles', a: commit.sha, b: headSha });
          break;
        case 'checkout':
          post({ type: 'checkout', ref: targetRef });
          break;
        case 'createBranch':
          // Prompt on the extension host via showInputBox (window.prompt is unsupported in VS Code webviews).
          post({ type: 'createBranch', startSha: commit.sha });
          break;
        case 'merge':
          post({ type: 'merge', branch: targetRef });
          break;
        case 'cherryPick':
          post({ type: 'cherryPick', sha: commit.sha });
          break;
      }
    },
    [contextMenu, headSha, post, showToast],
  );

  const handleThemeChange = useCallback(
    (nextTheme: ThemePreference) => {
      setThemePreference(nextTheme);
      post({ type: 'setTheme', theme: nextTheme });
    },
    [post],
  );

  const handleExportSvg = useCallback(async () => {
    try {
      const svg = buildSvg(layout, {
        dark: isDarkTheme,
        palette: resolvedTheme.palette,
        showTags,
        labelMode,
      });
      const filename = `git-network-${new Date().toISOString().slice(0, 10)}.svg`;
      const data = await blobToBase64(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      post({ type: 'exportSvg', filename, svg: data });
    } catch (error) {
      showToast(`SVG export failed: ${(error as Error).message}`, 'error');
    }
  }, [layout, post, showToast, isDarkTheme, resolvedTheme.palette, showTags, labelMode]);

  const handleExportPng = useCallback(async () => {
    try {
      const blob = await exportPng(layout, 2, isDarkTheme, {
        palette: resolvedTheme.palette,
        showTags,
        labelMode,
      });
      const filename = `git-network-${new Date().toISOString().slice(0, 10)}.png`;
      const data = await blobToBase64(blob);
      post({ type: 'exportPng', filename, png: data });
    } catch (error) {
      showToast(`PNG export failed: ${(error as Error).message}`, 'error');
    }
  }, [layout, post, showToast, isDarkTheme, resolvedTheme.palette, showTags, labelMode]);

  const toggleAuthor = useCallback((key: string) => {
    setAuthorFilter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleBranch = useCallback((branch: string) => {
    setBranchFilter((current) => {
      const next = new Set(current);
      if (next.has(branch)) next.delete(branch);
      else next.add(branch);
      return next;
    });
  }, []);

  const resetFilters = useCallback(() => {
    setSearch('');
    setAuthorFilter(new Set());
    setBranchFilter(new Set());
    setDateFrom('');
    setDateTo('');
  }, []);

  const handleLoadMore = useCallback(() => {
    setLoadingMore(true);
    post({ type: 'loadMore' });
  }, [post]);

  const openDiff = useCallback(
    (a: string, b: string, path: string, title: string, oldPath?: string) => {
      post({ type: 'openDiff', a, b, path, oldPath, title });
    },
    [post],
  );

  const currentCommit = contextMenu?.commit ?? null;
  const activeFindings = useMemo(() => findings.filter((f) => !suppressedIds.has(f.id)), [findings, suppressedIds]);
  const warnFindingsCount = useMemo(
    () => activeFindings.filter((f) => f.sev === 'warn' || f.sev === 'error').length,
    [activeFindings],
  );

  const handleFocusFindingSha = useCallback(
    (prefix: string) => {
      const target = commitsRef.current.find((c) => c.sha.startsWith(prefix));
      if (!target) {
        showToast(`Commit ${prefix.slice(0, 8)} is outside the loaded window`, 'info');
        return;
      }
      setShowFindings(false);
      setFocusTarget((prev) => ({ sha: target.sha, seq: (prev?.seq ?? 0) + 1 }));
      selectCommit(target.sha, false);
    },
    [selectCommit, showToast],
  );

  const handleSuppressFinding = useCallback(
    (id: string) => {
      setSuppressedIds((prev) => new Set([...prev, id]));
      post({ type: 'suppressFinding', id });
    },
    [post],
  );

  const handleUnsuppressFinding = useCallback(
    (id: string) => {
      setSuppressedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      post({ type: 'unsuppressFinding', id });
    },
    [post],
  );

  return (
    <div className="app">
      <Toolbar
        search={search}
        searchInputRef={searchInputRef}
        onSearchChange={setSearch}
        authors={authors}
        authorFilter={authorFilter}
        onToggleAuthor={toggleAuthor}
        branches={branches}
        branchFilter={branchFilter}
        onToggleBranch={toggleBranch}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFrom={setDateFrom}
        onDateTo={setDateTo}
        onResetFilters={resetFilters}
        onFetch={() => post({ type: 'fetch' })}
        onExportSvg={handleExportSvg}
        onExportPng={() => void handleExportPng()}
        onFocusLatest={() => setFocusToken((token) => token + 1)}
        loadedCommits={loadedCommits}
        totalCommits={totalCommits}
        live={true}
        lastUpdate={lastUpdate}
        showFilters={showFilters}
        onToggleFilters={() => setShowFilters((value) => !value)}
        onCloseFilters={() => setShowFilters(false)}
        layoutMode={layoutMode}
        onLayoutModeChange={setLayoutMode}
        labelMode={labelMode}
        onLabelModeChange={setLabelMode}
        showTags={showTags}
        onToggleTags={() => setShowTags((value) => !value)}
        showAuthors={showAuthors}
        onToggleAuthors={() => setShowAuthors((value) => !value)}
        showMinimap={showMinimap}
        onToggleMinimap={() => setShowMinimap((value) => !value)}
        findingsCount={activeFindings.length}
        findingsWarnCount={warnFindingsCount}
        showFindings={showFindings}
        onToggleFindings={() => {
          setShowFindings((value) => {
            const next = !value;
            if (next) {
              setSelectedSha(null);
              setCompareA(null);
              setCompareB(null);
            }
            return next;
          });
        }}
        themePreference={themePreference}
        onThemeChange={handleThemeChange}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
      />

      <div className="main">
        {showAuthors && (
          <aside className="owners" aria-label="Authors">
            <div className="owners-header">
              <span>Authors</span>
              <span className="owners-header-count">{authors.length}</span>
            </div>
            <div className="owners-list">
              {authors.map((author) => {
                return (
                  <button
                    key={author.key}
                    type="button"
                    className={`owner-item ${authorFilter.has(author.key) ? 'active' : ''}`}
                    onClick={() => toggleAuthor(author.key)}
                    onMouseEnter={() => setHighlightedAuthor(author.key)}
                    onMouseLeave={() => setHighlightedAuthor(null)}
                    title={`Filter by ${author.name}`}
                  >
                    <span className="owner-avatar" style={{ borderColor: author.color, color: author.color }}>
                      {initials(author.name)}
                    </span>
                    <span className="owner-name">{author.name}</span>
                    <span className="owner-count">{author.count}</span>
                  </button>
                );
              })}
              {authors.length === 0 && <div className="owners-empty muted">No authors</div>}
            </div>
          </aside>
        )}

        <div className="canvas-column">
          {dateTicks.length > 0 && (
            <div className="date-axis" aria-label="Commit timeline">
              {dateTicks.map((tick) => (
                <span
                  key={tick.sha}
                  style={{ position: 'absolute', left: `${Math.round(tick.x)}px`, transform: 'translateX(-50%)' }}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          )}
          <NetworkCanvas
            layout={layout}
            viewport={viewport}
            onViewportChange={updateViewport}
            selectedSha={selectedSha}
            compareA={compareA}
            compareB={compareB}
            highlightedAuthor={highlightedAuthor}
            labelMode={labelMode}
            showTags={showTags}
            dark={isDarkTheme}
            palette={resolvedTheme.palette}
            onHover={handleHover}
            onSelect={selectCommit}
            onContextMenu={openContextMenu}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={handleLoadMore}
            onResetFilters={resetFilters}
            hasActiveFilters={Boolean(search.trim() || authorFilter.size || branchFilter.size || dateFrom || dateTo)}
            onSizeChange={setCanvasSize}
            focusToken={focusToken}
            focusTarget={focusTarget}
            fitToken={fitToken}
            fullscreen={fullscreen}
            loadMoreStep={config?.loadMoreStep ?? 250}
          />
          {showMinimap && (
            <Minimap
              layout={layout}
              viewport={viewport}
              viewSize={canvasSize}
              dark={isDarkTheme}
              palette={resolvedTheme.palette}
              loadedCommits={loadedCommits}
              totalCommits={totalCommits}
              onViewportChange={updateViewport}
            />
          )}
        </div>
      </div>

      {drawerCommit || drawerCompare ? (
        <CommitDrawer
          commit={drawerCommit}
          compare={drawerCompare}
          files={drawerFiles}
          loading={drawerLoading}
          error={drawerError}
          onClose={() => {
            setSelectedSha(null);
            setCompareA(null);
            setCompareB(null);
            setFiles(null);
            setCompareFiles(null);
            setFilesError(null);
            setCompareError(null);
          }}
          onSelectSha={(sha) => {
            setFocusTarget((prev) => ({ sha, seq: (prev?.seq ?? 0) + 1 }));
            selectCommit(sha, false);
          }}
          onOpenDiff={openDiff}
        />
      ) : null}

      {showFindings && !drawerCommit && !drawerCompare ? (
        <FindingsPanel
          findings={findings}
          suppressed={suppressedIds}
          onClose={() => setShowFindings(false)}
          onFocusSha={handleFocusFindingSha}
          onSuppress={handleSuppressFinding}
          onUnsuppress={handleUnsuppressFinding}
        />
      ) : null}

      <Tooltip commit={hovered.commit} x={hovered.x} y={hovered.y} dark={isDarkTheme} />

      {contextMenu && currentCommit ? (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          commit={currentCommit}
          targetRef={contextMenu.targetRef}
          currentBranch={currentBranch}
          headSha={headSha}
          onClose={() => setContextMenu(null)}
          onAction={runContextAction}
        />
      ) : null}

      {toast ? (
        <div className={`toast ${toast.level}`} key={toast.id} role="status">
          {toast.message}
        </div>
      ) : null}

      {!config ? <div className="boot">Loading repository…</div> : null}
    </div>
  );
}
