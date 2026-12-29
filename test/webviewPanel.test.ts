import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const panel = {
    webview: {
      postMessage: vi.fn(),
      onDidReceiveMessage: vi.fn(),
      asWebviewUri: (uri: unknown) => uri,
      html: '',
    },
    reveal: vi.fn(),
    dispose: vi.fn(),
    onDidDispose: vi.fn(),
  };
  return { panel };
});

vi.mock('vscode', () => ({
  Uri: {
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
      fsPath: [base.fsPath, ...parts].join('/'),
      toString: () => [base.fsPath, ...parts].join('/'),
    }),
  },
  ViewColumn: { Active: 1 },
  window: { createWebviewPanel: vi.fn(() => mocks.panel) },
}));

import { DiffContentProvider } from '../src/diffContentProvider';
import { createGraphPanel, createNonce, getWebviewHtml } from '../src/webviewPanel';

const repos: string[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

const initRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-diff-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
};

afterEach(() => {
  while (repos.length > 0) rmSync(repos.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('createNonce / getWebviewHtml / createGraphPanel', () => {
  it('creates unique URL-safe nonce strings', () => {
    const first = createNonce();
    const second = createNonce();

    expect(first.length).toBeGreaterThanOrEqual(24);
    expect(second.length).toBeGreaterThanOrEqual(24);
    expect(first).toMatch(/^[A-Za-z0-9_-]{24,}$/);
    expect(first).not.toBe(second);
  });

  it('embeds the nonce in the CSP and script tag with only local resources', () => {
    const nonce = 'nonce-abc123';
    const styleUri = { toString: () => 'file:///ext/webview/dist/webview.css' } as never;
    const jsUri = { toString: () => 'file:///ext/webview/dist/webview.js' } as never;
    const html = getWebviewHtml(styleUri, jsUri, nonce);

    expect(html).toContain(`script-src 'nonce-${nonce}';`);
    expect(html).toContain(`nonce="${nonce}"`);
    expect(html).toContain('src="file:///ext/webview/dist/webview.js"');
    expect(html).toContain('href="file:///ext/webview/dist/webview.css"');
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("img-src 'self' data: blob:");
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
  });

  it('can version the webview assets to bypass stale CSS and JS caches', () => {
    const nonce = 'nonce-abc123';
    const styleUri = { toString: () => 'file:///ext/webview/dist/webview.css' } as never;
    const jsUri = { toString: () => 'file:///ext/webview/dist/webview.js' } as never;
    const html = getWebviewHtml(styleUri, jsUri, nonce, '1.0.21');

    expect(html).toContain('webview.css?v=1.0.21');
    expect(html).toContain('webview.js?v=1.0.21');
    expect(html).toContain('.canvas-viewport { position: absolute !important;');
    expect(html).toContain('.app { height: 100% !important; display: flex !important;');
  });

  it('creates a webview panel with the expected options and wires messages', () => {
    const onMessage = vi.fn();
    const extensionUri = { fsPath: '/ext', toString: () => 'file:///ext' };

    const panel = createGraphPanel(extensionUri as never, 'Git Network', onMessage);

    expect(panel).toBe(mocks.panel);
    expect(mocks.panel.webview.html).toContain('Git Network');
    expect(mocks.panel.webview.html).toContain('webview.js');
    expect(mocks.panel.webview.onDidReceiveMessage).toHaveBeenCalledTimes(1);

    const handler = mocks.panel.webview.onDidReceiveMessage.mock.calls[0][0] as (message: unknown) => void;
    handler({ type: 'ready' });
    expect(onMessage).toHaveBeenCalledWith({ type: 'ready' });
    handler({ type: 'invalid-unknown' });
    expect(onMessage).toHaveBeenCalledTimes(1);
  });
});

describe('DiffContentProvider', () => {
  it('serves left/right revisions and missing paths from Git objects', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    mkdirSync(join(repo, 'sub'), { recursive: true });
    writeFileSync(join(repo, 'sub/b.txt'), 'two\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD').trim();

    writeFileSync(join(repo, 'a.txt'), 'two\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', 'change');
    const head = git(repo, 'rev-parse', 'HEAD').trim();

    const provider = new DiffContentProvider();
    provider.setRepoRoot(repo);

    const uri = (query: string, authority = '') => ({ query, authority }) as never;
    await expect(provider.provideTextDocumentContent(uri(`a=${base}&path=a.txt`), {} as never)).resolves.toBe('one\n');
    await expect(
      provider.provideTextDocumentContent(uri(`side=right&b=${head}&path=a.txt`), {} as never),
    ).resolves.toBe('two\n');
    await expect(
      provider.provideTextDocumentContent(uri(`a=${base}&b=${head}&path=a.txt`, 'right'), {} as never),
    ).resolves.toBe('two\n');
    await expect(
      provider.provideTextDocumentContent(uri(`a=${base}&b=${head}&path=a.txt`, 'left'), {} as never),
    ).resolves.toBe('one\n');
    await expect(provider.provideTextDocumentContent(uri(`a=${base}&path=sub/b.txt`), {} as never)).resolves.toBe(
      'two\n',
    );
    await expect(provider.provideTextDocumentContent(uri(`a=${head}&path=missing.txt`), {} as never)).resolves.toBe('');
    await expect(provider.provideTextDocumentContent(uri(`path=a.txt`), {} as never)).resolves.toBe('');
    await expect(provider.provideTextDocumentContent(uri(`a=&path=a.txt`), {} as never)).resolves.toBe('');
    expect(base).not.toBe(head);
  });

  it('defaults missing side revisions and treats unknown sides as right', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', 'change');
    const head = git(repo, 'rev-parse', 'HEAD').trim();

    const provider = new DiffContentProvider();
    provider.setRepoRoot(repo);
    const uri = (query: string) => ({ query }) as never;

    await expect(
      provider.provideTextDocumentContent(uri(`side=right&b=${head}&path=a.txt`), {} as never),
    ).resolves.toBe('two\n');
    await expect(provider.provideTextDocumentContent(uri(`side=left&a=${base}&path=a.txt`), {} as never)).resolves.toBe(
      'one\n',
    );
    await expect(provider.provideTextDocumentContent(uri(`side=right&path=a.txt`), {} as never)).resolves.toBe('');
    await expect(provider.provideTextDocumentContent(uri(`side=left&path=a.txt`), {} as never)).resolves.toBe('');
    await expect(provider.provideTextDocumentContent(uri(`path=a.txt`), {} as never)).resolves.toBe('');
    await expect(provider.provideTextDocumentContent(uri(`side=right&b=${head}`), {} as never)).resolves.toBe('');
    await expect(
      provider.provideTextDocumentContent(uri(`side=weird&b=${head}&path=a.txt`), {} as never),
    ).resolves.toBe('two\n');
    expect(base).not.toBe(head);
  });

  it('returns empty before a repository root is set', async () => {
    const provider = new DiffContentProvider();
    provider.setRepoRoot(null);

    await expect(
      provider.provideTextDocumentContent({ query: 'a=head&path=a.txt' } as never, {} as never),
    ).resolves.toBe('');
  });

  it('serves filenames with +, &, and % cleanly via JSON query payload', async () => {
    const repo = initRepo();
    mkdirSync(join(repo, 'src', 'routes'), { recursive: true });
    writeFileSync(join(repo, 'src/routes/+page.svelte'), '<h1>hi</h1>\n');
    writeFileSync(join(repo, 'a&b%20c.txt'), 'special\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'special paths');
    const head = git(repo, 'rev-parse', 'HEAD').trim();

    const provider = new DiffContentProvider();
    provider.setRepoRoot(repo);
    const jsonUri = (path: string) =>
      ({
        authority: 'right',
        query: JSON.stringify({ repo, a: '', b: head, path }),
      }) as never;

    await expect(provider.provideTextDocumentContent(jsonUri('src/routes/+page.svelte'), {} as never)).resolves.toBe(
      '<h1>hi</h1>\n',
    );
    await expect(provider.provideTextDocumentContent(jsonUri('a&b%20c.txt'), {} as never)).resolves.toBe('special\n');
  });
});
