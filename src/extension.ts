import * as vscode from 'vscode';
import * as path from 'path';
import { existsSync } from 'fs';
import { lstat, realpath } from 'fs/promises';
import { tmpdir } from 'os';
import {
  LRUCache,
  countCommits,
  getCompareFiles,
  getCommitFiles,
  getCommitSizes,
  getGitDirs,
  getRefInfos,
  getRepoInfo,
  listFiles,
  loadCommits,
  readLocalBranches,
  searchCommits,
  selectRefs,
  type RawCommit,
  type RefInfo,
} from './gitService';
import { GitOpError, fetchAll, getOperationState, listRemotes, listStashes, listWorktrees } from './gitOps';
import { runGitAction, type UndoEntry } from './gitActions';
import { forecastBranches } from './conflictForecast';
import { getWorkingTreeStatus, type StatusGroup } from './repoStatus';
import { webPageUrl, webUrlFromRemote } from './webLinks';
import { GitError, setGitBinary } from './gitRunner';
import { AuthorRegistry } from './authorNormalizer';
import { DiffContentProvider, DIFF_SCHEME } from './diffContentProvider';
import {
  describeIdentity,
  sanitizePath,
  sanitizeUntrusted,
  sortFindings,
  type Finding,
  type RepoSnapshot,
} from './findings';
import { runDeepScan } from './deepScan';
import { analyzeRepository } from './historyScan';
import { collectRepoSnapshot } from './snapshotCollector';
import { createGraphPanel } from './webviewPanel';
import {
  VALID_THEME_PREFERENCES,
  type BranchForecast,
  type ChangedPath,
  type Commit,
  type ExtensionSettings,
  type FileChange,
  type GitAction,
  type HostThemeKind,
  type RepoData,
  type ThemePreference,
  type WebviewToHost,
  type WorkingState,
  type LineCounts,
} from './types';

interface PanelState {
  repoRoot: string;
  repoName: string;
  loadedCommits: number;
}

const DEBOUNCE_MS = 400;
const MAX_SEARCH_RESULTS = 500;
const MAX_FORECAST_BRANCHES = 60;
const MAX_EXPORT_BASE64_BYTES = 20 * 1024 * 1024;
const VALID_THEME_SET = new Set<string>(VALID_THEME_PREFERENCES);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let extensionUri: vscode.Uri;
let webviewCacheVersion = '';
let output: vscode.OutputChannel;
let statusBar: vscode.StatusBarItem;
let diffProvider: DiffContentProvider;
let registry: AuthorRegistry;
let settings: ExtensionSettings;
let panel: vscode.WebviewPanel | null = null;
let panelState: PanelState | null = null;
const fileCache = new LRUCache<string, FileChange[]>(200);
const compareCache = new LRUCache<string, FileChange[]>(200);
const cachedFindingsByRepo = new Map<string, Finding[]>();
const defaultTipByRepo = new Map<string, string>();
const deepScanByRepo = new Map<string, { fingerprint: string; findings: Finding[]; skipped: string[] }>();
const deepScansRunning = new Set<string>();
let searchAbort: AbortController | null = null;
let forecastAbort: AbortController | null = null;
let sizesAbort: AbortController | null = null;
/** Results per branch SHA, valid while `base` is the checked-out commit. */
const forecastCache = new Map<string, { base: string; results: Map<string, BranchForecast> }>();
let lastUndo: { repoRoot: string; entry: UndoEntry; id: number } | null = null;
let undoSequence = 0;
let webUrl: string | null = null;
let workingTimer: NodeJS.Timeout | null = null;
let workingRequest = 0;
let watchers: vscode.Disposable[] = [];
let refreshTimer: NodeJS.Timeout | null = null;
let autoFetchTimer: NodeJS.Timeout | null = null;
let busy = false;
let writeInProgress = false;
let pendingRefresh = false;
/** Someone is waiting for the pending refresh and must hear when it fails. */
let pendingRefreshLoud = false;
let pendingLoadMore = false;
const fetching = new Set<string>();
let autoFetchBackoffMs = 0;
let sessionGen = 0;
let disposed = false;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function sanitizeLabel(value: string): string {
  const withoutFormat = (value ?? '').replace(/\p{Cf}/gu, ' ');
  let cleaned = '';
  for (let i = 0; i < withoutFormat.length; i += 1) {
    const code = withoutFormat.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += withoutFormat[i];
    }
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, 160);
}

function resolveHostThemeKind(): HostThemeKind {
  const kind = vscode.window.activeColorTheme?.kind;
  const hcLight = (vscode.ColorThemeKind as unknown as Record<string, number>).HighContrastLight ?? 4;
  if (kind === vscode.ColorThemeKind.Light) return 'light';
  if (kind === hcLight) return 'high-contrast-light';
  if (kind === vscode.ColorThemeKind.HighContrast) return 'high-contrast';
  return 'dark';
}

function readSettings(): ExtensionSettings {
  const config = vscode.workspace.getConfiguration('gitNetworkLive');
  const rawTheme = config.get<string>('theme', 'auto');
  const theme: ThemePreference = VALID_THEME_SET.has(rawTheme) ? (rawTheme as ThemePreference) : 'auto';
  const rawAutoFetch = config.get<number>('autoFetchIntervalSeconds', 0);
  return {
    initialCommits: clampInt(config.get<number>('initialCommits', 250), 1, 5000, 250),
    loadMoreStep: clampInt(config.get<number>('loadMoreStep', 250), 1, 5000, 250),
    autoFetchIntervalSeconds:
      Number.isFinite(rawAutoFetch) && rawAutoFetch > 0 ? Math.max(10, Math.trunc(rawAutoFetch)) : 0,
    showRemoteRefs: config.get<boolean>('showRemoteRefs', true),
    dedupeTrackingRefs: config.get<boolean>('dedupeTrackingRefs', true),
    autoOpen: config.get<boolean>('autoOpen', false),
    theme,
    hostThemeKind: resolveHostThemeKind(),
    authorColors: config.get<Record<string, string>>('authorColors', {}) ?? {},
    authorAliases: config.get<Record<string, string>>('authorAliases', {}) ?? {},
  };
}

function activeFolder(): vscode.WorkspaceFolder | undefined {
  const editor = vscode.window.activeTextEditor;
  if (editor && editor.document.uri.scheme === 'file') {
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (folder) return folder;
  }
  return vscode.workspace.workspaceFolders?.[0];
}

