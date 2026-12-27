// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../webview/App';
import type { HostToWebview, WebviewToHost } from '../../src/types';
import { config, filesForSha, initialData, makeAppendedWithDuplicate, makeCompareFiles } from '../helpers/fixture';

let posted: WebviewToHost[] = [];

const send = (message: HostToWebview) => {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
};

const open = async (data = initialData, themeConfig = config) => {
  send({
    type: 'init',
    data,
    config: themeConfig,
    viewState: { scrollTop: 0, scrollLeft: 0, zoom: 1, selectedSha: null, compareA: null, compareB: null },
  });
  await waitFor(() => expect(document.querySelectorAll('g[data-node]').length).toBeGreaterThan(0));
};

const nodes = () => Array.from(document.querySelectorAll<SVGElement>('g[data-node]'));
const findLastMessage = <T extends WebviewToHost['type']>(type: T): Extract<WebviewToHost, { type: T }> | undefined => {
  for (let i = posted.length - 1; i >= 0; i -= 1) {
    const item = posted[i];
    if (item.type === type) return item as Extract<WebviewToHost, { type: T }>;
  }
  return undefined;
};
const ownerCounts = () =>
  Array.from(document.querySelectorAll('.owner-count')).map((element) => Number(element.textContent));

describe('App integration', () => {
  beforeEach(() => {
    posted = [];
    (globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: WebviewToHost) => posted.push(message),
      getState: () => ({}),
      setState: () => {},
    });
    document.body.innerHTML = '';
  });

  it('renders the graph, owners and load-more state from init', async () => {
    render(<App />);
    await open();

    expect(nodes().length).toBe(initialData.commits.length);
    expect(document.querySelectorAll('.owner-item')).toHaveLength(4);
    expect(document.querySelector('.canvas-footer')?.textContent).toContain('Load more (+20)');
    expect(document.querySelector('.live-dot.on')).not.toBeNull();
    expect(posted[0]).toEqual({ type: 'ready' });
  });

  it('shows a compact date axis for the loaded commits', async () => {
    render(<App />);
    await open();

    const axis = document.querySelector('.date-axis');
    expect(axis).not.toBeNull();
    expect(axis?.textContent?.trim().length).toBeGreaterThan(0);
  });

  it('appends a load-more page and de-duplicates overlapping commits', async () => {
    render(<App />);
    await open();

    fireEvent.click(document.querySelector('.canvas-footer button')!);
    expect(posted.at(-1)).toEqual({ type: 'loadMore' });

    send({
      type: 'update',
      data: makeAppendedWithDuplicate(),
      config,
      appended: true,
    });

    await waitFor(() => expect(document.querySelector('.minimap-meta')?.textContent).toContain('40/40'));
    expect(ownerCounts().reduce((sum, count) => sum + count, 0)).toBe(40);
    expect(new Set(nodes().map((node) => node.getAttribute('data-node'))).size).toBe(nodes().length);
  });

  it('filters by search, author and branch, and resets', async () => {
    render(<App />);
    await open();

    const input = document.querySelector('.search-input') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'unique-alpha' } });
    await waitFor(() => expect(nodes().length).toBe(1));
    expect(document.querySelector('.canvas-footer')?.textContent).toContain('Load more');

    fireEvent.input(input, { target: { value: '' } });
    await waitFor(() => expect(nodes().length).toBe(initialData.commits.length));

    fireEvent.click(document.querySelector('.owner-item')!);
    await waitFor(() => expect(document.querySelectorAll('.owner-item.active')).toHaveLength(1));
    const activeName = document.querySelector('.owner-item.active .owner-name')?.textContent?.trim();
    expect(activeName).toBeTruthy();
    const expected = initialData.commits.filter((commit) => commit.authorName === activeName).length;
    expect(nodes().length).toBe(expected);

    fireEvent.click(document.querySelector('button[aria-label="Filters"]')!);
    fireEvent.click(document.querySelector('.filter-panel .btn.tiny')!);
    await waitFor(() => expect(nodes().length).toBe(initialData.commits.length));
    expect(document.querySelectorAll('.owner-item.active')).toHaveLength(0);
  });

  it('opens a commit drawer, loads files and opens the correct parent-to-commit diff', async () => {
    render(<App />);
    await open();

    const commit = initialData.commits[0];
    fireEvent.click(nodes()[0]);
    await waitFor(() => expect(document.querySelector('.drawer')).not.toBeNull());
    expect(posted.at(-1)).toEqual({ type: 'loadCommitFiles', sha: commit.sha });

    send({ type: 'commitFiles', sha: commit.sha, files: filesForSha(commit.sha) });
    await waitFor(() => expect(document.querySelectorAll('.file-row').length).toBeGreaterThan(0));

    fireEvent.click(document.querySelector('.file-row')!);
    const last = posted.at(-1) as { type: 'openDiff'; a: string; b: string; path: string };
    expect(last.type).toBe('openDiff');
    expect(last.a).toBe(commit.parents[0]);
    expect(last.b).toBe(commit.sha);
    expect(last.path).toBe(filesForSha(commit.sha)[0].path);
  });

  it('compares two commits with Ctrl+Click and renders compare files', async () => {
    render(<App />);
    await open();

    const first = initialData.commits[0];
    const second = initialData.commits[1];
    fireEvent.click(nodes()[0], { metaKey: true });
    fireEvent.click(nodes()[1], { metaKey: true });

    await waitFor(() => expect(posted.some((message) => message.type === 'loadCompareFiles')).toBe(true));
    const request = findLastMessage('loadCompareFiles')!;
    expect(new Set([request.a, request.b])).toEqual(new Set([first.sha, second.sha]));

    send({ type: 'compareFiles', a: request.a, b: request.b, files: makeCompareFiles() });
    await waitFor(() => expect(document.querySelectorAll('.file-row').length).toBe(3));
    expect(document.querySelector('.drawer-title')?.textContent).toContain('→');
    expect(document.querySelector('.sha-row')?.textContent).toContain(request.a.slice(0, 8));
  });

  it('opens the context menu, compares with HEAD and triggers checkout', async () => {
    render(<App />);
    await open();

    const commit =
      initialData.commits.find((item) => item.refs.length > 0 && item.sha !== initialData.headSha) ??
      initialData.commits[0];
    const node = nodes().find((element) => element.getAttribute('data-node') === commit.sha)!;
    fireEvent.contextMenu(node, { clientX: 300, clientY: 200 });

    await waitFor(() => expect(document.querySelector('.context-menu')).not.toBeNull());
    fireEvent.click(
      Array.from(document.querySelectorAll('.context-menu button')).find((button) =>
        /Compare with HEAD/.test(button.textContent ?? ''),
      )!,
    );
    await waitFor(() => expect(posted.some((message) => message.type === 'loadCompareFiles')).toBe(true));
    const request = findLastMessage('loadCompareFiles')!;
    expect(request.b).toBe(initialData.headSha);
    send({ type: 'compareFiles', a: request.a, b: request.b, files: makeCompareFiles() });
    await waitFor(() => expect(document.querySelectorAll('.file-row').length).toBe(3));

    fireEvent.click(document.querySelector('.drawer .icon-button')!);
    fireEvent.contextMenu(node, { clientX: 320, clientY: 220 });
    await waitFor(() => expect(document.querySelector('.context-menu')).not.toBeNull());
    fireEvent.click(
      Array.from(document.querySelectorAll('.context-menu button')).find((button) =>
        /Checkout /.test(button.textContent ?? ''),
      )!,
    );
    expect(posted.at(-1)).toEqual({ type: 'checkout', ref: commit.refs[0] ?? commit.sha });
  });

  it('loads files for a parent selected from the drawer', async () => {
    render(<App />);
    await open();

    const commit = initialData.commits[1];
    fireEvent.click(nodes()[1]);
    await waitFor(() => expect(document.querySelector('.drawer')).not.toBeNull());
    const parentChip = document.querySelector('.parent-chip');
    expect(parentChip).not.toBeNull();
    fireEvent.click(parentChip!);
    expect(posted.at(-1)).toEqual({ type: 'loadCommitFiles', sha: commit.parents[0] });
  });

  it('filters by date, fetches, focuses latest and exports PNG with an error toast', async () => {
    render(<App />);
    await open();

    fireEvent.click(document.querySelector('button[aria-label="Filters"]')!);
    const dates = document.querySelectorAll<HTMLInputElement>('.date-row input');
    const middle = initialData.commits[9];
    const newest = initialData.commits[0];
    fireEvent.input(dates[0], { target: { value: new Date(middle.date).toLocaleDateString('en-CA') } });
    fireEvent.change(dates[0], { target: { value: new Date(middle.date).toLocaleDateString('en-CA') } });
    fireEvent.input(dates[1], { target: { value: new Date(newest.date).toLocaleDateString('en-CA') } });
    fireEvent.change(dates[1], { target: { value: new Date(newest.date).toLocaleDateString('en-CA') } });
    await waitFor(() => expect(nodes().length).toBeGreaterThan(0));
    expect(nodes().length).toBeLessThan(initialData.commits.length);

    fireEvent.click(document.querySelector('.filter-panel .btn.tiny')!);
    await waitFor(() => expect(nodes().length).toBe(initialData.commits.length));

    const toolbarButton = (label: string) =>
      Array.from(document.querySelectorAll('.toolbar .btn')).find((button) => button.textContent?.includes(label))!;

    fireEvent.click(toolbarButton('Fetch'));
    expect(posted.at(-1)).toEqual({ type: 'fetch' });

    fireEvent.click(toolbarButton('Latest'));

    class FakeImage {
      width = 100;
      height = 50;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    fireEvent.click(document.querySelector('button[aria-label="More actions"]')!);
    fireEvent.click(
      Array.from(document.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('Export PNG'))!,
    );
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('PNG export failed'));
    expect(getContext).toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('runs copy, create-branch, merge and cherry-pick context actions', async () => {
    render(<App />);
    await open();

    const commit =
      initialData.commits.find((item) => item.refs.includes('origin/develop')) ??
      initialData.commits.find((item) => item.refs.some((ref) => ref !== 'develop'))!;
    const targetRef = commit.refs.find((ref) => commit.refKinds?.[ref] === 'local') ?? commit.refs[0] ?? commit.sha;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('feature/x');

    const openMenu = () => {
      fireEvent.contextMenu(
        nodes().find((node) => node.dataset.node === commit.sha)!,
        {
          clientX: 12,
          clientY: 34,
        },
      );
    };
    const clickMenu = (pattern: RegExp) =>
      fireEvent.click(
        Array.from(document.querySelectorAll('.context-menu button')).find((button) =>
          pattern.test(button.textContent ?? ''),
        )!,
      );

    openMenu();
    clickMenu(/Copy SHA/);
    expect(writeText).toHaveBeenCalledWith(commit.sha);
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('SHA copied'));

    openMenu();
    clickMenu(/Copy message/);
    expect(writeText).toHaveBeenLastCalledWith(commit.message);

    openMenu();
    clickMenu(/Create branch here/);
    expect(prompt).not.toHaveBeenCalled();
    expect(posted.at(-1)).toEqual({ type: 'createBranch', startSha: commit.sha });

    openMenu();
    clickMenu(/Merge into current/);
    expect(posted.at(-1)).toEqual({ type: 'merge', branch: targetRef });

    openMenu();
    clickMenu(/Cherry-pick/);
    expect(posted.at(-1)).toEqual({ type: 'cherryPick', sha: commit.sha });

    prompt.mockRestore();
  });

  it('replaces commits on non-appended updates and clears a stale selection', async () => {
    render(<App />);
    await open();

    const target = initialData.commits[5];
    fireEvent.click(
      nodes().find((node) => node.dataset.node === target.sha)!,
      { ctrlKey: true },
    );
    fireEvent.click(
      nodes().find((node) => node.dataset.node === target.sha)!,
      { ctrlKey: true },
    );
    fireEvent.click(nodes().find((node) => node.dataset.node === target.sha)!);
    await waitFor(() => expect(document.querySelector('.drawer')).not.toBeNull());

    send({
      type: 'update',
      data: {
        ...initialData,
        commits: initialData.commits.filter((commit) => commit.sha !== target.sha),
        loadedCommits: initialData.commits.length - 1,
      },
      config,
      appended: false,
    });

    await waitFor(() => expect(document.querySelector('.drawer')).toBeNull());
    expect(nodes().some((node) => node.dataset.node === target.sha)).toBe(false);
  });

  it('resolves theme preferences and ignores malformed messages', async () => {
    render(<App />);
    window.dispatchEvent(new MessageEvent('message', { data: null }));

    await open(initialData, { ...config, theme: 'github-light' });
    expect(document.body.dataset.theme).toBe('github-light');
    expect(document.body.classList.contains('theme-light')).toBe(true);
    await open(initialData, { ...config, theme: 'github-dark' });
    expect(document.body.dataset.theme).toBe('github-dark');
    expect(document.body.classList.contains('theme-light')).toBe(false);
    await open(initialData, { ...config, theme: 'tokyo-night' });
    expect(document.body.dataset.theme).toBe('tokyo-night');
    await open(initialData, { ...config, theme: 'dark' });
    expect(document.body.dataset.theme).toBe('github-dark');
    await open(initialData, { ...config, theme: 'light' });
    expect(document.body.dataset.theme).toBe('github-light');

    document.body.classList.add('vscode-light');
    await open(initialData, { ...config, theme: 'auto', hostThemeKind: 'light' });
    expect(document.body.dataset.theme).toBe('auto');
    expect(document.body.classList.contains('theme-light')).toBe(true);
  });

  it('toggles both compare slots and clears them', async () => {
    render(<App />);
    await open();

    const clickCompare = (sha: string) =>
      fireEvent.click(
        nodes().find((node) => node.dataset.node === sha)!,
        { ctrlKey: true },
      );
    clickCompare(initialData.commits[0].sha);
    clickCompare(initialData.commits[1].sha);
    clickCompare(initialData.commits[0].sha);
    clickCompare(initialData.commits[2].sha);
    clickCompare(initialData.commits[1].sha);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(posted.filter((message) => message.type === 'loadCompareFiles')).toHaveLength(2);
  });

  it('filters branches by remote tracking prefix', async () => {
    render(<App />);
    await open();
    fireEvent.click(document.querySelector('button[aria-label="Filters"]')!);

    const branchInput = () =>
      Array.from(document.querySelectorAll('.filter-row'))
        .find((row) => row.querySelector('.filter-name')?.textContent?.trim() === 'develop')
        ?.querySelector('input') as HTMLInputElement;

    fireEvent.click(branchInput());
    // Reachable branch filter shows the branch tip AND its ancestor history (B7).
    await waitFor(() => expect(nodes().length).toBeGreaterThanOrEqual(2));

    fireEvent.click(branchInput());
    await waitFor(() => expect(nodes().length).toBe(initialData.commits.length));
  });

  it('does not compare with head when the host has no head sha', async () => {
    render(<App />);
    await open({ ...initialData, headSha: null });

    const commit = initialData.commits.find((item) => item.parents.length > 0 && item.refs.length > 0)!;
    fireEvent.contextMenu(
      nodes().find((node) => node.dataset.node === commit.sha)!,
      {
        clientX: 300,
        clientY: 200,
      },
    );
    fireEvent.click(
      Array.from(document.querySelectorAll('.context-menu button')).find((button) =>
        /Compare with HEAD/.test(button.textContent ?? ''),
      )!,
    );

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(posted.filter((message) => message.type === 'loadCompareFiles')).toHaveLength(0);
  });

  it('shows errors as a toast and handles an empty repository', async () => {
    render(<App />);
    await open();

    send({ type: 'error', message: 'boom' });
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toBe('boom'));

    const first = render(<App />);
    first.unmount();
    document.body.innerHTML = '';
    render(<App />);
    send({
      type: 'init',
      data: { ...initialData, commits: [], totalCommits: 0, loadedCommits: 0, hasMore: false },
      config,
      viewState: { scrollTop: 0, scrollLeft: 0, zoom: 1, selectedSha: null, compareA: null, compareB: null },
    });
    await waitFor(() => expect(document.querySelector('.canvas-empty')).not.toBeNull());
    expect(document.querySelector('.minimap-meta')?.textContent).toContain('0/0');
  });

  it('supports global keyboard shortcuts for search, layout, minimap, latest and escape', async () => {
    render(<App />);
    await open();

    const search = document.querySelector('.search-input') as HTMLInputElement;
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(search);
    search.blur();

    expect(document.querySelector('.minimap')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'm' });
    await waitFor(() => expect(document.querySelector('.minimap')).toBeNull());
    fireEvent.keyDown(window, { key: 'M' });
    await waitFor(() => expect(document.querySelector('.minimap')).not.toBeNull());

    fireEvent.keyDown(window, { key: 'l' });
    await waitFor(() =>
      expect(
        Array.from(document.querySelectorAll('.mode-toggle button'))
          .find((b) => b.textContent === 'Author')
          ?.classList.contains('active'),
      ).toBe(true),
    );

    fireEvent.keyDown(window, { key: '0' });

    fireEvent.click(nodes()[0]);
    await waitFor(() => expect(document.querySelector('.drawer')).not.toBeNull());
    send({ type: 'error', message: 'Diff failed' });
    await waitFor(() => expect(document.querySelector('.drawer-error')?.textContent).toBe('Diff failed'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('.drawer')).toBeNull());
  });
});
