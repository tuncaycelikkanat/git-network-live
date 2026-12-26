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
import { analyzeSnapshot } from './findings';
import { collectRepoSnapshot } from './snapshotCollector';
import { createGraphPanel } from './webviewPanel';
import type { Commit, ExtensionSettings, FileChange, RepoData, ViewState, WebviewToHost } from './types';

interface PanelState {
  repoRoot: string;
  repoName: string;
  loadedCommits: number;
}

const DEBOUNCE_MS = 400;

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
let watchers: vscode.FileSystemWatcher[] = [];
let refreshTimer: NodeJS.Timeout | null = null;
let autoFetchTimer: NodeJS.Timeout | null = null;
let busy = false;
let pendingRefresh = false;
let pendingLoadMore = false;
let pendingFetch = false;
let autoFetchBackoffMs = 0;
let sessionGen = 0;
let disposed = false;
const MAX_EXPORT_BASE64_BYTES = 20 * 1024 * 1024;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function sanitizeLabel(value: string): string {
  return (value ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 160);
}

function readSettings(): ExtensionSettings {
  const config = vscode.workspace.getConfiguration('gitNetworkLive');
  const themeSetting = config.get<'auto' | 'github-dark' | 'github-light'>('theme', 'auto');
  const theme: 'dark' | 'light' =
    themeSetting === 'github-dark'
      ? 'dark'
      : themeSetting === 'github-light'
        ? 'light'
        : vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Light
          ? 'light'
          : 'dark';
  return {
    initialCommits: clampInt(config.get<number>('initialCommits', 250), 1, 5000, 250),
    loadMoreStep: clampInt(config.get<number>('loadMoreStep', 250), 1, 5000, 250),
    autoFetchIntervalSeconds:
      Number.isFinite(config.get<number>('autoFetchIntervalSeconds', 120)) &&
      config.get<number>('autoFetchIntervalSeconds', 120) > 0
        ? Math.max(10, Math.trunc(config.get<number>('autoFetchIntervalSeconds', 120)))
        : 0,
    showRemoteRefs: config.get<boolean>('showRemoteRefs', true),
    dedupeTrackingRefs: config.get<boolean>('dedupeTrackingRefs', true),
    autoOpen: config.get<boolean>('autoOpen', true),
    theme,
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

export async function activate(context: vscode.ExtensionContext): Promise<void> {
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
      panel = null;
      panelState = null;
      existing?.dispose();
      await openGraph();
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      const keys = event.affectsConfiguration('gitNetworkLive') ? ['gitNetworkLive'] : [];
      if (keys.length === 0) return;
      settings = readSettings();
      registry = new AuthorRegistry({
        authorAliases: settings.authorAliases,
        authorColors: settings.authorColors,
      });
      if (settings.autoFetchIntervalSeconds !== undefined) {
        restartAutoFetch();
      }
      if (panel) void refresh(false);
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (!panel) return;
      settings = readSettings();
      void refresh(false);
    }),
  );

  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => void openGraph()));

  if (settings.autoOpen) {
    void maybeAutoOpen().catch(() => undefined);
  }

  output.appendLine('Git Network Live activated.');
}