function bumpSession(): number {
  sessionGen += 1;
  searchAbort?.abort();
  searchAbort = null;
  forecastAbort?.abort();
  forecastAbort = null;
  sizesAbort?.abort();
  sizesAbort = null;
  webUrl = null;
  pendingRefresh = false;
  pendingRefreshLoud = false;
  pendingLoadMore = false;
  autoFetchBackoffMs = 0;
  return sessionGen;
}

/** VS Code turns `[text](command:…)` in a notification into a link, and Git repeats what a remote said. */
function reportError(what: string, message: string): void {
  output.appendLine(`${what}: ${message}`);
  const show = 'Show Log';
  void vscode.window.showErrorMessage(`Git Network Live: ${what.replace(/[[\]()]/g, ' ')}.`, show)?.then((choice) => {
    if (choice === show) output.show(true);
  });
}

/** Only the user's own setting counts: a workspace must not choose which program runs. */
function applyGitPath(): void {
  const value = vscode.workspace.getConfiguration('git').inspect?.<string | string[]>('path')?.globalValue;
  const paths = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string');
  setGitBinary(paths.find((item) => path.isAbsolute(item) && existsSync(item)) ?? null);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  disposed = false;
  busy = false;
  writeInProgress = false;
  bumpSession();
  extensionContextRef = context;
  extensionUri = context.extensionUri;
  webviewCacheVersion = context.extension?.packageJSON?.version ?? '';
  applyGitPath();
  settings = readSettings();
  registry = new AuthorRegistry({
    authorAliases: settings.authorAliases,
    authorColors: settings.authorColors,
  });
  diffProvider = new DiffContentProvider();
  output = vscode.window.createOutputChannel('Git Network Live');
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffProvider));

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.text = '$(git-merge) Network';
  statusBar.tooltip = 'Open Git Network Live';
  statusBar.command = 'gitNetworkLive.open';
  statusBar.show();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand('gitNetworkLive.open', () => void openGraph()),
    vscode.commands.registerCommand('gitNetworkLive.fetchAll', () => void doFetch(true)),
    vscode.commands.registerCommand('gitNetworkLive.refresh', () => void refresh(false)),
    vscode.commands.registerCommand('gitNetworkLive.reload', async () => {
      const existing = panel;
      if (existing) {
        // Dispose while `panel === existing` so onDidDispose cleans watchers & timers.
        existing.dispose();
      }
      panel = null;
      panelState = null;
      stopRefreshTimer();
      stopWatchers();
      stopAutoFetch();
      bumpSession();
      await openGraph();
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('git.path')) applyGitPath();
      if (!event.affectsConfiguration('gitNetworkLive')) return;
      settings = readSettings();
      registry = new AuthorRegistry({
        authorAliases: settings.authorAliases,
        authorColors: settings.authorColors,
      });
      restartAutoFetch();
      if (panel) void refresh(false);
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (!panel) return;
      settings = readSettings();
      void refresh(false);
    }),
  );

  const saved = vscode.workspace.onDidSaveTextDocument?.(scheduleWorking);
  if (saved) context.subscriptions.push(saved);
  // Files may have changed in a terminal or another program.
  const focused = vscode.window.onDidChangeWindowState?.((state) => state.focused && scheduleWorking());
  if (focused) context.subscriptions.push(focused);

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (disposed) return;
      if (panel) void sendRepos();
      else if (settings.autoOpen) void maybeAutoOpen().catch(() => undefined);
    }),
  );

  if (settings.autoOpen) {
    void maybeAutoOpen().catch(() => undefined);
  }

  output.appendLine('Git Network Live activated.');
}

async function maybeAutoOpen(): Promise<void> {
  const gen = sessionGen;
  const attempts = 8;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (disposed || gen !== sessionGen) return;
    const repoRoot = await resolveRepoRoot();
    if (disposed || gen !== sessionGen) return;
    if (repoRoot) {
      try {
        output.appendLine(`Git Network Live auto-opened: ${repoRoot}`);
        await openGraph(repoRoot);
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(`Git Network Live auto-open failed: ${message}`);
        reportError('Could not open the graph', message);
        return;
      }
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, attempt < 4 ? 400 : 1000));
    }
  }
  output.appendLine('Git Network Live: no Git repository found; auto-open skipped.');
}

export function deactivate(): void {
  disposed = true;
  bumpSession();
  stopRefreshTimer();
  stopWatchers();
  stopAutoFetch();
  fileCache.clear();
  compareCache.clear();
  cachedFindingsByRepo.clear();
  deepScanByRepo.clear();
  forecastCache.clear();
  lastUndo = null;
  suppressedByRepo.clear();
  panel?.dispose();
  panel = null;
  panelState = null;
  statusBar?.dispose();
  output?.dispose();
}

function toWebviewCommits(raw: RawCommit[], refInfos: Map<string, RefInfo[]>): Commit[] {
  const refOptions = {
    showRemoteRefs: settings.showRemoteRefs,
    dedupeTrackingRefs: settings.dedupeTrackingRefs,
  };

  return raw.map((commit) => {
    const author = registry.resolve(commit.authorName, commit.authorEmail);
    const identity = describeIdentity(commit.authorName, commit.authorEmail);
    const refs = selectRefs(refInfos.get(commit.sha) ?? [], refOptions);
    const refKinds: Record<string, 'local' | 'remote' | 'tag'> = Object.create(null);
    const rank = { local: 0, remote: 1, tag: 2 };
    for (const ref of refInfos.get(commit.sha) ?? []) {
      // A branch and a tag may share a name; the branch is the one people work with.
      const known = refKinds[ref.name];
      if (refs.includes(ref.name) && (!known || rank[ref.kind] < rank[known])) refKinds[ref.name] = ref.kind;
    }
    const syncedRemotes = refOptions.showRemoteRefs
      ? (refInfos.get(commit.sha) ?? [])
          .filter((ref) => ref.kind === 'remote' && !refs.includes(ref.name))
          .map((ref) => ref.name)
      : [];
    return {
      sha: commit.sha,
      parents: commit.parents,
      authorKey: author.key,
      authorName: author.name,
      authorEmail: author.email,
      ...(identity === describeIdentity(author.name, author.email) ? {} : { identity }),
      authorColor: author.color,
      authorColorLight: author.colorLight,
      date: commit.date,
      subject: commit.subject,
      message: commit.message,
      refs,
      refKinds,
      ...(syncedRemotes.length > 0 ? { syncedRemotes } : {}),
      isMerge: commit.parents.length > 1,
    };
  });
}

