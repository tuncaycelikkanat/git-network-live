import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const posted: Array<Record<string, any>> = [];
  const panels: any[] = [];
  const messageHandlers: Array<(message: any) => void> = [];
  const disposeHandlers: Array<() => void> = [];
  const watchers: any[] = [];
  const configCallbacks: Array<(event: any) => void> = [];
  const themeCallbacks: Array<() => void> = [];
  const commands = new Map<string, (...args: any[]) => any>();
  const configValues: Record<string, unknown> = {
    initialCommits: 5,
    loadMoreStep: 3,
    autoFetchIntervalSeconds: 0,
    showRemoteRefs: true,
    dedupeTrackingRefs: true,
    autoOpen: false,
    theme: 'auto',
  };
  const activeColorTheme = { kind: 2 };
  const activeTextEditor: any = undefined;
  const getWorkspaceFolder = vi.fn(() => undefined as any);
  const showWarningMessage = vi.fn();
  const showErrorMessage = vi.fn();
  const showSaveDialog = vi.fn();
  const writeFile = vi.fn(async (_uri: unknown, _content: Uint8Array) => undefined);
  const setStatusBarMessage = vi.fn();
  const executeCommand = vi.fn(async () => undefined);
  const output = { appendLine: vi.fn(), dispose: vi.fn() };
  const statusBar = { text: '', tooltip: '', command: '', show: vi.fn(), dispose: vi.fn() };

  const createWebviewPanel = vi.fn(() => {
    const panel = {
      webview: {
        postMessage: (message: Record<string, unknown>) => posted.push(message),
        onDidReceiveMessage: (callback: (message: any) => void) => messageHandlers.push(callback),
        asWebviewUri: (uri: unknown) => uri,
        html: '',
      },
      reveal: vi.fn(),
      dispose: vi.fn(),
      onDidDispose: (callback: () => void) => disposeHandlers.push(callback),
    };
    panels.push(panel);
    return panel;
  });

  return {
    posted,
    panels,
    messageHandlers,
    disposeHandlers,
    watchers,
    configCallbacks,
    themeCallbacks,
    commands,
    configValues,
    activeColorTheme,
    activeTextEditor,
    getWorkspaceFolder,
    showWarningMessage,
    showErrorMessage,
    showSaveDialog,
    writeFile,
    setStatusBarMessage,
    executeCommand,
    output,
    statusBar,
    createWebviewPanel,
    repoRoot: '',
    folderOverride: null as any[] | null,
  };
});

vi.mock('vscode', () => ({
  window: {
    get activeTextEditor() {
      return mocks.activeTextEditor;
    },
    activeColorTheme: mocks.activeColorTheme,
    createOutputChannel: () => mocks.output,
    createStatusBarItem: () => mocks.statusBar,
    createWebviewPanel: mocks.createWebviewPanel,
    showWarningMessage: mocks.showWarningMessage,
    showErrorMessage: mocks.showErrorMessage,
    showSaveDialog: mocks.showSaveDialog,
    setStatusBarMessage: mocks.setStatusBarMessage,
    onDidChangeActiveColorTheme: (callback: () => void) => {
      mocks.themeCallbacks.push(callback);
      return { dispose: vi.fn() };
    },
  },
  workspace: {
    fs: { writeFile: mocks.writeFile },
    get workspaceFolders() {
      return mocks.folderOverride ?? [{ uri: { fsPath: mocks.repoRoot, scheme: 'file' }, name: 'repo' }];
    },
    getConfiguration: () => ({
      get: (key: string, defaultValue: unknown) => (key in mocks.configValues ? mocks.configValues[key] : defaultValue),
      update: vi.fn(async (key: string, value: unknown) => {
        mocks.configValues[key] = value;
      }),
    }),
    getWorkspaceFolder: mocks.getWorkspaceFolder,
    onDidChangeConfiguration: (callback: (event: any) => void) => {
      mocks.configCallbacks.push(callback);
      return { dispose: vi.fn() };
    },
    onDidChangeWorkspaceFolders: () => ({ dispose: vi.fn() }),
    registerTextDocumentContentProvider: () => ({ dispose: vi.fn() }),
    createFileSystemWatcher: (pattern: unknown) => {
      const watcher = {
        pattern,
        changeCallback: undefined as (() => void) | undefined,
        createCallback: undefined as (() => void) | undefined,
        deleteCallback: undefined as (() => void) | undefined,
        onDidChange: (callback: () => void) => {
          watcher.changeCallback = callback;
        },
        onDidCreate: (callback: () => void) => {
          watcher.createCallback = callback;
        },
        onDidDelete: (callback: () => void) => {
          watcher.deleteCallback = callback;
        },
        dispose: vi.fn(),
      };
      mocks.watchers.push(watcher);
      return watcher;
    },
  },
  RelativePattern: class RelativePattern {
    constructor(
      public base: string,
      public pattern: string,
    ) {}
  },
  Uri: {
    from: (components: { scheme: string; authority?: string; path?: string; query?: string }) => ({
      scheme: components.scheme,
      authority: components.authority ?? '',
      path: components.path ?? '',
      query: components.query ?? '',
      toString: () =>
        `${components.scheme}://${components.authority ?? ''}${components.path ?? ''}${components.query ? `?${components.query}` : ''}`,
    }),
    parse: (value: string) => {
      const [withoutQuery, query = ''] = value.split('?');
      const [scheme, path] = withoutQuery.split('://');
      return {
        scheme,
        path,
        query,
        toString: () => value,
      };
    },
    file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
      fsPath: [base.fsPath, ...parts].join('/'),
      toString: () => [base.fsPath, ...parts].join('/'),
    }),
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  ViewColumn: { Active: 1 },
  StatusBarAlignment: { Left: 1 },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  commands: {
    registerCommand: (name: string, callback: (...args: any[]) => any) => {
      mocks.commands.set(name, callback);
      return { dispose: vi.fn() };
    },
    executeCommand: mocks.executeCommand,
  },
}));

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