async function maybeAutoOpen(): Promise<void> {
  // The Git extension is sometimes still loading when we activate. Give it a
  // few short retries instead of silently skipping the automatic open.
  const attempts = 8;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const repoRoot = await resolveRepoRoot();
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
  sessionGen += 1;
  stopRefreshTimer();
  stopWatchers();
  stopAutoFetch();
  fileCache.clear();
  compareCache.clear();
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
    const refKinds: Record<string, 'local' | 'remote' | 'tag'> = {};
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
  const repoRoot = preferredRepoRoot ?? (await resolveRepoRoot());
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

  if (panel) panel.dispose();

  registry = new AuthorRegistry({
    authorAliases: settings.authorAliases,
    authorColors: settings.authorColors,
  });
  diffProvider.setRepoRoot(repoRoot);

  let data: RepoData;
  try {
    data = await loadRepoData(repoRoot, settings.initialCommits, 0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Git Network Live failed to load ${repoRoot}: ${message}`);
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    return;
  }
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
    panel = null;
    panelState = null;
    diffProvider.setRepoRoot(null);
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
  void sendFindings(repoRoot);

  if (data.totalCommits === 0) {
    vscode.window.setStatusBarMessage('Git Network Live: repository has no commits yet.', 4000);
  }
}

async function refresh(silent: boolean): Promise<void> {
  if (!panelState) return;
  if (busy) {
    // Coalesce concurrent refreshes so updates arriving while busy are never dropped (B11).
    pendingRefresh = true;
    return;
  }
  busy = true;
  try {
    const data = await loadRepoData(
      panelState.repoRoot,
      Math.max(settings.initialCommits, panelState.loadedCommits),
      0,
    );
    panelState.loadedCommits = data.loadedCommits;
    panel?.webview.postMessage({ type: 'update', data, config: settings, appended: false });
    void sendFindings(panelState.repoRoot);
  } catch (error) {
    if (!silent) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    }
  } finally {
    busy = false;
    drainPending();
  }
}

async function loadMore(): Promise<void> {
  if (!panelState) return;
  if (busy) {
    pendingLoadMore = true;
    return;
  }
  busy = true;
  try {
    const data = await loadRepoData(panelState.repoRoot, settings.loadMoreStep, panelState.loadedCommits);
    panelState.loadedCommits = data.loadedCommits;
    panel?.webview.postMessage({ type: 'update', data, config: settings, appended: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'error', message });
  } finally {
    busy = false;
    drainPending();
  }
}

async function doFetch(showInfo: boolean, isAuto = false): Promise<void> {
  if (!panelState) return;
  if (busy) {
    if (!isAuto) pendingFetch = true;
    return;
  }
  busy = true;
  try {
    await fetchAll(panelState.repoRoot);
    autoFetchBackoffMs = 0;
    const data = await loadRepoData(
      panelState.repoRoot,
      Math.max(settings.initialCommits, panelState.loadedCommits),
      0,
    );
    panelState.loadedCommits = data.loadedCommits;
    panel?.webview.postMessage({ type: 'update', data, config: settings, appended: false });
    void sendFindings(panelState.repoRoot);
    if (showInfo) {
      vscode.window.setStatusBarMessage('Git Network Live: fetched and pruned.', 3000);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isAuto) {
      // Auto-fetch stays silent when offline and backs off exponentially (B12).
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
  if (!panelState) return;
  const cached = fileCache.get(sha);
  if (cached) {
    panel?.webview.postMessage({ type: 'commitFiles', sha, files: cached });
    return;
  }
  try {
    const files = await getCommitFiles(panelState.repoRoot, sha);
    fileCache.set(sha, files);
    panel?.webview.postMessage({ type: 'commitFiles', sha, files });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'error', message });
  }
}

async function sendCompareFiles(a: string, b: string): Promise<void> {
  if (!panelState) return;
  const key = `${a}..${b}`;
  const cached = compareCache.get(key);
  if (cached) {
    panel?.webview.postMessage({ type: 'compareFiles', a, b, files: cached });
    return;
  }
  try {
    const files = await getCompareFiles(panelState.repoRoot, a, b);
    compareCache.set(key, files);
    panel?.webview.postMessage({ type: 'compareFiles', a, b, files });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    panel?.webview.postMessage({ type: 'error', message });
  }
}

async function openDiff(a: string, b: string, filePath: string, title: string, oldPath?: string): Promise<void> {
  if (!panelState) return;
  diffProvider.setRepoRoot(panelState.repoRoot);
  const leftPath = oldPath ?? filePath;
  const repoParam = encodeURIComponent(panelState.repoRoot);
  const left = vscode.Uri.parse(
    `${DIFF_SCHEME}://left?repo=${repoParam}&a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}&path=${encodeURIComponent(leftPath)}`,
  );
  const right = vscode.Uri.parse(
    `${DIFF_SCHEME}://right?repo=${repoParam}&a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}&path=${encodeURIComponent(filePath)}`,
  );
  try {
    await vscode.commands.executeCommand('vscode.diff', left, right, title, {
      preview: true,
      preserveFocus: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
  }
}

async function runWrite(title: string, detail: string, action: () => Promise<string>, success: string): Promise<void> {
  const choice = await vscode.window.showWarningMessage(title, { modal: true, detail }, 'Run');
  if (choice !== 'Run') return;
  try {
    await action();
    await refresh(false);
    vscode.window.setStatusBarMessage(`Git Network Live: ${success}`, 4000);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Git Network Live: ${message}`);
    panel?.webview.postMessage({ type: 'toast', message, level: 'error' });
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
  await extensionContextRef?.globalState.update(`${SUPPRESSED_KEY_PREFIX}${repoRoot}`, Array.from(set));
}

async function sendFindings(repoRoot: string): Promise<void> {
  if (!panelState || panelState.repoRoot !== repoRoot) return;
  try {
    const snapshot = await collectRepoSnapshot(repoRoot, { limit: Math.max(settings.initialCommits, 2000) });
    if (!panelState || panelState.repoRoot !== repoRoot) return;
    const { findings } = analyzeSnapshot(snapshot);
    panel?.webview.postMessage({
      type: 'findings',
      findings,
      suppressed: Array.from(getSuppressedSet(repoRoot)),
    });
  } catch (error) {
    output.appendLine(`Findings scan skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function handleWebviewMessage(message: WebviewToHost): Promise<void> {
  if (!panelState) return;
  switch (message.type) {
    case 'ready':
      // The host may post init before the webview has registered its message
      // listener. Ask for a fresh update on ready so that initial load cannot
      // be lost in that race.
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
        `Checkout ${refLabel} in ${sanitizeLabel(panelState.repoName)}? This changes HEAD and the working tree.`,
        () => checkout(panelState!.repoRoot, message.ref),
        'checkout complete',
      );
      return;
    }
    case 'createBranch': {
      // VS Code webviews do not support window.prompt(); ask on the host instead (B2).
      const name =
        message.name?.trim() ||
        (
          await vscode.window.showInputBox({
            prompt: `New branch name at ${message.startSha.slice(0, 10)}`,
            value: `feature/${message.startSha.slice(0, 7)}`,
            ignoreFocusOut: true,
          })
        )?.trim();
      if (!name) return;
      await runWrite(
        `Create branch "${name}"?`,
        `Create branch "${name}" at ${message.startSha.slice(0, 10)} in ${panelState!.repoName}.`,
        () => createBranch(panelState!.repoRoot, name, message.startSha),
        'branch created',
      );
      return;
    }
    case 'merge':
      await runWrite(
        `Merge ${message.branch} into the current branch?`,
        `This writes to the current branch in ${panelState!.repoName} and may create merge conflicts.`,
        () => merge(panelState!.repoRoot, message.branch),
        'merge complete',
      );
      return;
    case 'cherryPick':
      await runWrite(
        `Cherry-pick ${message.sha.slice(0, 10)} onto the current branch?`,
        `This writes to the current branch in ${panelState!.repoName}.`,
        () => cherryPick(panelState!.repoRoot, message.sha),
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
      const repoRoot = panelState.repoRoot;
      const set = getSuppressedSet(repoRoot);
      set.add(message.id);
      await saveSuppressedSet(repoRoot, set);
      void sendFindings(repoRoot);
      return;
    }
    case 'unsuppressFinding': {
      const repoRoot = panelState.repoRoot;
      const set = getSuppressedSet(repoRoot);
      set.delete(message.id);
      await saveSuppressedSet(repoRoot, set);
      void sendFindings(repoRoot);
      return;
    }
  }
}

async function saveExport(filename: string, data: string, kind: string, extensions: string[]): Promise<void> {
  if (typeof data !== 'string' || data.length > MAX_EXPORT_BASE64_BYTES) {
    panel?.webview.postMessage({ type: 'exportError', message: 'Export failed: file is too large.' });
    return;
  }
  const ext = extensions[0] ?? 'svg';
  const base = path.basename(filename || `git-network-export.${ext}`).replace(/[^A-Za-z0-9._-]/g, '_');
  const safeName = base && base !== '.' && base !== '..' ? base : `git-network-export.${ext}`;
  const saved = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(tmpdir(), safeName)),
    filters: { [kind]: extensions },
  });
  if (!saved) {
    panel?.webview.postMessage({ type: 'exportError', message: 'Export canceled.' });
    return;
  }
  try {
    await vscode.workspace.fs.writeFile(saved, Buffer.from(data, 'base64'));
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
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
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