async function loadRepoData(repoRoot: string, limit: number, skip: number): Promise<RepoData> {
  const info = await getRepoInfo(repoRoot);
  const total = await countCommits(repoRoot);
  if (total === 0) {
    return {
      repoName: path.basename(repoRoot),
      headSha: null,
      branch: info.branch,
      commits: [],
      totalCommits: 0,
      loadedCommits: 0,
      hasMore: false,
    };
  }

  const [raw, refInfos] = await Promise.all([loadCommits(repoRoot, limit, skip), getRefInfos(repoRoot)]);
  const commits = toWebviewCommits(raw, refInfos);

  return {
    repoName: path.basename(repoRoot),
    headSha: info.headSha,
    branch: info.branch,
    commits,
    totalCommits: total,
    loadedCommits: skip + raw.length,
    hasMore: raw.length < total - skip,
  };
}

interface BuiltInRepository {
  rootUri: vscode.Uri;
  state: { onDidChange: vscode.Event<void> };
}

interface BuiltInGit {
  repositories: BuiltInRepository[];
  onDidOpenRepository: vscode.Event<BuiltInRepository>;
}

/** The API of VS Code's own Git extension, or null when it is disabled. */
async function builtInGit(): Promise<BuiltInGit | null> {
  try {
    const gitExtension = vscode.extensions.getExtension('vscode.git');
    return gitExtension ? (await gitExtension.activate()).getAPI(1) : null;
  } catch {
    return null;
  }
}

/** Repositories in the workspace, including nested ones that the built-in Git extension has found. */
async function listRepoRoots(): Promise<string[]> {
  const candidates = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  for (const repo of (await builtInGit())?.repositories ?? []) candidates.push(repo.rootUri.fsPath);
  const roots = new Set<string>();
  for (const candidate of new Set(candidates)) {
    const info = await getRepoInfo(candidate);
    if (info.isRepo) roots.add(info.repoRoot);
  }
  return Array.from(roots);
}

async function resolveRepoRoot(): Promise<string | undefined> {
  const candidates = [activeFolder(), ...(vscode.workspace.workspaceFolders ?? [])];
  const seen = new Set<string>();
  for (const folder of candidates) {
    if (!folder || seen.has(folder.uri.fsPath)) continue;
    seen.add(folder.uri.fsPath);
    const info = await getRepoInfo(folder.uri.fsPath);
    if (info.isRepo) return info.repoRoot;
  }
  return undefined;
}

function createPanel(repoName: string): vscode.WebviewPanel {
  const createdPanel = createGraphPanel(
    extensionUri,
    `Git Network — ${repoName}`,
    handleWebviewMessage,
    webviewCacheVersion,
  );
  createdPanel.onDidChangeViewState?.(() => scheduleWorking());
  createdPanel.onDidDispose(() => {
    if (panel !== createdPanel) return;
    bumpSession();
    panel = null;
    panelState = null;
    diffProvider.setRepoRoot(null);
    stopRefreshTimer();
    stopWatchers();
    stopAutoFetch();
  });
  return createdPanel;
}

async function openGraph(preferredRepoRoot?: string): Promise<void> {
  if (disposed) return;
  const repoRoot = preferredRepoRoot ?? (await resolveRepoRoot());
  if (disposed) return;
  if (!repoRoot) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      vscode.window.showErrorMessage('Git Network Live: open a folder in a workspace first.');
    } else if (folders.length === 1) {
      vscode.window.showErrorMessage('Git Network Live: the active folder is not a Git repository.');
    } else {
      vscode.window.showErrorMessage(
        'Git Network Live: none of the open folders is a Git repository. Open a Git repository folder.',
      );
    }
    return;
  }

  if (panel && panelState && panelState.repoRoot === repoRoot) {
    panel.reveal(vscode.ViewColumn.Active, false);
    await refresh(false);
    return;
  }

  const gen = bumpSession();
  stopRefreshTimer();
  stopWatchers();
  stopAutoFetch();
  fileCache.clear();
  compareCache.clear();

  registry = new AuthorRegistry({
    authorAliases: settings.authorAliases,
    authorColors: settings.authorColors,
  });
  diffProvider.setRepoRoot(repoRoot);

  let data: RepoData;
  try {
    data = await loadRepoData(repoRoot, settings.initialCommits, 0);
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    // The previous graph stays open, so it needs its watchers back.
    if (panelState) {
      void startWatchers(panelState.repoRoot, gen);
      startAutoFetch();
      diffProvider.setRepoRoot(panelState.repoRoot);
      // The switch stopped a count that the graph still waits for.
      panel?.webview.postMessage({ type: 'commitSizes', sizes: {}, interrupted: true });
    }
    const message = error instanceof Error ? error.message : String(error);
    reportError(`Could not open ${sanitizeLabel(path.basename(repoRoot))}`, message);
    return;
  }
  if (disposed || gen !== sessionGen) return;

  panelState = {
    repoRoot,
    repoName: path.basename(repoRoot),
    loadedCommits: data.loadedCommits,
  };

  if (panel) {
    panel.title = `Git Network — ${data.repoName}`;
    panel.reveal(vscode.ViewColumn.Active, false);
  } else {
    panel = createPanel(data.repoName);
  }
  const savedView = extensionContextRef?.globalState?.get<string>(VIEW_KEY);
  output.appendLine(`Git Network Live panel opened: ${repoRoot}`);
  panel.webview.postMessage({
    type: 'init',
    data,
    config: settings,
    ...(savedView ? { savedView } : {}),
  });

  void startWatchers(repoRoot, gen);
  startAutoFetch();
  void sendFindings(repoRoot, gen);
  void sendWorking();
  void sendRepos();

  if (data.totalCommits === 0) {
    vscode.window.setStatusBarMessage('Git Network Live: repository has no commits yet.', 4000);
  }
}

