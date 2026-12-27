import * as vscode from 'vscode';
import * as path from 'path';
import { tmpdir } from 'os';
import {
  LRUCache,
  cherryPick,
  countCommits,
  createBranch,
  fetchAll,
  getCompareFiles,
  getCommitFiles,
  getRefInfos,
  getRepoInfo,
  loadCommits,
  merge,
  selectRefs,
  checkout,
} from './gitService';
import { AuthorRegistry } from './authorNormalizer';
import { DiffContentProvider, DIFF_SCHEME } from './diffContentProvider';
import { analyzeSnapshot, type Finding } from './findings';
import { collectRepoSnapshot } from './snapshotCollector';
import { createGraphPanel } from './webviewPanel';
import {
  VALID_THEME_PREFERENCES,
  type Commit,
  type ExtensionSettings,
  type FileChange,
  type HostThemeKind,
  type RepoData,
  type ThemePreference,
  type ViewState,
  type WebviewToHost,
} from './types';

interface PanelState {
  repoRoot: string;
  repoName: string;
  loadedCommits: number;
}

const DEBOUNCE_MS = 400;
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
let watchers: vscode.FileSystemWatcher[] = [];
let refreshTimer: NodeJS.Timeout | null = null;
let autoFetchTimer: NodeJS.Timeout | null = null;
let busy = false;
let writeInProgress = false;
let pendingRefresh = false;
let pendingLoadMore = false;
let pendingFetch = false;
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
  const rawAutoFetch = config.get<number>('autoFetchIntervalSeconds', 120);
  return {
    initialCommits: clampInt(config.get<number>('initialCommits', 250), 1, 5000, 250),
    loadMoreStep: clampInt(config.get<number>('loadMoreStep', 250), 1, 5000, 250),
    autoFetchIntervalSeconds:
      Number.isFinite(rawAutoFetch) && rawAutoFetch > 0 ? Math.max(10, Math.trunc(rawAutoFetch)) : 0,
    showRemoteRefs: config.get<boolean>('showRemoteRefs', true),
    dedupeTrackingRefs: config.get<boolean>('dedupeTrackingRefs', true),
    autoOpen: config.get<boolean>('autoOpen', true),
    theme,
    hostThemeKind: resolveHostThemeKind(),
    authorColors: config.get<Record<string, string>>('authorColors', {}) ?? {},
    authorAliases: config.get<Record<string, string>>('authorAliases', {}) ?? {},
  };
}

