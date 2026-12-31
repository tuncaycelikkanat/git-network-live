// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../webview/components/ErrorBoundary';
import { Minimap } from '../../webview/components/Minimap';
import { Toolbar, type ToolbarProps } from '../../webview/components/Toolbar';
import { CommitDetails } from '../../webview/components/CommitDetails';
import { ContextMenu } from '../../webview/components/ContextMenu';
import { DetailsPanel, type DetailsPanelProps } from '../../webview/components/DetailsPanel';
import { treeRows } from '../../webview/components/FileList';
import { OperationBanner } from '../../webview/components/OperationBanner';
import { Splitter } from '../../webview/components/Splitter';
import {
  commitMenu,
  refMenu,
  stashMenu,
  workingMenu,
  type MenuContext,
  type MenuEntry,
  type MenuItem,
} from '../../webview/menus';
import { buildGraphLayout, type GraphLayout, type LayoutCommit } from '../../src/graphLayout';
import type { Commit, FileChange, RefTarget } from '../../src/types';
import { EMPTY_TREE } from '../../webview/utils';
import { makeWorking } from '../helpers/fixture';

const commit = (overrides: Partial<Commit>): Commit => ({
  sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parents: [],
  authorKey: 'author-1',
  authorName: 'Kerem Acar',
  authorEmail: 'kerem@example.com',
  authorColor: '#58a6ff',
  authorColorLight: '#0b5cad',
  date: 1_700_000_000_000,
  subject: 'commit subject',
  message: 'commit subject\n\nbody text',
  refs: [],
  refKinds: {},
  isMerge: false,
  ...overrides,
});

const file = (overrides: Partial<FileChange>): FileChange => ({
  path: 'src/a.ts',
  status: 'M',
  additions: 3,
  deletions: 1,
  binary: false,
  ...overrides,
});

const layoutCommit = (overrides: Partial<LayoutCommit>): LayoutCommit => ({
  sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parents: [],
  authorKey: 'author-1',
  authorName: 'Kerem Acar',
  authorColor: '#58a6ff',
  authorColorLight: '#0b5cad',
  date: 1_700_000_000_000,
  subject: 'commit',
  refs: [],
  ...overrides,
});