async function refresh(silent: boolean): Promise<void> {
  if (disposed || !panel || !panelState) return;
  if (busy) {
    pendingRefresh = true;
    pendingRefreshLoud ||= !silent;
    return;
  }
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const targetCount = Math.max(settings.initialCommits, panelState.loadedCommits);
  busy = true;
  try {
    const data = await loadRepoData(repoRoot, targetCount, 0);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    panelState.loadedCommits = data.loadedCommits;
    panel.webview.postMessage({ type: 'update', data, config: settings, appended: false });
    void sendFindings(repoRoot, gen);
    void sendWorking();
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Refresh failed: ${message}`);
    if (!silent) panel?.webview.postMessage({ type: 'loadError', message });
  } finally {
    busy = false;
    drainPending();
  }
}

async function loadMore(): Promise<void> {
  if (disposed || !panel || !panelState) return;
  if (busy) {
    pendingLoadMore = true;
    return;
  }
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const skip = panelState.loadedCommits;
  busy = true;
  try {
    const data = await loadRepoData(repoRoot, settings.loadMoreStep, skip);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    panelState.loadedCommits = data.loadedCommits;
    panel.webview.postMessage({ type: 'update', data, config: settings, appended: true });
  } catch (error) {
    if (!disposed && gen === sessionGen) {
      const message = error instanceof Error ? error.message : String(error);
      panel?.webview.postMessage({ type: 'error', message });
    }
  } finally {
    busy = false;
    drainPending();
  }
}

async function doFetch(showInfo: boolean, isAuto = false): Promise<void> {
  if (disposed || !panel || !panelState) return;
  const gen = sessionGen;
  const { repoRoot } = panelState;
  // The network can be slow, so a fetch does not hold up refreshes, only another fetch of the same repository.
  if (fetching.has(repoRoot)) {
    if (!isAuto) panel.webview.postMessage({ type: 'toast', message: 'A fetch is already running', level: 'info' });
    return;
  }
  fetching.add(repoRoot);
  try {
    await fetchAll(repoRoot);
    if (disposed || gen !== sessionGen) return;
    autoFetchBackoffMs = 0;
    await refresh(isAuto);
    if (showInfo) vscode.window.setStatusBarMessage('Git Network Live: fetched and pruned.', 3000);
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    const message = error instanceof Error ? error.message : String(error);
    if (isAuto) {
      const baseMs = Math.max(30_000, settings.autoFetchIntervalSeconds * 1000);
      autoFetchBackoffMs = Math.min(autoFetchBackoffMs ? autoFetchBackoffMs * 2 : baseMs * 2, 15 * 60_000);
      output.appendLine(`Auto-fetch failed (offline/backoff ${Math.round(autoFetchBackoffMs / 1000)}s): ${message}`);
      scheduleNextAutoFetch(autoFetchBackoffMs);
    } else {
      panel?.webview.postMessage({ type: 'toast', message: `Fetch failed: ${message}`, level: 'error' });
      output.appendLine(`Fetch failed: ${message}`);
    }
  } finally {
    fetching.delete(repoRoot);
  }
}

function drainPending(): void {
  if (disposed || !panel || !panelState) {
    pendingLoadMore = false;
    pendingRefresh = false;
    return;
  }
  if (pendingLoadMore) {
    pendingLoadMore = false;
    void loadMore();
  } else if (pendingRefresh) {
    const silent = !pendingRefreshLoud;
    pendingRefresh = false;
    pendingRefreshLoud = false;
    void refresh(silent);
  }
}

async function sendCommitFiles(sha: string): Promise<void> {
  if (disposed || !panel || !panelState) return;
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const cacheKey = `${repoRoot}\0${sha}`;
  const cached = fileCache.get(cacheKey);
  if (cached) {
    panel.webview.postMessage({ type: 'commitFiles', sha, files: cached });
    return;
  }
  try {
    const files = await getCommitFiles(repoRoot, sha);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    fileCache.set(cacheKey, files);
    panel.webview.postMessage({ type: 'commitFiles', sha, files });
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'error', message });
  }
}

async function sendCompareFiles(a: string, b: string): Promise<void> {
  if (disposed || !panel || !panelState) return;
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const cacheKey = `${repoRoot}\0${a}..${b}`;
  const cached = compareCache.get(cacheKey);
  if (cached) {
    panel.webview.postMessage({ type: 'compareFiles', a, b, files: cached });
    return;
  }
  try {
    const files = await getCompareFiles(repoRoot, a, b);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    compareCache.set(cacheKey, files);
    panel.webview.postMessage({ type: 'compareFiles', a, b, files });
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'error', message });
  }
}

async function openDiff(a: string, b: string, filePath: string, title: string, oldPath?: string): Promise<void> {
  if (disposed || !panelState) return;
  const repoRoot = panelState.repoRoot;
  diffProvider.setRepoRoot(repoRoot);
  const leftPath = oldPath ?? filePath;
  const leftUriPath = `/${leftPath.replace(/\\/g, '/').replace(/^\/+/, '')}`;
  const rightUriPath = `/${filePath.replace(/\\/g, '/').replace(/^\/+/, '')}`;
  const left = vscode.Uri.from({
    scheme: DIFF_SCHEME,
    authority: 'left',
    path: leftUriPath,
    query: JSON.stringify({ repo: repoRoot, a, b, path: leftPath }),
  });
  const right = vscode.Uri.from({
    scheme: DIFF_SCHEME,
    authority: 'right',
    path: rightUriPath,
    query: JSON.stringify({ repo: repoRoot, a, b, path: filePath }),
  });
  try {
    await vscode.commands.executeCommand('vscode.diff', left, right, sanitizeLabel(title), {
      preview: true,
      preserveFocus: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    reportError('Could not open the diff', message);
  }
}

async function doAction(action: GitAction): Promise<void> {
  if (!panel || !panelState) return;
  const toast = (message: string, level: 'info' | 'warn' | 'error') =>
    panel?.webview.postMessage({ type: 'toast', message, level });
  if (writeInProgress) {
    toast('Another Git operation is already running. Please wait.', 'warn');
    return;
  }
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const isCurrent = () => !disposed && gen === sessionGen && panelState?.repoRoot === repoRoot;
  let started = false;
  const previousUndo = lastUndo?.repoRoot === repoRoot ? lastUndo : null;
  writeInProgress = true;
  try {
    const outcome = await runGitAction(repoRoot, action, previousUndo?.entry ?? null, () => {
      if (!isCurrent()) return false;
      started = true;
      lastUndo = null;
      return true;
    });
    if (!outcome) return;
    lastUndo = outcome.undo && { repoRoot, entry: outcome.undo, id: (undoSequence += 1) };
    if (outcome.warning) output.appendLine(`${outcome.message}. ${outcome.warning}`);
    if (isCurrent()) {
      if (outcome.warning) toast(`${outcome.message}. ${outcome.warning}`, 'warn');
      else toast(outcome.message, 'info');
    }
  } catch (error) {
    // The user can put right what stopped the undo and try again.
    if (action.kind === 'undo' && started) lastUndo = previousUndo;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof GitError)
      output.appendLine(`${action.kind} failed:\n${error.stderr || error.stdout || message}`);
    if (!isCurrent()) return;
    // The panel shows a banner for a stopped merge or rebase, with its files and what to do next.
    toast(message, error instanceof GitOpError && error.kind === 'conflict' ? 'warn' : 'error');
  } finally {
    writeInProgress = false;
  }
  // A failed write can still have moved HEAD or left a merge in progress.
  if (started && isCurrent()) await refresh(false);
}

async function readWorkingState(repoRoot: string): Promise<WorkingState> {
  const [status, operation, stashes, worktrees, remotes] = await Promise.all([
    getWorkingTreeStatus(repoRoot),
    getOperationState(repoRoot),
    listStashes(repoRoot),
    listWorktrees(repoRoot),
    listRemotes(repoRoot),
  ]);
  const group = (state: ChangedPath['state'], files: StatusGroup['files']): ChangedPath[] =>
    files.map((file) => ({ path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}), state }));
  const upstreamRemote = remotes.find((remote) => status.upstream?.startsWith(`${remote.name}/`));
  const mainRemote = upstreamRemote ?? remotes.find((remote) => remote.name === 'origin') ?? remotes[0];
  return {
    branch: status.branch,
    upstream: status.upstream,
    ahead: status.ahead ?? 0,
    behind: status.behind ?? 0,
    counts: {
      staged: status.staged.total,
      unstaged: status.unstaged.total,
      untracked: status.untracked.total,
      conflicted: status.conflicted.total,
    },
    files: [
      ...group('conflicted', status.conflicted.files),
      ...group('staged', status.staged.files),
      ...group('unstaged', status.unstaged.files),
      ...group('untracked', status.untracked.files),
    ],
    operation: {
      kind: operation.kind,
      ...(operation.progress ? { progress: `${operation.progress.current}/${operation.progress.total}` } : {}),
    },
    stashes: stashes.map(({ sha, index, message, baseSha, date }) => ({
      sha,
      index,
      message,
      baseSha,
      date: date * 1000,
    })),
    worktrees: worktrees
      .filter((tree) => !tree.bare && tree.head)
      .map((tree) => ({
        path: tree.path,
        branch: tree.branch,
        sha: tree.head ?? '',
        current: path.resolve(tree.path) === path.resolve(repoRoot),
        main: tree.isMain,
      })),
    remotes: remotes.map((remote) => remote.name),
    webUrl: mainRemote ? webUrlFromRemote(mainRemote.fetchUrl) : null,
    undoLabel: lastUndo?.repoRoot === repoRoot ? lastUndo.entry.label : null,
    undoId: lastUndo?.repoRoot === repoRoot ? lastUndo.id : null,
  };
}

async function sendWorking(): Promise<void> {
  if (disposed || !panel || !panelState) return;
  const gen = sessionGen;
  const request = (workingRequest += 1);
  const { repoRoot } = panelState;
  try {
    const state = await readWorkingState(repoRoot);
    // A slower, older read must not overwrite a newer one.
    if (disposed || gen !== sessionGen || request !== workingRequest) return;
    webUrl = state.webUrl;
    panel?.webview.postMessage({ type: 'working', state });
  } catch (error) {
    output.appendLine(`Working tree status failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function scheduleWorking(): void {
  if (workingTimer) clearTimeout(workingTimer);
  if (disposed || !panel?.visible) return;
  workingTimer = setTimeout(() => {
    workingTimer = null;
    void sendWorking();
  }, DEBOUNCE_MS);
}

async function sendRepos(): Promise<void> {
  if (disposed || !panel || !panelState) return;
  const gen = sessionGen;
  const roots = await listRepoRoots();
  if (disposed || gen !== sessionGen || !panelState) return;
  const current = panelState.repoRoot;
  if (!roots.includes(current)) roots.unshift(current);
  const names = roots.map((root) => path.basename(root));
  panel?.webview.postMessage({
    type: 'repos',
    current,
    repos: roots.map((root, i) => ({
      root,
      // Two repositories may share a folder name.
      name: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : `${names[i]} (${path.dirname(root)})`,
    })),
  });
}

async function sendForecast(): Promise<void> {
  if (disposed || !panel || !panelState) return;
  forecastAbort?.abort();
  const abort = new AbortController();
  forecastAbort = abort;
  const gen = sessionGen;
  const { repoRoot } = panelState;
  try {
    const info = await getRepoInfo(repoRoot);
    if (!info.headSha) return;
    const refs = await readLocalBranches(repoRoot);
    const branches = refs.filter((ref) => ref.name !== info.branch).slice(0, MAX_FORECAST_BRANCHES);
    const known = forecastCache.get(repoRoot);
    const cache = known?.base === info.headSha ? known.results : new Map<string, BranchForecast>();
    const missing = branches.filter((ref) => !cache.has(ref.sha));
    const fresh =
      missing.length > 0 ? await forecastBranches(repoRoot, info.headSha, missing, abort.signal) : new Map();
    if (disposed || abort.signal.aborted || gen !== sessionGen) return;
    for (const ref of missing) {
      const result = fresh.get(ref.name);
      if (result && result.status !== 'unknown') cache.set(ref.sha, result);
    }
    forecastCache.set(repoRoot, { base: info.headSha, results: cache });
    const results: Record<string, BranchForecast> = Object.create(null);
    for (const ref of branches) {
      const result = cache.get(ref.sha) ?? fresh.get(ref.name);
      if (result) results[ref.name] = result;
    }
    panel?.webview.postMessage({ type: 'forecast', base: info.branch ?? info.headSha.slice(0, 8), results });
  } catch (error) {
    output.appendLine(`Conflict forecast failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function sendCommitSizes(shas: string[]): Promise<void> {
  if (disposed || !panel || !panelState) return;
  sizesAbort?.abort();
  const abort = new AbortController();
  sizesAbort = abort;
  const gen = sessionGen;
  let sizes: Record<string, LineCounts> = {};
  try {
    sizes = await getCommitSizes(panelState.repoRoot, shas, abort.signal);
  } catch (error) {
    if (abort.signal.aborted) return;
    output.appendLine(`Counting changed lines failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (disposed || abort.signal.aborted || gen !== sessionGen) return;
  // Answered even when nothing was counted, because the next request waits for this one.
  panel?.webview.postMessage({ type: 'commitSizes', sizes });
}

/** The real path of a repository file, or null when it lies outside the repository or inside `.git`. */
async function insideRepo(repoRoot: string, relativePath: string): Promise<string | null> {
  const full = path.resolve(repoRoot, relativePath);
  try {
    // A deleted file still has a diff, so go by the nearest folder that exists.
    let existing = full;
    let rest = '';
    for (;;) {
      const real = await realpath(existing).catch(() => null);
      if (real) {
        existing = path.join(real, rest);
        break;
      }
      // A link to something that does not exist could still point outside.
      if (await lstat(existing).catch(() => null)) return null;
      const parent = path.dirname(existing);
      if (parent === existing) return null;
      rest = path.join(path.basename(existing), rest);
      existing = parent;
    }
    const relative = path.relative(await realpath(repoRoot), existing);
    const parts = relative.split(path.sep);
    if (!relative || path.isAbsolute(relative) || parts[0] === '..') return null;
    return parts.some((part) => part.toLowerCase() === '.git') ? null : full;
  } catch {
    return null;
  }
}

async function openWorkingFile(repoRoot: string, relativePath: string, state?: ChangedPath['state']): Promise<void> {
  const full = await insideRepo(repoRoot, relativePath);
  if (!full) {
    panel?.webview.postMessage({ type: 'toast', message: `Could not open ${relativePath}`, level: 'warn' });
    return;
  }
  const uri = vscode.Uri.file(full);
  try {
    // The built-in Git extension knows how to diff index and working tree; new files have nothing to compare.
    if (state === 'staged' || state === 'unstaged') await vscode.commands.executeCommand('git.openChange', uri);
    else await vscode.commands.executeCommand('vscode.open', uri);
  } catch {
    panel?.webview.postMessage({ type: 'toast', message: `Could not open ${relativePath}`, level: 'warn' });
  }
}

/**
 * Opens a file that a finding names, as of `sha` when one is given. Findings hold cleaned-up names, which can differ from
 * the real one or stand for several files, so the name is looked up instead of used as it is.
 */
async function openFoundFile(repoRoot: string, shownPath: string, line?: number, sha?: string): Promise<void> {
  const warn = (message: string) => panel?.webview.postMessage({ type: 'toast', message, level: 'warn' });
  const revision = sha ?? defaultTipByRepo.get(repoRoot);
  const names = revision ? await listFiles(repoRoot, revision).catch(() => []) : [];
  const matching = names.filter((name) => sanitizePath(name) === shownPath);
  if (matching.length > 1) {
    warn(`Several files look like ${shownPath}`);
    return;
  }
  const relativePath = matching[0] ?? shownPath;
  try {
    const full = await insideRepo(repoRoot, relativePath);
    if (!full) throw new Error('outside the repository');
    const inWorkingTree = (await lstat(full).catch(() => null)) !== null;
    if (inWorkingTree && !(sha && matching.length > 0)) {
      const at = line === undefined ? null : new vscode.Range(line - 1, 0, line - 1, 0);
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(full), at ? { selection: at } : undefined);
      return;
    }
    if (!revision || matching.length === 0) throw new Error('not found');
    diffProvider.setRepoRoot(repoRoot);
    const uri = vscode.Uri.from({
      scheme: DIFF_SCHEME,
      authority: 'right',
      path: `/${relativePath.replace(/^\/+/, '')}`,
      query: JSON.stringify({ repo: repoRoot, a: '', b: revision, path: relativePath }),
    });
    const label = sanitizeLabel(`${path.posix.basename(relativePath)} (${revision.slice(0, 8)})`);
    await vscode.commands.executeCommand('vscode.open', uri, undefined, label);
  } catch {
    warn(`Could not open ${shownPath}`);
  }
}

const VIEW_KEY = 'gitNetworkLive.view';
const SUPPRESSED_KEY_PREFIX = 'gitNetworkLive.suppressed.';
const suppressedByRepo = new Map<string, Set<string>>();
let extensionContextRef: vscode.ExtensionContext | null = null;

function getSuppressedSet(repoRoot: string): Set<string> {
  let set = suppressedByRepo.get(repoRoot);
  if (!set) {
    const saved = extensionContextRef?.globalState.get<string[]>(`${SUPPRESSED_KEY_PREFIX}${repoRoot}`) ?? [];
    set = new Set(saved.filter((id) => typeof id === 'string'));
    suppressedByRepo.set(repoRoot, set);
  }
  return set;
}

async function saveSuppressedSet(repoRoot: string, set: Set<string>): Promise<void> {
  const key = `${SUPPRESSED_KEY_PREFIX}${repoRoot}`;
  await extensionContextRef?.globalState.update(key, set.size > 0 ? Array.from(set) : undefined);
}

function refFingerprint(snapshot: RepoSnapshot): string {
  // The deep scan is mostly about the default branch and local branches. It also compares these with remote branches, but
  // a fetch must not throw away a slow scan, so fetched refs and tags do not outdate it.
  const refs = snapshot.refs
    .filter((ref) => ref.kind === 'local')
    .map((ref) => `${ref.name}:${ref.sha}`)
    .sort();
  return [snapshot.defaultBranch ?? '', snapshot.defaultSha ?? '', ...refs].join('\n');
}

/** Where the branches are that the findings name, as far as the name is clear. Local names win over remote ones. */
function tipsOfNamedBranches(findings: Finding[], refs: RepoSnapshot['refs']): Record<string, string> {
  const named = new Set(
    findings.flatMap(({ untrusted }) => [untrusted.branch, untrusted.branches, untrusted.conflicts_with].flat()),
  );
  const tips = new Map<string, { ref: string; sha: string }>();
  const ambiguous = new Set<string>();
  for (const kind of ['remote', 'local']) {
    for (const ref of refs) {
      const name = sanitizeUntrusted(ref.name);
      if (ref.kind !== kind || !named.has(name)) continue;
      // Long names are shortened, and then two of them can look the same.
      if ((tips.get(name)?.ref ?? ref.name) !== ref.name) ambiguous.add(name);
      tips.set(name, { ref: ref.name, sha: ref.sha });
    }
  }
  return Object.fromEntries(
    Array.from(tips, ([name, { sha }]) => [name, sha]).filter(([name]) => !ambiguous.has(name)),
  );
}

async function sendFindings(repoRoot: string, gen = sessionGen): Promise<void> {
  if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
  try {
    const snapshot = await collectRepoSnapshot(repoRoot, { limit: Math.max(settings.initialCommits, 2000) });
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    const base = (await analyzeRepository(snapshot)).findings;
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    // Deep results stay valid across refreshes until a ref moves.
    const deep = deepScanByRepo.get(repoRoot);
    const deepScanned = deep !== undefined && deep.fingerprint === refFingerprint(snapshot);
    if (deep && !deepScanned) deepScanByRepo.delete(repoRoot);
    const findings = deepScanned ? sortFindings([...base, ...deep.findings]) : base;
    cachedFindingsByRepo.set(repoRoot, findings);
    if (snapshot.defaultSha) defaultTipByRepo.set(repoRoot, snapshot.defaultSha);
    panel.webview.postMessage({
      type: 'findings',
      findings,
      suppressed: Array.from(getSuppressedSet(repoRoot)),
      deepScanned,
      deepSkipped: deepScanned ? deep.skipped : [],
      branchTips: tipsOfNamedBranches(findings, snapshot.refs),
      deepScanning: deepScansRunning.has(repoRoot),
    });
  } catch (error) {
    output.appendLine(`Findings scan skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function runFindingsDeepScan(repoRoot: string): Promise<void> {
  if (deepScansRunning.has(repoRoot)) return;
  deepScansRunning.add(repoRoot);
  let failure: string | null = null;
  try {
    const snapshot = await collectRepoSnapshot(repoRoot, { limit: Math.max(settings.initialCommits, 2000) });
    const deep = await runDeepScan(snapshot, { includeConflictForecast: true });
    const skipped = deep.skipped.map((item) => `${item.rule}: ${item.why}`);
    if (skipped.length > 0) output.appendLine(`Deep scan was partial: ${skipped.join(', ')}`);
    deepScanByRepo.set(repoRoot, { fingerprint: refFingerprint(snapshot), findings: deep.findings, skipped });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    deepScansRunning.delete(repoRoot);
  }
  // The panel may have been reopened meanwhile, so report to whichever session shows this repo now.
  if (disposed || !panel || panelState?.repoRoot !== repoRoot) return;
  if (failure !== null) {
    output.appendLine(`Deep scan failed: ${failure}`);
    panel.webview.postMessage({ type: 'toast', message: `Deep scan failed: ${failure}`, level: 'error' });
    panel.webview.postMessage({
      type: 'findings',
      findings: cachedFindingsByRepo.get(repoRoot) ?? [],
      suppressed: Array.from(getSuppressedSet(repoRoot)),
      deepScanning: false,
    });
    return;
  }
  await sendFindings(repoRoot);
}

async function searchHistory(query: string, branches?: string[]): Promise<void> {
  if (disposed || !panel || !panelState) return;
  searchAbort?.abort();
  const abort = new AbortController();
  searchAbort = abort;
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const isCurrent = () => !disposed && gen === sessionGen && searchAbort === abort;
  try {
    const [{ commits, truncated }, refInfos] = await Promise.all([
      searchCommits(repoRoot, query, MAX_SEARCH_RESULTS, abort.signal, branches),
      getRefInfos(repoRoot),
    ]);
    if (!isCurrent()) return;
    panel?.webview.postMessage({
      type: 'searchResults',
      query,
      commits: toWebviewCommits(commits, refInfos),
      truncated,
    });
  } catch (error) {
    if (!isCurrent()) return;
    output.appendLine(`History search failed: ${error instanceof Error ? error.message : String(error)}`);
    panel?.webview.postMessage({ type: 'searchResults', query, commits: [], truncated: false, failed: true });
  }
}

async function handleWebviewMessage(message: WebviewToHost): Promise<void> {
  if (disposed || !panelState) return;
  const repoRoot = panelState.repoRoot;

  switch (message.type) {
    case 'ready':
      await refresh(false);
      await sendRepos();
      return;
    case 'loadMore':
      await loadMore();
      return;
    case 'refresh':
      await refresh(false);
      return;
    case 'fetch':
      await doFetch(true);
      return;
    case 'setTheme': {
      settings = { ...settings, theme: message.theme };
      try {
        await vscode.workspace
          .getConfiguration('gitNetworkLive')
          .update('theme', message.theme, vscode.ConfigurationTarget.Global);
      } catch {
        // Ignore config persistence error in restricted/mocked hosts; local state is already updated.
      }
      return;
    }
    case 'toggleFullscreen':
      try {
        await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
        await vscode.commands.executeCommand('workbench.action.toggleMaximizedEditor');
      } catch {
        panel?.webview.postMessage({
          type: 'toast',
          message: 'Full screen is not supported by this editor; the graph still fills the panel.',
          level: 'warn',
        });
      }
      return;
    case 'loadCommitFiles':
      await sendCommitFiles(message.sha);
      return;
    case 'loadCompareFiles':
      await sendCompareFiles(message.a, message.b);
      return;
    case 'openDiff':
      await openDiff(message.a, message.b, message.path, message.title, message.oldPath);
      return;
    case 'action':
      await doAction(message.action);
      return;
    case 'requestForecast':
      await sendForecast();
      return;
    case 'requestSizes':
      await sendCommitSizes(message.shas);
      return;
    case 'selectRepo':
      // Only repositories we offered: the webview does not get to name arbitrary folders.
      if ((await listRepoRoots()).includes(message.root)) await openGraph(message.root);
      return;
    case 'openChange':
      await openWorkingFile(repoRoot, message.path, message.state);
      return;
    case 'openFile':
      await openWorkingFile(repoRoot, message.path);
      return;
    case 'openFound':
      await openFoundFile(repoRoot, message.path, message.line, message.sha);
      return;
    case 'openScm':
      await vscode.commands.executeCommand('workbench.view.scm');
      return;
    case 'saveView':
      await extensionContextRef?.globalState?.update(VIEW_KEY, message.view);
      return;
    case 'showLog':
      output.show(true);
      return;
    case 'openWeb': {
      const url = webUrl && webPageUrl(webUrl, message.page, message.value);
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
      return;
    }
    case 'exportSvg':
      await saveExport(message.filename, message.svg, 'SVG', ['svg']);
      return;
    case 'exportPng':
      await saveExport(message.filename, message.png, 'PNG', ['png']);
      return;
    case 'suppressFinding': {
      const set = getSuppressedSet(repoRoot);
      set.add(message.id);
      await saveSuppressedSet(repoRoot, set);
      const cached = cachedFindingsByRepo.get(repoRoot);
      if (cached && panel && panelState?.repoRoot === repoRoot) {
        panel.webview.postMessage({ type: 'findings', findings: cached, suppressed: Array.from(set) });
      } else {
        void sendFindings(repoRoot);
      }
      return;
    }
    case 'unsuppressFinding': {
      const set = getSuppressedSet(repoRoot);
      set.delete(message.id);
      await saveSuppressedSet(repoRoot, set);
      const cached = cachedFindingsByRepo.get(repoRoot);
      if (cached && panel && panelState?.repoRoot === repoRoot) {
        panel.webview.postMessage({ type: 'findings', findings: cached, suppressed: Array.from(set) });
      } else {
        void sendFindings(repoRoot);
      }
      return;
    }
    case 'runDeepScan':
      void runFindingsDeepScan(repoRoot);
      return;
    case 'searchHistory':
      await searchHistory(message.query, message.branches);
      return;
  }
}

async function saveExport(filename: string, data: string, kind: string, extensions: string[]): Promise<void> {
  if (typeof data !== 'string' || data.length > MAX_EXPORT_BASE64_BYTES) {
    panel?.webview.postMessage({ type: 'exportError', message: 'Export failed: file is too large.' });
    return;
  }
  const buffer = Buffer.from(data, 'base64');
  if (kind === 'PNG' && (buffer.length < PNG_MAGIC.length || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC))) {
    panel?.webview.postMessage({ type: 'exportError', message: 'Export failed: invalid PNG payload.' });
    return;
  }
  if (kind === 'SVG' && !buffer.toString('utf8', 0, Math.min(buffer.length, 256)).trimStart().startsWith('<')) {
    panel?.webview.postMessage({ type: 'exportError', message: 'Export failed: invalid SVG payload.' });
    return;
  }

  const ext = extensions[0] ?? 'svg';
  const base = path.basename(filename || `git-network-export.${ext}`).replace(/[^A-Za-z0-9._-]/g, '_');
  let safeName = base && base !== '.' && base !== '..' ? base : `git-network-export.${ext}`;
  if (!safeName.toLowerCase().endsWith(`.${ext}`)) {
    safeName = `${safeName}.${ext}`;
  }
  const defaultDir = panelState?.repoRoot ?? tmpdir();
  const saved = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(defaultDir, safeName)),
    filters: { [kind]: extensions },
  });
  if (!saved) {
    panel?.webview.postMessage({ type: 'exportSaved', message: 'Export cancelled' });
    return;
  }
  try {
    await vscode.workspace.fs.writeFile(saved, buffer);
    panel?.webview.postMessage({ type: 'exportSaved', message: `${kind} exported to ${saved.fsPath}` });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'exportError', message: `Export failed: ${message}` });
  }
}

function stopRefreshTimer(): void {
  if (workingTimer) clearTimeout(workingTimer);
  workingTimer = null;
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

async function startWatchers(repoRoot: string, gen: number): Promise<void> {
  stopWatchers();
  let dirs: { gitDir: string; commonDir: string };
  try {
    dirs = await getGitDirs(repoRoot);
  } catch (error) {
    output.appendLine(`Live updates unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (disposed || gen !== sessionGen) return;
  // HEAD and FETCH_HEAD are per worktree; branches and tags live in the shared directory.
  const targets: Array<[string, string]> = [
    [dirs.gitDir, 'HEAD'],
    [dirs.gitDir, 'FETCH_HEAD'],
    [dirs.gitDir, '{MERGE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,rebase-merge,rebase-apply}'],
    [dirs.commonDir, 'refs/**'],
    [dirs.commonDir, 'packed-refs'],
    [dirs.commonDir, 'reftable/**'],
  ];
  for (const [base, pattern] of targets) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(base), pattern),
    );
    watcher.onDidChange(() => scheduleRefresh());
    watcher.onDidCreate(() => scheduleRefresh());
    watcher.onDidDelete(() => scheduleRefresh());
    watchers.push(watcher);
  }
  // Staging changes the index but no commit, so only the working state needs a new read.
  const index = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(dirs.gitDir), 'index'),
  );
  index.onDidChange(scheduleWorking);
  index.onDidCreate(scheduleWorking);
  index.onDidDelete(scheduleWorking);
  watchers.push(index);
  // It already watches the working tree, so there is no need for a second watcher on every file.
  const api = await builtInGit();
  if (!api || disposed || gen !== sessionGen) return;
  const follow = (repo: BuiltInRepository) => {
    if (path.relative(repo.rootUri.fsPath, repoRoot) === '') watchers.push(repo.state.onDidChange(scheduleWorking));
  };
  api.repositories.forEach(follow);
  // It may still be looking for repositories when the graph opens.
  watchers.push(api.onDidOpenRepository(follow));
}