const repos: string[] = [];

const initRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-extension-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
};

const write = (cwd: string, path: string, content: string): void => {
  const full = join(cwd, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
};

const commit = (cwd: string, message: string): string => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
  return git(cwd, 'rev-parse', 'HEAD').trim();
};

const waitForPosted = async (
  predicate: (message: Record<string, any>) => boolean,
  timeout = 4000,
): Promise<Record<string, any>> => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const found = mocks.posted.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for a webview message');
};

const lastUpdate = () =>
  [...mocks.posted].reverse().find((message) => message.type === 'update') as
    { type: 'update'; data: any; config: any; appended: boolean } | undefined;

describe('extension host with mocked vscode and a real git repository', () => {
  beforeEach(() => {
    mocks.posted.length = 0;
    mocks.panels.length = 0;
    mocks.messageHandlers.length = 0;
    mocks.disposeHandlers.length = 0;
    mocks.watchers.length = 0;
    mocks.configCallbacks.length = 0;
    mocks.themeCallbacks.length = 0;
    mocks.commands.clear();
    mocks.repoRoot = '';
    mocks.folderOverride = null;
    mocks.configValues.initialCommits = 5;
    mocks.configValues.loadMoreStep = 3;
    mocks.configValues.autoFetchIntervalSeconds = 0;
    mocks.configValues.showRemoteRefs = true;
    mocks.configValues.dedupeTrackingRefs = true;
    mocks.configValues.autoOpen = false;
    mocks.configValues.theme = 'auto';
    mocks.configValues.authorColors = {};
    mocks.configValues.authorAliases = {};
    mocks.statusBar.dispose.mockClear();
    mocks.output.dispose.mockClear();
    mocks.activeColorTheme.kind = 2;
    mocks.activeTextEditor = undefined;
    mocks.getWorkspaceFolder.mockReset().mockReturnValue(undefined);
    mocks.showWarningMessage.mockReset();
    mocks.showWarningMessage.mockResolvedValue(undefined);
    mocks.showErrorMessage.mockClear();
    mocks.showSaveDialog.mockReset();
    mocks.showSaveDialog.mockResolvedValue({
      fsPath: '/tmp/git-network-export.svg',
      toString: () => 'file:///tmp/git-network-export.svg',
    });
    mocks.writeFile.mockClear();
    mocks.setStatusBarMessage.mockClear();
    mocks.executeCommand.mockClear();
    mocks.createWebviewPanel.mockClear();
  });

  it('auto opens when autoOpen is enabled and finds a repo among multiple folders', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    const nonRepo = mkdtempSync(join(tmpdir(), 'gnl-auto-'));
    repos.push(nonRepo);
    writeFileSync(join(nonRepo, 'x.txt'), 'x\n');
    mocks.folderOverride = [
      { uri: { fsPath: nonRepo, scheme: 'file' }, name: 'nonrepo' },
      { uri: { fsPath: repo, scheme: 'file' }, name: 'repo' },
    ];
    mocks.configValues.autoOpen = true;

    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await vi.waitFor(() => expect(mocks.panels).toHaveLength(1));
    const init = await waitForPosted((message) => message.type === 'init');
    expect(init.data.repoName).toBe(basename(repo));
    deactivate();
  });

  it('refreshes when webview ready arrives after init', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await mocks.commands.get('gitNetworkLive.open')!();
    await vi.waitFor(() => expect(mocks.panels).toHaveLength(1));

    const handler = mocks.messageHandlers[0];
    const start = mocks.posted.length;
    await handler({ type: 'ready' });
    await vi.waitFor(() => {
      const update = mocks.posted.slice(start).find((message) => message.type === 'update' && !message.appended);
      expect(update).toBeTruthy();
      expect((update as any).data.commits.length).toBeGreaterThan(0);
    });
    deactivate();
  });

  it('rebuilds the panel when reload is invoked', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await mocks.commands.get('gitNetworkLive.open')!();
    await vi.waitFor(() => expect(mocks.panels).toHaveLength(1));

    const oldPanel = mocks.panels[0];
    const start = mocks.posted.length;
    await mocks.commands.get('gitNetworkLive.reload')!();
    await vi.waitFor(() => expect(mocks.panels).toHaveLength(2));
    expect(oldPanel.dispose).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const init = mocks.posted.slice(start).find((message) => message.type === 'init');
      expect(init).toBeTruthy();
    });
    deactivate();
  });

  it('opens, pages, shows files/compares, confirms writes and reacts to changes', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;

    write(repo, 'base.txt', 'base\n');
    const base = commit(repo, 'base');
    write(repo, 'main.txt', 'main 1\n');
    commit(repo, 'main one');

    git(repo, 'checkout', '-q', '-b', 'feature', base);
    write(repo, 'feature.txt', 'feature\n');
    commit(repo, 'feature work');

    git(repo, 'checkout', '-q', 'main');

    git(repo, 'merge', '--no-ff', '-m', 'merge feature', 'feature');
    const mergeSha = git(repo, 'rev-parse', 'HEAD').trim();

    write(repo, 'main.txt', 'main 3\n');
    const mainThree = commit(repo, 'main three');
    git(repo, 'tag', 'v1.0.0', mainThree);
    write(repo, 'main.txt', 'main 4\n');
    commit(repo, 'main four');
    write(repo, 'main.txt', 'main 5\n');
    commit(repo, 'main five');
    write(repo, 'main.txt', 'main 6\n');
    commit(repo, 'main six');
    expect(git(repo, 'rev-list', '--all', '--count').trim()).toBe('8');

    const { activate, deactivate } = await import('../src/extension');
    mocks.activeTextEditor = { document: { uri: { scheme: 'file', fsPath: repo } } };
    mocks.getWorkspaceFolder.mockReturnValue(undefined);
    await activate({
      extensionUri: { fsPath: '/ext', toString: () => 'file:///ext' },
      subscriptions: [],
    } as never);

    await mocks.commands.get('gitNetworkLive.open')!();
    const init = await waitForPosted((message) => message.type === 'init');
    expect(init.data.commits).toHaveLength(5);
    expect(init.data.totalCommits).toBe(8);
    expect(init.data.loadedCommits).toBe(5);
    expect(init.data.hasMore).toBe(true);
    expect(init.data.branch).toBe('main');
    expect(init.config.theme).toBe('auto');
    expect(init.config.hostThemeKind).toBe('dark');
    expect(init.data.commits.some((commit: any) => commit.refs.includes('v1.0.0'))).toBe(true);
    expect(init.data.headSha).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    expect(base).not.toBe('');

    mocks.getWorkspaceFolder.mockReturnValue({ uri: { fsPath: repo }, name: 'repo' });
    await mocks.commands.get('gitNetworkLive.open')!();
    await waitForPosted((message) => message.type === 'update' && !message.appended);

    const handler = mocks.messageHandlers[0];
    await handler({ type: 'ready' });

    const refreshA = handler({ type: 'refresh' });
    const refreshB = handler({ type: 'refresh' });
    await Promise.all([refreshA, refreshB]);

    const firstMore = handler({ type: 'loadMore' });
    const secondMore = handler({ type: 'loadMore' });
    await Promise.all([firstMore, secondMore]);
    const appended = await waitForPosted((message) => message.type === 'update' && message.appended === true);
    expect(appended.data.commits).toHaveLength(3);
    expect(appended.data.loadedCommits).toBe(8);
    expect(appended.data.totalCommits).toBe(8);
    expect(appended.data.hasMore).toBe(false);

    const head = init.data.headSha as string;
    await handler({ type: 'loadCommitFiles', sha: head });
    const commitFiles = await waitForPosted((message) => message.type === 'commitFiles' && message.sha === head);
    expect(commitFiles.files.length).toBeGreaterThan(0);

    await handler({ type: 'loadCompareFiles', a: base, b: head });
    const compareFiles = await waitForPosted(
      (message) => message.type === 'compareFiles' && message.a === base && message.b === head,
    );
    expect(compareFiles.files.length).toBeGreaterThan(0);

    await handler({ type: 'openDiff', a: base, b: head, path: 'main.txt', title: 'diff' });
    await waitForPosted(() => mocks.executeCommand.mock.calls.length > 0);
    expect(mocks.executeCommand).toHaveBeenCalledWith(
      'vscode.diff',
      expect.objectContaining({ scheme: 'git-network-live-diff' }),
      expect.objectContaining({ scheme: 'git-network-live-diff' }),
      'diff',
      expect.objectContaining({ preview: true }),
    );

    mocks.showWarningMessage.mockResolvedValue('Run');
    await handler({ type: 'checkout', ref: 'feature' });
    const checkoutUpdate = await waitForPosted(
      (message) => message.type === 'update' && !message.appended && message.data.branch === 'feature',
    );
    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      'Checkout feature?',
      expect.objectContaining({ modal: true, detail: expect.stringContaining('feature') }),
      'Run',
    );
    expect(checkoutUpdate.data.branch).toBe('feature');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('feature');

    mocks.showWarningMessage.mockResolvedValue('Run');
    const beforeCheckoutMain = mocks.posted.length;
    await handler({ type: 'checkout', ref: 'main' });
    await vi.waitFor(() =>
      expect(
        mocks.posted
          .slice(beforeCheckoutMain)
          .some((message) => message.type === 'update' && !message.appended && message.data.branch === 'main'),
      ).toBe(true),
    );
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');

    mocks.showWarningMessage.mockResolvedValue('Run');
    mocks.setStatusBarMessage.mockClear();
    await handler({ type: 'createBranch', name: 'host-feature', startSha: base });
    await vi.waitFor(
      () => expect(mocks.setStatusBarMessage).toHaveBeenCalledWith('Git Network Live: branch created', 4000),
      { timeout: 10_000 },
    );
    expect(git(repo, 'rev-parse', 'host-feature').trim()).toBe(base);

    write(repo, 'host-feature.txt', 'host feature\n');
    git(repo, 'checkout', '-q', 'host-feature');
    const hostFeatureHead = commit(repo, 'host feature commit');
    git(repo, 'checkout', '-q', 'main');

    mocks.showWarningMessage.mockResolvedValue('Run');
    const beforeMerge = mocks.posted.length;
    await handler({ type: 'merge', branch: 'host-feature' });
    const isMergeCommit = (sha: string) =>
      git(repo, 'rev-list', '--parents', '-n', '1', sha).trim().split(' ').length === 3;
    await vi.waitFor(
      () =>
        expect(
          mocks.posted
            .slice(beforeMerge)
            .some(
              (message) =>
                message.type === 'update' &&
                !message.appended &&
                message.data.branch === 'main' &&
                message.data.totalCommits === 10 &&
                isMergeCommit(message.data.headSha),
            ),
        ).toBe(true),
      { timeout: 10_000 },
    );
    const mergeUpdate = mocks.posted
      .slice(beforeMerge)
      .find(
        (message) =>
          message.type === 'update' &&
          !message.appended &&
          message.data.branch === 'main' &&
          message.data.totalCommits === 10 &&
          isMergeCommit(message.data.headSha),
      ) as {
      type: 'update';
      data: { totalCommits: number; headSha: string };
    };
    expect(mergeUpdate.data.totalCommits).toBe(10);
    expect(git(repo, 'rev-list', '--parents', '-n', '1', mergeUpdate.data.headSha).trim().split(' ')).toHaveLength(3);

    mocks.showWarningMessage.mockResolvedValue('Run');
    await handler({ type: 'cherryPick', sha: hostFeatureHead });
    await waitForPosted(
      (message) => message.type === 'update' && !message.appended && message.data.headSha !== mergeSha,
    );
    expect(git(repo, 'show', 'HEAD:host-feature.txt')).toContain('host feature');
    expect(git(repo, 'rev-parse', 'HEAD').trim()).not.toBe(hostFeatureHead);

    const watcher = mocks.watchers[0];
    expect(watcher).toBeDefined();
    expect(String(watcher.pattern.pattern)).toBe('.git/HEAD');
    watcher.changeCallback();
    watcher.changeCallback();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(lastUpdate()).toBeDefined();
    expect(lastUpdate()!.appended).toBe(false);

    mocks.configValues.autoFetchIntervalSeconds = 60;
    mocks.configCallbacks.forEach((callback) => callback({ affectsConfiguration: () => true }));
    await waitForPosted((message) => message.type === 'update' && message.config.autoFetchIntervalSeconds === 60);
    mocks.configValues.autoFetchIntervalSeconds = 0;
    mocks.configCallbacks.forEach((callback) => callback({ affectsConfiguration: () => true }));
    await waitForPosted((message) => message.type === 'update' && message.config.autoFetchIntervalSeconds === 0);

    mocks.showWarningMessage.mockResolvedValue('Run');
    await handler({ type: 'fetch' });
    await vi.waitFor(
      () => expect(mocks.setStatusBarMessage).toHaveBeenCalledWith(expect.stringContaining('fetched and pruned'), 3000),
      { timeout: 10_000 },
    );

    mocks.activeColorTheme.kind = 1;
    mocks.themeCallbacks.forEach((callback) => callback());
    const themeUpdate = await waitForPosted(
      (message) =>
        message.type === 'update' &&
        !message.appended &&
        message.config.theme === 'auto' &&
        message.config.hostThemeKind === 'light',
    );
    expect(themeUpdate.config.theme).toBe('auto');
    expect(themeUpdate.config.hostThemeKind).toBe('light');

    mocks.configValues.theme = 'github-light';
    mocks.configValues.authorColors = { 'test@example.com': '#123456' };
    mocks.configValues.authorAliases = { 'test user': 'Test User Canonical' };
    mocks.configCallbacks.forEach((callback) => callback({ affectsConfiguration: () => false }));
    mocks.configCallbacks.forEach((callback) => callback({ affectsConfiguration: () => true }));
    const configUpdate = await waitForPosted(
      (message) =>
        message.type === 'update' &&
        !message.appended &&
        message.config.theme === 'github-light' &&
        Object.keys(message.config.authorColors ?? {}).length > 0,
    );
    expect(configUpdate.config.authorColors).toEqual({ 'test@example.com': '#123456' });
    expect(configUpdate.config.authorAliases).toEqual({ 'test user': 'Test User Canonical' });

    mocks.panels[0].dispose();
    mocks.disposeHandlers.forEach((callback) => callback());
    mocks.themeCallbacks.forEach((callback) => callback());
    deactivate();
    await handler({ type: 'ready' });
    expect(mocks.panels[0].dispose).toHaveBeenCalledTimes(1);
    expect(mocks.watchers.every((watcher) => watcher.dispose.mock.calls.length > 0)).toBe(true);
    expect(mocks.statusBar.dispose).toHaveBeenCalledTimes(1);
    expect(mocks.output.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not write when the confirmation is cancelled and reports fetch failures as toasts', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await mocks.commands.get('gitNetworkLive.open')!();
    await waitForPosted((message) => message.type === 'init');

    let handler = mocks.messageHandlers[0];
    const baseSha = git(repo, 'rev-parse', 'HEAD').trim();
    await handler({ type: 'loadCommitFiles', sha: baseSha });
    const firstFiles = await waitForPosted((message) => message.type === 'commitFiles' && message.sha === baseSha);
    await handler({ type: 'loadCompareFiles', a: baseSha, b: baseSha });
    const firstCompare = await waitForPosted(
      (message) => message.type === 'compareFiles' && message.a === baseSha && message.b === baseSha,
    );
    await handler({ type: 'loadCommitFiles', sha: baseSha });
    const beforeFiles = mocks.posted.length;
    await handler({ type: 'loadCommitFiles', sha: baseSha });
    await vi.waitFor(() =>
      expect(
        mocks.posted.slice(beforeFiles).some((message) => message.type === 'commitFiles' && message.sha === baseSha),
      ).toBe(true),
    );
    const cachedFiles = [...mocks.posted]
      .slice(beforeFiles)
      .find((message) => message.type === 'commitFiles' && message.sha === baseSha) as typeof firstFiles & {
      files: unknown;
    };
    expect(cachedFiles.files).toBe(firstFiles.files);

    await handler({ type: 'loadCompareFiles', a: baseSha, b: baseSha });
    const beforeCompare = mocks.posted.length;
    await handler({ type: 'loadCompareFiles', a: baseSha, b: baseSha });
    await vi.waitFor(() =>
      expect(
        mocks.posted
          .slice(beforeCompare)
          .some((message) => message.type === 'compareFiles' && message.a === baseSha && message.b === baseSha),
      ).toBe(true),
    );
    const cachedCompare = [...mocks.posted]
      .slice(beforeCompare)
      .find(
        (message) => message.type === 'compareFiles' && message.a === baseSha && message.b === baseSha,
      ) as typeof firstCompare & { files: unknown };
    expect(cachedCompare.files).toBe(firstCompare.files);

    mocks.showWarningMessage.mockResolvedValue(undefined);
    const updatesBefore = mocks.posted.filter((message) => message.type === 'update').length;
    await handler({ type: 'checkout', ref: 'main' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.posted.filter((message) => message.type === 'update').length).toBe(updatesBefore);
    expect(mocks.showWarningMessage).toHaveBeenCalledWith('Checkout main?', expect.anything(), 'Run');

    git(repo, 'remote', 'add', 'origin', '/definitely/not/a/repo');
    mocks.showWarningMessage.mockReset();
    await handler({ type: 'fetch' });
    await waitForPosted((message) => message.type === 'toast' && String(message.message).startsWith('Fetch failed:'));
    expect(mocks.showErrorMessage).toHaveBeenCalled();

    mocks.folderOverride = [];
    mocks.showErrorMessage.mockClear();
    await mocks.commands.get('gitNetworkLive.open')!();
    await vi.waitFor(() =>
      expect(mocks.showErrorMessage).toHaveBeenCalledWith('Git Network Live: open a folder in a workspace first.'),
    );

    const nonRepo = mkdtempSync(join(tmpdir(), 'gnl-nonrepo-'));
    repos.push(nonRepo);
    writeFileSync(join(nonRepo, 'x.txt'), 'x\n');
    mocks.folderOverride = [{ uri: { fsPath: nonRepo, scheme: 'file' }, name: 'nonrepo' }];
    mocks.showErrorMessage.mockClear();
    await mocks.commands.get('gitNetworkLive.open')!();
    await vi.waitFor(() =>
      expect(mocks.showErrorMessage).toHaveBeenCalledWith(
        'Git Network Live: the active folder is not a Git repository.',
      ),
    );

    const empty = mkdtempSync(join(tmpdir(), 'gnl-empty-'));
    repos.push(empty);
    git(empty, 'init', '-q', '-b', 'main');
    mocks.folderOverride = [{ uri: { fsPath: empty, scheme: 'file' }, name: 'empty' }];
    mocks.posted.length = 0;
    mocks.showErrorMessage.mockClear();
    await mocks.commands.get('gitNetworkLive.open')!();
    const emptyInit = await waitForPosted((message) => message.type === 'init');
    expect(emptyInit.data.totalCommits).toBe(0);
    expect(emptyInit.data.commits).toEqual([]);
    expect(emptyInit.data.hasMore).toBe(false);
    expect(mocks.setStatusBarMessage).toHaveBeenCalledWith('Git Network Live: repository has no commits yet.', 4000);

    mocks.posted.length = 0;
    await mocks.commands.get('gitNetworkLive.open')!();
    const emptyUpdate = await waitForPosted(
      (message) => message.type === 'update' && !message.appended && message.data.totalCommits === 0,
    );
    expect(emptyUpdate.data.commits).toEqual([]);
    expect(mocks.panels).toHaveLength(2);

    mocks.disposeHandlers[0]();
    handler = mocks.messageHandlers[mocks.messageHandlers.length - 1];
    mocks.posted.length = 0;
    await handler({ type: 'loadCommitFiles', sha: 'not-a-sha' });
    const invalidFiles = await waitForPosted((message) => message.type === 'error');
    expect(invalidFiles.message).toContain('Invalid commit identifier');

    mocks.posted.length = 0;
    await handler({ type: 'loadCompareFiles', a: 'not-a-sha', b: 'also-not-a-sha' });
    const invalidCompare = await waitForPosted((message) => message.type === 'error');
    expect(invalidCompare.message).toContain('Invalid commit identifier');

    mocks.posted.length = 0;
    mocks.showErrorMessage.mockClear();
    mocks.executeCommand.mockRejectedValue(new Error('diff failed'));
    await handler({ type: 'openDiff', a: '', b: '', path: 'x.txt', title: 'x' });
    await vi.waitFor(() => expect(mocks.showErrorMessage).toHaveBeenCalledWith('Git Network Live: diff failed'));

    mocks.posted.length = 0;
    mocks.showErrorMessage.mockClear();
    mocks.showWarningMessage.mockResolvedValue('Run');
    await handler({ type: 'merge', branch: 'does-not-exist' });
    await waitForPosted((message) => message.type === 'toast' && String(message.message).length > 0);
    expect(mocks.showErrorMessage).toHaveBeenCalled();

    rmSync(join(empty, '.git', 'HEAD'), { force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(join(empty, '.git', 'objects'), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    mocks.posted.length = 0;
    await handler({ type: 'loadMore' });
    const loadError = await waitForPosted((message) => message.type === 'error');
    expect(loadError.message.length).toBeGreaterThan(0);

    mocks.showErrorMessage.mockClear();
    await handler({ type: 'refresh' });
    await vi.waitFor(() => expect(mocks.showErrorMessage).toHaveBeenCalled());

    deactivate();
  });

  it('honours github-dark and treats null author maps as empty', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    mocks.configValues.theme = 'github-dark';
    mocks.configValues.authorColors = null;
    mocks.configValues.authorAliases = null;
    mocks.activeColorTheme.kind = 1;
    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await mocks.commands.get('gitNetworkLive.open')!();
    const init = await waitForPosted((message) => message.type === 'init');
    expect(init.config.theme).toBe('github-dark');
    expect(init.config.authorColors).toEqual({});
    expect(init.config.authorAliases).toEqual({});
    deactivate();
  });

  it('saves exports through the host save dialog', async () => {
    const repo = initRepo();
    mocks.repoRoot = repo;
    write(repo, 'a.txt', 'one\n');
    commit(repo, 'base');

    mocks.showSaveDialog.mockResolvedValue({
      fsPath: '/tmp/git-network-export.svg',
      toString: () => 'file:///tmp/git-network-export.svg',
    });
    const { activate, deactivate } = await import('../src/extension');
    await activate({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as never);
    await mocks.commands.get('gitNetworkLive.open')!();
    await vi.waitFor(() => expect(mocks.panels).toHaveLength(1), { timeout: 10_000 });

    const handler = mocks.messageHandlers[0];
    mocks.posted.length = 0;
    const validSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64');
    await handler({ type: 'exportSvg', filename: 'git-network.svg', svg: validSvg });
    await vi.waitFor(() => expect(mocks.posted.some((message) => message.type === 'exportSaved')).toBe(true), {
      timeout: 10_000,
    });
    expect(mocks.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ fsPath: '/tmp/git-network-export.svg' }),
      expect.any(Uint8Array),
    );
    expect(mocks.posted.find((message) => message.type === 'exportSaved')?.message).toContain(
      '/tmp/git-network-export.svg',
    );
    deactivate();
  });
});

afterAll(() => {
  while (repos.length > 0) {
    try {
      rmSync(repos.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Windows may briefly hold a handle on temp git directories.
    }
  }
});