function emptyViewState(): ViewState {
  return {
    scrollTop: 0,
    scrollLeft: 0,
    zoom: 1,
    selectedSha: null,
    compareA: null,
    compareB: null,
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
  pendingRefresh = false;
  pendingLoadMore = false;
  pendingFetch = false;
  autoFetchBackoffMs = 0;
  return sessionGen;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  disposed = false;
  busy = false;
  writeInProgress = false;
  bumpSession();
  extensionContextRef = context;
  extensionUri = context.extensionUri;
  webviewCacheVersion = context.extension?.packageJSON?.version ?? '';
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

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (disposed) return;
      if (!panel && !settings.autoOpen) return;
      void resolveRepoRoot().then((repoRoot) => {
        if (disposed || !repoRoot) return;
        if (panel || settings.autoOpen) {
          void openGraph(repoRoot);
        }
      });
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
        vscode.window.showErrorMessage(`Git Network Live: ${message}`);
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
  suppressedByRepo.clear();
  panel?.dispose();
  panel = null;
  panelState = null;
  statusBar?.dispose();
  output?.dispose();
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
  const refOptions = {
    showRemoteRefs: settings.showRemoteRefs,
    dedupeTrackingRefs: settings.dedupeTrackingRefs,
  };

  const commits: Commit[] = raw.map((commit) => {
    const author = registry.resolve(commit.authorName, commit.authorEmail);
    const refs = selectRefs(refInfos.get(commit.sha) ?? [], refOptions);
    const refKinds: Record<string, 'local' | 'remote' | 'tag'> = Object.create(null);
    for (const ref of refInfos.get(commit.sha) ?? []) {
      if (refs.includes(ref.name)) refKinds[ref.name] = ref.kind;
    }
    return {
      sha: commit.sha,
      parents: commit.parents,
      authorKey: author.key,
      authorName: author.name,
      authorEmail: author.email,
      authorColor: author.color,
      authorColorLight: author.colorLight,
      date: commit.date,
      subject: commit.subject,
      message: commit.message,
      refs,
      refKinds,
      isMerge: commit.parents.length > 1,
    };
  });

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
  if (panel) panel.dispose();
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
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Git Network Live failed to load ${repoRoot}: ${message}`);
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    return;
  }
  if (disposed || gen !== sessionGen) return;

  panelState = {
    repoRoot,
    repoName: path.basename(repoRoot),
    loadedCommits: data.loadedCommits,
  };

  const createdPanel = createGraphPanel(
    extensionUri,
    `Git Network — ${data.repoName}`,
    handleWebviewMessage,
    webviewCacheVersion,
  );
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
  panel = createdPanel;
  output.appendLine(`Git Network Live panel opened: ${repoRoot}`);
  panel.webview.postMessage({
    type: 'init',
    data,
    config: settings,
    viewState: emptyViewState(),
  });

  startWatchers(repoRoot);
  startAutoFetch();
  void sendFindings(repoRoot, gen);

  if (data.totalCommits === 0) {
    vscode.window.setStatusBarMessage('Git Network Live: repository has no commits yet.', 4000);
  }
}

async function refresh(silent: boolean): Promise<void> {
  if (disposed || !panel || !panelState) return;
  if (busy) {
    pendingRefresh = true;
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
  } catch (error) {
    if (!silent && !disposed && gen === sessionGen) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    }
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
  if (busy) {
    if (!isAuto) pendingFetch = true;
    return;
  }
  const gen = sessionGen;
  const repoRoot = panelState.repoRoot;
  const targetCount = Math.max(settings.initialCommits, panelState.loadedCommits);
  busy = true;
  try {
    await fetchAll(repoRoot);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    autoFetchBackoffMs = 0;
    const data = await loadRepoData(repoRoot, targetCount, 0);
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    panelState.loadedCommits = data.loadedCommits;
    panel.webview.postMessage({ type: 'update', data, config: settings, appended: false });
    void sendFindings(repoRoot, gen);
    if (showInfo) {
      vscode.window.setStatusBarMessage('Git Network Live: fetched and pruned.', 3000);
    }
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
      vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    }
  } finally {
    busy = false;
    drainPending();
  }
}

function drainPending(): void {
  if (disposed || !panel || !panelState) {
    pendingFetch = false;
    pendingLoadMore = false;
    pendingRefresh = false;
    return;
  }
  if (pendingFetch) {
    pendingFetch = false;
    void doFetch(true, false);
  } else if (pendingLoadMore) {
    pendingLoadMore = false;
    void loadMore();
  } else if (pendingRefresh) {
    pendingRefresh = false;
    void refresh(true);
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
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
  }
}

async function runWrite(
  title: string,
  detail: string,
  targetRepo: string,
  action: (repoRoot: string) => Promise<string>,
  success: string,
): Promise<void> {
  if (writeInProgress) {
    panel?.webview.postMessage({
      type: 'toast',
      message: 'Another Git operation is already running. Please wait.',
      level: 'warn',
    });
    return;
  }
  const gen = sessionGen;
  writeInProgress = true;
  let wrote = false;
  try {
    const choice = await vscode.window.showWarningMessage(title, { modal: true, detail }, 'Run');
    if (choice !== 'Run' || disposed || gen !== sessionGen || panelState?.repoRoot !== targetRepo) return;
    await action(targetRepo);
    wrote = true;
  } catch (error) {
    if (disposed || gen !== sessionGen) return;
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    panel?.webview.postMessage({ type: 'toast', message, level: 'error' });
  } finally {
    writeInProgress = false;
  }
  if (wrote) {
    if (!disposed && gen === sessionGen && panelState?.repoRoot === targetRepo) {
      await refresh(false);
    }
    vscode.window.setStatusBarMessage(`Git Network Live: ${success}`, 4000);
  }
}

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

async function sendFindings(repoRoot: string, gen = sessionGen): Promise<void> {
  if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
  try {
    const snapshot = await collectRepoSnapshot(repoRoot, { limit: Math.max(settings.initialCommits, 2000) });
    if (disposed || gen !== sessionGen || !panel || panelState?.repoRoot !== repoRoot) return;
    const { findings } = analyzeSnapshot(snapshot);
    cachedFindingsByRepo.set(repoRoot, findings);
    panel.webview.postMessage({
      type: 'findings',
      findings,
      suppressed: Array.from(getSuppressedSet(repoRoot)),
    });
  } catch (error) {
    output.appendLine(`Findings scan skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function handleWebviewMessage(message: WebviewToHost): Promise<void> {
  if (disposed || !panelState) return;
  const repoRoot = panelState.repoRoot;
  const repoName = sanitizeLabel(panelState.repoName);

  switch (message.type) {
    case 'ready':
      await refresh(false);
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
    case 'checkout': {
      const refLabel = sanitizeLabel(message.ref);
      await runWrite(
        `Checkout ${refLabel}?`,
        `Checkout ${refLabel} in ${repoName}? This changes HEAD and the working tree.`,
        repoRoot,
        (target) => checkout(target, message.ref),
        'checkout complete',
      );
      return;
    }
    case 'createBranch': {
      const gen = sessionGen;
      const name =
        message.name?.trim() ||
        (
          await vscode.window.showInputBox({
            prompt: `New branch name at ${message.startSha.slice(0, 10)}`,
            value: `feature/${message.startSha.slice(0, 7)}`,
            ignoreFocusOut: true,
          })
        )?.trim();
      if (!name || disposed || gen !== sessionGen || panelState?.repoRoot !== repoRoot) return;
      const safeName = sanitizeLabel(name);
      await runWrite(
        `Create branch "${safeName}"?`,
        `Create branch "${safeName}" at ${message.startSha.slice(0, 10)} in ${repoName}.`,
        repoRoot,
        (target) => createBranch(target, name, message.startSha),
        'branch created',
      );
      return;
    }
    case 'merge': {
      const branchLabel = sanitizeLabel(message.branch);
      await runWrite(
        `Merge ${branchLabel} into the current branch?`,
        `This writes to the current branch in ${repoName} and may create merge conflicts.`,
        repoRoot,
        (target) => merge(target, message.branch),
        'merge complete',
      );
      return;
    }
    case 'cherryPick':
      await runWrite(
        `Cherry-pick ${message.sha.slice(0, 10)} onto the current branch?`,
        `This writes to the current branch in ${repoName}.`,
        repoRoot,
        (target) => cherryPick(target, message.sha),
        'cherry-pick complete',
      );
      return;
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
    panel?.webview.postMessage({ type: 'exportError', message: 'Export canceled.' });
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
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function startWatchers(repoRoot: string): void {
  stopWatchers();
  const patterns = ['.git/HEAD', '.git/refs/**', '.git/packed-refs', '.git/FETCH_HEAD'];
  for (const pattern of patterns) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(repoRoot, pattern));
    watcher.onDidChange(() => scheduleRefresh());
    watcher.onDidCreate(() => scheduleRefresh());
    watcher.onDidDelete(() => scheduleRefresh());
    watchers.push(watcher);
  }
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