function stopWatchers(): void {
  for (const watcher of watchers) watcher.dispose();
  watchers = [];
}

function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  const gen = sessionGen;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (disposed || gen !== sessionGen) return;
    void refresh(true);
  }, DEBOUNCE_MS);
}

function scheduleNextAutoFetch(delayMs: number): void {
  stopAutoFetch();
  if (disposed || !panel || !panelState || settings.autoFetchIntervalSeconds <= 0) return;
  const safeDelay = Math.max(10_000, Number.isFinite(delayMs) ? delayMs : settings.autoFetchIntervalSeconds * 1000);
  const gen = sessionGen;
  autoFetchTimer = setTimeout(() => {
    autoFetchTimer = null;
    if (disposed || gen !== sessionGen || !panel || !panelState) return;
    void doFetch(false, true).finally(() => {
      if (
        !disposed &&
        gen === sessionGen &&
        panel &&
        panelState &&
        settings.autoFetchIntervalSeconds > 0 &&
        !autoFetchTimer
      ) {
        scheduleNextAutoFetch(autoFetchBackoffMs || settings.autoFetchIntervalSeconds * 1000);
      }
    });
  }, safeDelay);
}

function startAutoFetch(): void {
  autoFetchBackoffMs = 0;
  scheduleNextAutoFetch(settings.autoFetchIntervalSeconds * 1000);
}

function stopAutoFetch(): void {
  if (autoFetchTimer) clearTimeout(autoFetchTimer);
  autoFetchTimer = null;
}

function restartAutoFetch(): void {
  startAutoFetch();
}