describe('Minimap', () => {
  it('maps a click to the world coordinates and keeps the zoom', () => {
    const commits = [
      layoutCommit({ sha: '1111111111111111111111111111111111111111', date: 0 }),
      layoutCommit({
        sha: '2222222222222222222222222222222222222222',
        parents: ['1111111111111111111111111111111111111111'],
        date: 10_000,
        authorKey: 'author-2',
        authorName: 'Tuncay',
        authorColor: '#ff7b72',
        authorColorLight: '#b3261e',
      }),
      layoutCommit({
        sha: '3333333333333333333333333333333333333333',
        parents: ['2222222222222222222222222222222222222222'],
        date: 20_000,
        authorKey: 'author-3',
        authorName: 'Mehmet',
        authorColor: '#f778ba',
        authorColorLight: '#a13468',
      }),
    ];
    const graph = buildGraphLayout(commits);
    const onViewportChange = vi.fn();
    const { container } = render(
      <Minimap
        layout={graph}
        viewport={{ x: 0, y: 0, k: 2 }}
        viewSize={{ width: 800, height: 600 }}
        onViewportChange={onViewportChange}
      />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 100 } as DOMRect);

    fireEvent.pointerDown(svg, { clientX: 150, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 150, clientY: 50, pointerId: 1 });

    const padY = 18;
    const vbH = Math.max(graph.height, 120) + padY * 2;
    const pointY = -padY + 0.5 * vbH;
    expect(onViewportChange).toHaveBeenCalledWith({
      x: (800 - Math.max(1, graph.width) * 2) / 2,
      y: 600 / 2 - pointY * 2,
      k: 2,
    });
  });

  it('ignores clicks with a zero-sized rect and ignores moves when not dragging', () => {
    const graph = buildGraphLayout([layoutCommit({ sha: '1111111111111111111111111111111111111111' })]);
    const onViewportChange = vi.fn();
    const { container } = render(
      <Minimap
        layout={graph}
        viewport={{ x: 0, y: 0, k: 1 }}
        viewSize={{ width: 400, height: 300 }}
        onViewportChange={onViewportChange}
      />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 0, height: 0 } as DOMRect);

    fireEvent.click(svg, { clientX: 10, clientY: 10 });
    expect(onViewportChange).not.toHaveBeenCalled();

    fireEvent.pointerMove(svg, { clientX: 10, clientY: 10 });
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it('updates the viewport while dragging and stops on pointer up', () => {
    const graph = buildGraphLayout([layoutCommit({ sha: '1111111111111111111111111111111111111111' })]);
    const onViewportChange = vi.fn();
    const { container } = render(
      <Minimap
        layout={graph}
        viewport={{ x: 0, y: 0, k: 1 }}
        viewSize={{ width: 400, height: 300 }}
        onViewportChange={onViewportChange}
      />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 100 } as DOMRect);

    fireEvent.pointerDown(svg, { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 100, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 120, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientId: 1, clientX: 120, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 150, clientY: 75, pointerId: 1 });

    expect(onViewportChange).toHaveBeenCalledTimes(3);
  });

  it('handles zero-sized layout dimensions and partial zero-sized hit boxes', () => {
    const graph = buildGraphLayout([layoutCommit({ sha: '1111111111111111111111111111111111111111' })]);
    const zeroLayout = { ...graph, width: 0, height: 0 } as GraphLayout;
    const onViewportChange = vi.fn();
    const { container } = render(
      <Minimap
        layout={zeroLayout}
        viewport={{ x: 0, y: 0, k: 1 }}
        viewSize={{ width: 400, height: 300 }}
        onViewportChange={onViewportChange}
      />,
    );
    const svg = container.querySelector('svg')!;
    const rect = vi.spyOn(svg, 'getBoundingClientRect');
    rect.mockReturnValue({ left: 0, top: 0, width: 0, height: 0 } as DOMRect);

    fireEvent.click(svg, { clientX: 10, clientY: 10 });
    expect(onViewportChange).not.toHaveBeenCalled();

    rect.mockReturnValue({ left: 0, top: 0, width: 200, height: 0 } as DOMRect);
    fireEvent.click(svg, { clientX: 10, clientY: 10 });
    expect(onViewportChange).not.toHaveBeenCalled();

    rect.mockReturnValue({ left: 0, top: 0, width: 200, height: 100 } as DOMRect);
    fireEvent.pointerDown(svg, { clientX: 100, clientY: 50, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(1);
  });

  it('survives pointer capture failures and cancels a drag', () => {
    const graph = buildGraphLayout([layoutCommit({ sha: '1111111111111111111111111111111111111111' })]);
    const onViewportChange = vi.fn();
    const { container } = render(
      <Minimap
        layout={graph}
        viewport={{ x: 0, y: 0, k: 1 }}
        viewSize={{ width: 400, height: 300 }}
        onViewportChange={onViewportChange}
      />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'setPointerCapture').mockImplementation(() => {
      throw new Error('capture unavailable');
    });
    vi.spyOn(svg, 'releasePointerCapture').mockImplementation(() => {
      throw new Error('release unavailable');
    });
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 100 } as DOMRect);

    fireEvent.pointerDown(svg, { clientX: 50, clientY: 50, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(svg, { clientX: 100, clientY: 75, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(2);

    fireEvent.pointerCancel(svg, { pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 150, clientY: 90, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(2);

    fireEvent.pointerUp(svg, { clientX: 150, clientY: 90, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 180, clientY: 95, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(2);
  });
});

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);
const SHA_3 = '3'.repeat(40);

describe('Toolbar', () => {
  const makeProps = (overrides: Partial<ToolbarProps> = {}): ToolbarProps => ({
    repos: [{ root: '/r/app', name: 'app' }],
    currentRepo: '/r/app',
    onSelectRepo: vi.fn(),
    branch: 'main',
    headSha: SHA_1,
    working: makeWorking({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 }),
    onShowHead: vi.fn(),
    onAction: vi.fn(),
    onFetch: vi.fn(),
    refs: [
      { name: 'main', kind: 'local' },
      { name: 'feature/x', kind: 'local' },
      { name: 'origin/main', kind: 'remote' },
    ],
    branchFilter: [],
    onBranchFilter: vi.fn(),
    authors: [
      { key: 'a', name: 'Kerem Acar', color: '#58a6ff', count: 12 },
      { key: 'b', name: 'Tuncay Çelikkanat', color: '#ff7b72', count: 7 },
    ],
    authorFilter: [],
    onAuthorFilter: vi.fn(),
    onHighlightAuthor: vi.fn(),
    dateFrom: '',
    dateTo: '',
    onDates: vi.fn(),
    search: {
      inputRef: { current: null },
      value: '',
      onChange: vi.fn(),
      matchCount: 0,
      activeIndex: -1,
      pending: false,
      onStep: vi.fn(),
      onlyMatches: false,
      onOnlyMatchesChange: vi.fn(),
    },
    view: 'split',
    onViewChange: vi.fn(),
    problemCount: 0,
    healthOpen: false,
    onToggleHealth: vi.fn(),
    settingsOpen: false,
    onToggleSettings: vi.fn(),
    onShowWorking: vi.fn(),
    onExportSvg: vi.fn(),
    onExportPng: vi.fn(),
    fullscreen: false,
    onToggleFullscreen: vi.fn(),
    onShowShortcuts: vi.fn(),
    ...overrides,
  });
  const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

  it('hides the repository picker for a single repository and switches between several', () => {
    const props = makeProps();
    const { rerender } = render(<Toolbar {...props} />);
    expect(screen.queryByRole('button', { name: /^Repository/ })).toBeNull();

    rerender(<Toolbar {...props} repos={[...props.repos, { root: '/r/api', name: 'api' }]} />);
    fireEvent.click(button(/^Repository: app/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'api' }));
    expect(props.onSelectRepo).toHaveBeenCalledWith('/r/api');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows the branch with its distance to the upstream', () => {
    render(<Toolbar {...makeProps()} />);
    expect(button('Push, 2 ahead').title).toBe('Push 2 commits of main');
    expect(button('Pull, 1 behind').title).toBe('Pull 1 commit into main');
    expect(document.querySelector('.branch-status')?.getAttribute('title')).toContain(
      '2 ahead of and 1 behind origin/main',
    );
  });

  it('disables pull and push with a reason when they cannot work', () => {
    const props = makeProps({ working: makeWorking({ remotes: [] }) });
    const { rerender } = render(<Toolbar {...props} />);
    expect(button('Push').disabled).toBe(true);
    expect(button('Push').title).toBe('This repository has no remote');

    rerender(<Toolbar {...props} branch={null} working={makeWorking()} />);
    expect(button('Pull').title).toBe('Check out a branch first');

    rerender(<Toolbar {...props} working={makeWorking({ operation: { kind: 'merge' } })} />);
    expect(button('Pull').title).toBe('Finish or abort the merge first');
    expect(button('Push').disabled).toBe(false);

    rerender(<Toolbar {...props} working={makeWorking({ upstream: null })} />);
    expect(button('Pull').disabled).toBe(true);
    expect(button('Push').title).toBe('Publish main');
  });

  it('filters by branch and author from searchable lists', () => {
    const props = makeProps({ branchFilter: ['gone/branch'] });
    render(<Toolbar {...props} />);
    fireEvent.click(button('Filter by branch'));
    const panel = screen.getByRole('dialog', { name: 'Filter by branch' });
    expect(document.activeElement).toBe(within(panel).getByRole('textbox'));
    // A saved branch that no longer exists can still be cleared.
    expect(within(panel).getByRole('checkbox', { name: 'gone/branch' })).toBeTruthy();
    fireEvent.input(within(panel).getByRole('textbox'), { target: { value: 'feat' } });
    expect(within(panel).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('checkbox'));
    expect(props.onBranchFilter).toHaveBeenCalledWith(['gone/branch', 'feature/x']);
    fireEvent.click(within(panel).getByRole('button', { name: 'Clear' }));
    expect(props.onBranchFilter).toHaveBeenLastCalledWith([]);
    fireEvent.keyDown(within(panel).getByRole('textbox'), { key: 'Escape' });
    expect(document.activeElement).toBe(button('Filter by branch'));

    fireEvent.click(button('Filter by author'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Kerem/ }));
    expect(props.onAuthorFilter).toHaveBeenCalledWith(['a']);
  });

  it('steps through matches and shows the position', () => {
    const base = makeProps();
    const search = { ...base.search, value: 'fix', matchCount: 66, activeIndex: 2 };
    const { rerender } = render(<Toolbar {...base} search={search} />);
    expect(document.querySelector('.search-count')?.textContent).toBe('3 of 66');
    const input = screen.getByRole('textbox', { name: 'Search commits' });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(vi.mocked(search.onStep).mock.calls).toEqual([[1], [-1]]);
    fireEvent.click(button('Only matches'));
    expect(search.onOnlyMatchesChange).toHaveBeenCalledWith(true);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(search.onChange).toHaveBeenCalledWith('');

    rerender(<Toolbar {...base} search={{ ...search, pending: true }} />);
    expect(document.querySelector('.search-count')?.textContent).toBe('3 of 66+');
    rerender(<Toolbar {...base} search={{ ...search, matchCount: 0, activeIndex: -1 }} />);
    expect(document.querySelector('.search-count')?.textContent).toBe('No matches');
    expect(button('Next match').disabled).toBe(true);
  });

  it('counts only problems next to Health', () => {
    const { rerender } = render(<Toolbar {...makeProps()} />);
    expect(button('Health')).toBeTruthy();
    rerender(<Toolbar {...makeProps({ problemCount: 3 })} />);
    expect(button('Health, 3 to look at')).toBeTruthy();
  });

  it('moves through the overflow menu with the keyboard and offers undo', () => {
    const props = makeProps({ working: makeWorking({ undoLabel: 'Undo merge of feature/x' }) });
    render(<Toolbar {...props} />);
    button('More').focus();
    fireEvent.keyDown(button('More'), { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'More' });
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    const focused = () => document.activeElement?.textContent;
    expect(focused()).toBe('Undo merge of feature/x');
    press('End');
    expect(focused()).toContain('Keyboard shortcuts');
    press('ArrowDown');
    expect(focused()).toBe('Undo merge of feature/x');
    press('e');
    expect(focused()).toBe('Export network as SVG');
    press('e');
    expect(focused()).toBe('Export network as PNG');
    press('Home');
    fireEvent.click(document.activeElement!);
    expect(props.onAction).toHaveBeenCalledWith({ kind: 'undo' });
    expect(menu.isConnected).toBe(false);
    expect(document.activeElement).toBe(button('More'));
  });
});

describe('DetailsPanel', () => {
  const baseCommit = commit({
    sha: SHA_1,
    parents: [SHA_2, SHA_3],
    isMerge: true,
    refs: ['develop', 'origin/develop'],
    subject: 'Fix login (#42)',
    message: 'Fix login (#42)\n\nCloses #7 and not a#8 or path/#9.',
  });
  const commitContent = {
    kind: 'commit' as const,
    commit: baseCommit,
    children: [commit({ sha: '4'.repeat(40), subject: 'child commit' })],
    subjectOf: () => undefined,
    isHead: true,
    dark: true,
    onGoTo: vi.fn(),
    onCopySha: vi.fn(),
    onOpenIssue: null,
    onOpenWeb: null,
  };
  const makeProps = (overrides: Partial<DetailsPanelProps> = {}): DetailsPanelProps => ({
    content: commitContent,
    files: [],
    filesError: null,
    fileTree: false,
    onFileTreeChange: vi.fn(),
    focusToken: 0,
    onClose: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenFile: vi.fn(),
    onCopyPath: vi.fn(),
    onFileMenu: vi.fn(),
    ...overrides,
  });

  it('shows relatives and files, and opens the diff against the first parent', () => {
    const files = [
      file({ path: 'src/a.ts', additions: 4, deletions: 2 }),
      file({ path: 'src/new.ts', oldPath: 'src/old.ts', status: 'R', additions: 0, deletions: 0 }),
      file({ path: 'bin/blob.bin', status: 'A', additions: 0, deletions: 0, binary: true }),
      file({ path: 'src/gone.ts', status: 'D', additions: 0, deletions: 7 }),
    ];
    const props = makeProps({ files });
    const { container } = render(<DetailsPanel {...props} />);
    expect(container.querySelector('.details-files h3')?.textContent).toBe('4 changed files');
    expect(container.textContent).toContain('was src/old.ts');
    expect(container.textContent).toContain('binary');

    const relatives = container.querySelectorAll('.relative');
    expect(relatives).toHaveLength(3);
    fireEvent.click(relatives[0]);
    fireEvent.click(relatives[2]);
    expect(commitContent.onGoTo.mock.calls).toEqual([[SHA_2], ['4'.repeat(40)]]);

    const rows = container.querySelectorAll<HTMLElement>('.file-main');
    fireEvent.click(rows[0]);
    expect(props.onOpenDiff).toHaveBeenCalledWith(SHA_2, SHA_1, files[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Open src/a.ts' }));
    expect(props.onOpenFile).toHaveBeenCalledWith('src/a.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Copy path of src/a.ts' }));
    expect(props.onCopyPath).toHaveBeenCalledWith('src/a.ts');
    expect(screen.queryByRole('button', { name: 'Open src/gone.ts' })).toBeNull();

    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1], { key: 'F10', shiftKey: true });
    expect(vi.mocked(props.onFileMenu).mock.calls[0][0]).toBe(files[1]);
  });

  it('links issue numbers only when there is a web page to open', () => {
    const onOpenIssue = vi.fn();
    const { rerender } = render(<CommitDetails {...commitContent} />);
    expect(screen.queryByRole('button', { name: '#42' })).toBeNull();
    rerender(<CommitDetails {...commitContent} onOpenIssue={onOpenIssue} />);
    fireEvent.click(screen.getByRole('button', { name: '#7' }));
    expect(onOpenIssue).toHaveBeenCalledWith('7');
    expect(screen.queryByRole('button', { name: '#8' })).toBeNull();
    expect(screen.queryByRole('button', { name: '#9' })).toBeNull();
    expect(document.querySelector('.commit-message')?.textContent).toBe('Closes #7 and not a#8 or path/#9.');
  });

  it('does not claim that nothing changed while files load', () => {
    const { container, rerender } = render(<DetailsPanel {...makeProps({ files: null })} />);
    expect(screen.getByRole('status', { name: 'Loading changed files' })).toBeTruthy();
    expect(container.textContent).not.toContain('changed file');
    rerender(<DetailsPanel {...makeProps({ files: [] })} />);
    expect(container.textContent).toContain('No file changes');
    rerender(<DetailsPanel {...makeProps({ files: null, filesError: 'Could not read diff' })} />);
    expect(screen.getByRole('alert').textContent).toBe('Could not read diff');
  });

  it('compares a root commit with the empty tree', () => {
    const props = makeProps({
      content: { ...commitContent, commit: commit({ sha: SHA_3, parents: [] }) },
      files: [file({})],
    });
    const { container } = render(<DetailsPanel {...props} />);
    fireEvent.click(container.querySelector('.file-main')!);
    expect(props.onOpenDiff).toHaveBeenCalledWith(EMPTY_TREE, SHA_3, props.files![0]);
  });

  it('swaps the two sides of a comparison', () => {
    const onSwap = vi.fn();
    const content = { kind: 'compare' as const, a: SHA_1, b: SHA_2, subjectOf: () => 'subject', onSwap };
    const props = makeProps({ content, files: [file({})] });
    const { container } = render(<DetailsPanel {...props} />);
    expect(container.querySelector('.details-meta')?.textContent).toBe('From11111111 subjectTo22222222 subject');
    fireEvent.click(container.querySelector('.file-main')!);
    expect(props.onOpenDiff).toHaveBeenCalledWith(SHA_1, SHA_2, props.files![0]);
    fireEvent.click(screen.getByRole('button', { name: 'Swap' }));
    expect(onSwap).toHaveBeenCalledTimes(1);
  });

  it('groups files into a tree and joins single folders', () => {
    const files = ['src/app/main.ts', 'src/app/deep/one.ts', 'README.md'].map((path) => file({ path }));
    const label = (row: ReturnType<typeof treeRows>[number]) =>
      'folder' in row ? `${row.folder.depth}:${row.folder.label}/` : `${row.depth}:${row.label}`;
    expect(treeRows(files, new Set()).map(label)).toEqual([
      '0:src/app/',
      '1:deep/',
      '2:one.ts',
      '1:main.ts',
      '0:README.md',
    ]);
    expect(treeRows(files, new Set(['src/app'])).map(label)).toEqual(['0:src/app/', '0:README.md']);
  });

  it('lists the working copy by state and says when the list is shortened', () => {
    const onOpenChange = vi.fn();
    const onStash = vi.fn();
    const onStashMenu = vi.fn();
    const working = makeWorking({
      counts: { staged: 1, unstaged: 40, untracked: 0, conflicted: 0 },
      files: [
        { path: 'a.ts', state: 'staged' },
        { path: 'src/b.ts', state: 'unstaged' },
      ],
      stashes: [{ sha: SHA_3, index: 0, message: 'WIP', baseSha: SHA_1, date: Date.now() }],
    });
    const content = {
      kind: 'working' as const,
      working,
      onOpenChange,
      onStash,
      onOpenScm: vi.fn(),
      onStashMenu,
      onOpenWorktree: vi.fn(),
      onRemoveWorktree: vi.fn(),
    };
    render(<DetailsPanel {...makeProps({ content })} />);
    const unstaged = screen.getByRole('region', { name: 'Not staged' });
    expect(unstaged.textContent).toContain('39 more files in Source Control');
    fireEvent.click(within(unstaged).getByRole('button'));
    expect(onOpenChange).toHaveBeenCalledWith(working.files[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Stash changes…' }));
    expect(onStash).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole('region', { name: 'Stashes' })).getByRole('button'));
    expect(onStashMenu.mock.calls[0][0]).toBe(working.stashes[0]);
  });
});

describe('menus', () => {
  const makeContext = (overrides: Partial<MenuContext> = {}): MenuContext => ({
    currentBranch: 'main',
    headSha: SHA_1,
    working: makeWorking({ webUrl: 'https://example.com/r' }),
    forecasts: {},
    markedSha: null,
    inHead: () => false,
    post: vi.fn(),
    act: vi.fn(),
    copy: vi.fn(),
    openDetails: vi.fn(),
    openWorking: vi.fn(),
    compare: vi.fn(),
    mark: vi.fn(),
    ...overrides,
  });
  const item = (entries: MenuEntry[], label: string | RegExp): MenuItem => {
    const found = entries.find(
      (entry): entry is MenuItem =>
        entry !== 'separator' && (typeof label === 'string' ? entry.label === label : label.test(entry.label)),
    );
    if (!found) throw new Error(`No menu item ${label}`);
    return found;
  };
  const target = commit({ sha: SHA_2, refs: ['feature/x'], refKinds: { 'feature/x': 'local' } });
  const ref = (kind: RefTarget['kind'], name: string, sha = SHA_2): RefTarget => ({ kind, name, sha });

  it('names the real target of every commit action', () => {
    const ctx = makeContext();
    const entries = commitMenu(target, ctx);
    const run = (label: string | RegExp) => {
      const entry = item(entries, label);
      expect(entry.disabled).toBeUndefined();
      entry.run();
      return vi.mocked(ctx.act).mock.lastCall?.[0];
    };
    expect(run('Checkout 22222222')).toEqual({ kind: 'checkoutCommit', sha: SHA_2 });
    expect(run('Create branch at 22222222…')).toEqual({ kind: 'createBranch', sha: SHA_2 });
    expect(run('Create tag at 22222222…')).toEqual({ kind: 'createTag', sha: SHA_2 });
    expect(run('Create worktree at 22222222…')).toEqual({ kind: 'addWorktree', sha: SHA_2 });
    expect(run('Cherry-pick 22222222 onto main')).toEqual({ kind: 'cherryPick', shas: [SHA_2] });
    expect(run('Revert 22222222')).toEqual({ kind: 'revert', sha: SHA_2 });
    expect(run('Reset main to 22222222…')).toEqual({ kind: 'reset', sha: SHA_2 });
    expect(run('Rebase main onto feature/x')).toEqual({ kind: 'rebaseOnto', ref: ref('local', 'feature/x') });
    item(entries, 'Compare with HEAD').run();
    expect(ctx.compare).toHaveBeenCalledWith(SHA_2, SHA_1);
    item(entries, 'Open on web').run();
    expect(ctx.post).toHaveBeenCalledWith({ type: 'openWeb', page: 'commit', value: SHA_2 });
  });

  it('explains why commit actions are not possible', () => {
    const reason = (label: string | RegExp, overrides: Partial<MenuContext>, of = target) =>
      item(commitMenu(of, makeContext(overrides)), label).disabled;
    expect(reason(/^Cherry-pick/, { inHead: () => true })).toBe('main already contains this commit');
    expect(reason(/^Revert/, { working: makeWorking({ operation: { kind: 'rebase' } }) })).toBe(
      'Finish or abort the rebase first',
    );
    expect(reason(/^Reset/, { headSha: SHA_2 })).toBe('main is already here');
    expect(reason('Compare with HEAD', { headSha: null })).toBe('There is no HEAD commit');
    expect(reason(/^Rebase/, { currentBranch: null })).toBe('Check out a branch first');
    expect(reason(/^Rebase/, {}, commit({ sha: SHA_2 }))).toBe('No other branch or tag points to this commit');
    expect(reason('Open on web', { working: makeWorking() })).toBe('No web page is known for the remote');
  });

  it('compares with the marked commit', () => {
    const ctx = makeContext({ markedSha: SHA_3 });
    item(commitMenu(target, ctx), 'Compare with 33333333').run();
    expect(ctx.compare).toHaveBeenCalledWith(SHA_3, SHA_2);
    item(commitMenu(target, makeContext({ markedSha: SHA_2 })), 'Remove compare mark');
  });

  it('shows the conflict forecast next to merge', () => {
    const forecasts = {
      'feature/x': { status: 'conflict' as const, files: ['a.ts', 'b.ts'] },
      calm: { status: 'clean' as const, files: [] },
    };
    const ctx = makeContext({ forecasts });
    const merge = item(refMenu(ref('local', 'feature/x'), ctx), 'Merge feature/x into main');
    expect(merge.note).toBe('Conflicts in 2 files');
    expect(merge.title).toContain('a.ts');
    expect(item(refMenu(ref('local', 'calm'), ctx), /^Merge/).note).toBe('No conflicts expected');
    expect(item(refMenu(ref('local', 'other'), ctx), /^Merge/).note).toBeUndefined();
  });

  it('protects the current branch and branches used by other worktrees', () => {
    const current = refMenu(ref('local', 'main', SHA_1), makeContext());
    for (const label of ['Checkout main', 'Merge main into main', 'Rebase main onto main', 'Delete main…']) {
      expect(item(current, label).disabled).toBe('This is the current branch');
    }
    const worktrees = [{ path: '/w', branch: 'feature/x', sha: SHA_2, current: false, main: false }];
    const ctx = makeContext({ working: makeWorking({ worktrees }) });
    const used = refMenu(ref('local', 'feature/x'), ctx);
    expect(item(used, 'Checkout feature/x').disabled).toBe('Checked out in /w');
    expect(item(used, 'Delete feature/x…')).toMatchObject({ danger: true, disabled: 'Checked out in /w' });
    item(used, 'Open its worktree').run();
    expect(ctx.act).toHaveBeenCalledWith({ kind: 'openWorktree', path: '/w' });
  });

  it('has separate menus for remote branches, tags, stashes and the working copy', () => {
    const ctx = makeContext({ working: makeWorking({ remotes: ['origin', 'team/fork'], webUrl: 'https://x/y' }) });
    const remote = refMenu(ref('remote', 'team/fork/feature/x'), ctx);
    item(remote, 'Delete feature/x on team/fork…').run();
    expect(ctx.act).toHaveBeenLastCalledWith({
      kind: 'deleteRemoteBranch',
      ref: ref('remote', 'team/fork/feature/x'),
    });
    item(remote, 'Create pull request').run();
    expect(ctx.post).toHaveBeenLastCalledWith({ type: 'openWeb', page: 'pullRequest', value: 'feature/x' });

    item(refMenu(ref('tag', 'v1'), ctx), 'Push v1').run();
    expect(ctx.act).toHaveBeenLastCalledWith({ kind: 'pushTag', ref: ref('tag', 'v1') });
    const offline = makeContext({ working: makeWorking({ remotes: [] }) });
    expect(item(refMenu(ref('tag', 'v1'), offline), 'Push v1').disabled).toBe('This repository has no remote');

    const stash = { sha: SHA_3, index: 0, message: 'WIP', baseSha: SHA_1, date: 0 };
    item(stashMenu(stash, ctx), /^Pop/).run();
    expect(ctx.act).toHaveBeenLastCalledWith({ kind: 'stashPop', sha: SHA_3 });
    expect(item(stashMenu(stash, ctx), 'Drop stash…').danger).toBe(true);
    expect(item(workingMenu(ctx), 'Stash changes…').disabled).toBe('There are no changes to stash');
  });
});

describe('ContextMenu', () => {
  const makeEntries = () => {
    const run = { alpha: vi.fn(), blocked: vi.fn(), beta: vi.fn() };
    const entries: MenuEntry[] = [
      { label: 'Alpha', run: run.alpha },
      { label: 'Blocked', disabled: 'Not now', run: run.blocked },
      'separator',
      { label: 'Beta', run: run.beta },
    ];
    return { run, entries };
  };

  it('moves with the keyboard, keeps disabled items readable and returns focus', () => {
    const { entries, run } = makeEntries();
    const onClose = vi.fn();
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const view = render(<ContextMenu x={10} y={10} title="t" entries={entries} onClose={onClose} />);
    const items = screen.getAllByRole('menuitem');
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(items[0]);
    press('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    expect(items[1].title).toBe('Not now');
    fireEvent.click(items[1]);
    expect(run.blocked).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    press('End');
    expect(document.activeElement).toBe(items[2]);
    press('a');
    expect(document.activeElement).toBe(items[0]);
    press('ArrowUp');
    expect(document.activeElement).toBe(items[2]);
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('is measured before it is kept on screen, and closes on an outside press', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420);
    const onClose = vi.fn();
    render(<ContextMenu x={5000} y={5000} title="t" entries={makeEntries().entries} onClose={onClose} />);
    const menu = screen.getByRole('menu');
    expect(menu.style.left).toBe(`${window.innerWidth - 308}px`);
    expect(menu.style.top).toBe(`${window.innerHeight - 428}px`);
    fireEvent.mouseDown(menu);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('OperationBanner', () => {
  it('offers a way out of conflicts that no operation owns', () => {
    const onAction = vi.fn();
    const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 1 };
    const headSha = 'a'.repeat(40);
    render(
      <OperationBanner working={makeWorking({ counts })} headSha={headSha} onAction={onAction} onShowFiles={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: '1 conflicted file' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset…' }));
    expect(onAction).toHaveBeenCalledWith({ kind: 'reset', sha: headSha });
  });

  it('is hidden without an operation and offers only valid steps', () => {
    const onAction = vi.fn();
    const onShowFiles = vi.fn();
    const props = { onAction, onShowFiles, headSha: 'a'.repeat(40) };
    const { container, rerender } = render(<OperationBanner {...props} working={makeWorking()} />);
    expect(container.textContent).toBe('');

    const conflicted = { staged: 0, unstaged: 0, untracked: 0, conflicted: 2 };
    rerender(
      <OperationBanner {...props} working={makeWorking({ operation: { kind: 'merge' }, counts: conflicted })} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '2 conflicted files' }));
    expect(onShowFiles).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Abort' }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'abortOperation' });

    rerender(<OperationBanner {...props} working={makeWorking({ operation: { kind: 'rebase', progress: '2/5' } })} />);
    expect(container.textContent).toContain('Rebase in progress 2/5');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'continueOperation' });
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'skipOperation' });
  });
});

describe('Splitter', () => {
  it('moves with the pointer and the arrow keys, and resets on double-click', () => {
    const onMove = vi.fn();
    const onReset = vi.fn();
    render(<Splitter label="Resize" direction="row" value={45} onMove={onMove} onReset={onReset} />);
    const handle = screen.getByRole('separator', { name: 'Resize' });
    fireEvent.pointerMove(handle, { clientY: 10 });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.pointerDown(handle, { button: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 130 });
    fireEvent.pointerMove(handle, { clientY: 120 });
    fireEvent.pointerUp(handle);
    fireEvent.pointerMove(handle, { clientY: 300 });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onMove.mock.calls).toEqual([[30], [-10], [-16]]);
    fireEvent.dblClick(handle);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

describe('ErrorBoundary', () => {
  it('says that something broke instead of freezing, and can try again', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    const Graph = () => {
      if (broken) throw new Error('number 5 is not iterable');
      return <p>graph</p>;
    };
    render(
      <ErrorBoundary>
        <Graph />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('status').textContent).toContain('number 5 is not iterable');
    expect(screen.getByRole('status').textContent).toContain('Reload Window');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('graph')).toBeTruthy();
    quiet.mockRestore();
  });
});
