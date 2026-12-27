// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { Minimap } from '../../webview/components/Minimap';
import { Toolbar } from '../../webview/components/Toolbar';
import { CommitDrawer } from '../../webview/components/CommitDrawer';
import { ContextMenu } from '../../webview/components/ContextMenu';
import { Tooltip } from '../../webview/components/Tooltip';
import { buildGraphLayout, type GraphLayout, type LayoutCommit } from '../../src/graphLayout';
import type { Commit, FileChange } from '../../src/types';
import { EMPTY_TREE } from '../../webview/utils';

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

describe('Toolbar', () => {
  const renderToolbar = (overrides: Partial<Parameters<typeof Toolbar>[0]> = {}) => {
    const props = {
      search: '',
      onSearchChange: vi.fn(),
      authors: [
        { key: 'a', name: 'Kerem Acar', color: '#58a6ff', count: 12 },
        { key: 'b', name: 'Tuncay Çelikkanat', color: '#ff7b72', count: 7 },
      ],
      authorFilter: new Set<string>(),
      onToggleAuthor: vi.fn(),
      branches: ['main', 'develop', 'feature/x'],
      branchFilter: new Set<string>(),
      onToggleBranch: vi.fn(),
      dateFrom: '',
      dateTo: '',
      onDateFrom: vi.fn(),
      onDateTo: vi.fn(),
      onResetFilters: vi.fn(),
      onFetch: vi.fn(),
      onExportSvg: vi.fn(),
      onExportPng: vi.fn(),
      onFocusLatest: vi.fn(),
      loadedCommits: 20,
      totalCommits: 40,
      live: true,
      lastUpdate: Date.UTC(2026, 0, 15, 12, 0, 0),
      showFilters: false,
      onToggleFilters: vi.fn(),
      ...overrides,
    };
    const view = render(<Toolbar {...props} />);
    return { ...props, ...view, props };
  };

  it('filters the search input and toggles the filter panel', () => {
    const { onSearchChange, onToggleFilters, container, rerender, props } = renderToolbar();

    const input = container.querySelector('.search-input') as HTMLInputElement;
    expect(input.placeholder).toContain('Search commits');
    fireEvent.input(input, { target: { value: 'kerem' } });
    expect(onSearchChange).toHaveBeenCalledWith('kerem');

    expect(container.querySelector('.filter-panel')).toBeNull();
    fireEvent.click(container.querySelector('button[aria-label="Filters"]')!);
    expect(onToggleFilters).toHaveBeenCalledTimes(1);

    rerender(<Toolbar {...props} showFilters />);
    expect(container.querySelector('.filter-panel')).not.toBeNull();
  });

  it('shows filter counts, author/branch toggles, date inputs, reset and overflow', () => {
    const { onToggleAuthor, onToggleBranch, onDateFrom, onResetFilters, container } = renderToolbar({
      showFilters: true,
      authorFilter: new Set(['a']),
      branchFilter: new Set(['main']),
      dateFrom: '2026-01-01',
      branches: ['main', 'develop', 'feature/x', ...Array.from({ length: 398 }, (_, index) => `branch/${index}`)],
    });

    expect(container.querySelector('.count-badge')?.textContent).toBe('3');
    fireEvent.click(container.querySelectorAll('.filter-row input')[0]);
    expect(onToggleAuthor).toHaveBeenCalledWith('a');
    fireEvent.click(container.querySelectorAll('.filter-row input')[2]);
    expect(onToggleBranch).toHaveBeenCalledWith('main');

    const dates = container.querySelectorAll('input[type="date"]');
    fireEvent.change(dates[0], { target: { value: '2026-02-01' } });
    fireEvent.change(dates[1], { target: { value: '2026-03-01' } });
    expect(onDateFrom).toHaveBeenCalledWith('2026-02-01');

    expect(container.querySelector('.filter-note')?.textContent).toBe('+1 more refs');
    fireEvent.click(container.querySelector('.filter-head .btn.tiny')!);
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it('reports paused state and invokes fetch/export/latest actions', () => {
    const { onFetch, onExportSvg, onExportPng, onFocusLatest, container, live, lastUpdate } = renderToolbar({
      live: false,
      lastUpdate: null,
    });

    expect(container.querySelector('.status-indicator')?.getAttribute('title')).toContain('Paused');

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Fetch'))!);
    expect(onFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Latest'))!);
    expect(onFocusLatest).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('button[aria-label="More actions"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('Export SVG'))!,
    );
    expect(onExportSvg).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('button[aria-label="More actions"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('Export PNG'))!,
    );
    expect(onExportPng).toHaveBeenCalledTimes(1);

    expect(live).toBe(false);
    expect(lastUpdate).toBeNull();
  });

  it('controls View menu options, authors toggle, and closes popovers on Escape and outside click', () => {
    const onLabelModeChange = vi.fn();
    const onToggleTags = vi.fn();
    const onToggleMinimap = vi.fn();
    const onToggleFullscreen = vi.fn();
    const onToggleAuthors = vi.fn();
    const onCloseFilters = vi.fn();
    const { container } = renderToolbar({
      onLabelModeChange,
      onToggleTags,
      onToggleMinimap,
      onToggleFullscreen,
      onToggleAuthors,
      onCloseFilters,
      showFilters: true,
    });

    fireEvent.click(container.querySelector('button[aria-label="Toggle authors sidebar"]')!);
    expect(onToggleAuthors).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('button[aria-label="View options"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitemradio"]')).find((b) =>
        b.textContent?.includes('On hover'),
      )!,
    );
    expect(onLabelModeChange).toHaveBeenCalledWith('hover');

    fireEvent.click(container.querySelector('button[aria-label="View options"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitemcheckbox"]')).find((b) =>
        b.textContent?.includes('Show tags'),
      )!,
    );
    expect(onToggleTags).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('button[aria-label="View options"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitemcheckbox"]')).find((b) =>
        b.textContent?.includes('Minimap'),
      )!,
    );
    expect(onToggleMinimap).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('button[aria-label="View options"]')!);
    fireEvent.click(
      Array.from(container.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('Full screen'))!,
    );
    expect(onToggleFullscreen).toHaveBeenCalledTimes(1);

    onCloseFilters.mockClear();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseFilters).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(document.body);
    expect(onCloseFilters).toHaveBeenCalledTimes(2);
  });
});

describe('CommitDrawer', () => {
  const baseCommit = commit({
    sha: '1111111111111111111111111111111111111111',
    parents: ['2222222222222222222222222222222222222222', '3333333333333333333333333333333333333333'],
    isMerge: true,
    refs: ['develop', 'origin/develop'],
  });

  it('renders a commit, parents, message and file rows with parent-to-commit diffs', () => {
    const onSelectSha = vi.fn();
    const onOpenDiff = vi.fn();
    const onClose = vi.fn();
    const files = [
      file({ path: 'src/a.ts', status: 'M', additions: 4, deletions: 2 }),
      file({ path: 'src/renamed.ts', oldPath: 'src/old.ts', status: 'R', additions: 0, deletions: 0 }),
      file({ path: 'bin/blob.bin', status: 'A', additions: 0, deletions: 0, binary: true }),
      file({ path: 'src/gone.ts', status: 'D', additions: 0, deletions: 7 }),
    ];
    const view = render(
      <CommitDrawer
        commit={baseCommit}
        compare={null}
        files={files}
        loading={false}
        onClose={onClose}
        onSelectSha={onSelectSha}
        onOpenDiff={onOpenDiff}
      />,
    );

    expect(view.container.querySelector('.drawer')).not.toBeNull();
    expect(view.container.querySelector('.drawer-title')?.textContent).toBe('commit subject');
    expect(view.container.textContent).toContain('Kerem Acar');
    expect(view.container.textContent).toContain('merge');
    expect(view.container.querySelectorAll('.parent-chip')).toHaveLength(2);

    fireEvent.click(view.container.querySelector('.parent-chip')!);
    expect(onSelectSha).toHaveBeenCalledWith('2222222222222222222222222222222222222222');

    fireEvent.click(view.container.querySelector('.file-row')!);
    expect(onOpenDiff).toHaveBeenCalledWith(
      '2222222222222222222222222222222222222222',
      '1111111111111111111111111111111111111111',
      'src/a.ts',
      expect.stringContaining('src/a.ts'),
      undefined,
    );
    expect(view.container.textContent).toContain('src/old.ts →');
    expect(view.container.textContent).toContain('binary');
    expect(view.container.textContent).toContain('+4');
    expect(view.container.textContent).toContain('-2');
    expect(view.container.querySelectorAll('.file-row')).toHaveLength(4);

    fireEvent.click(view.container.querySelector('.drawer .icon-button')!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('.drawer')).not.toBeNull();
  });

  it('uses the empty tree for a root commit and shows loading/empty states', () => {
    const root = commit({ sha: '4444444444444444444444444444444444444444', parents: [] });
    const onOpenDiff = vi.fn();
    const { container, rerender } = render(
      <CommitDrawer
        commit={root}
        compare={null}
        files={[file({ path: 'src/a.ts' })]}
        loading={false}
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={onOpenDiff}
      />,
    );

    fireEvent.click(container.querySelector('.file-row')!);
    expect(onOpenDiff).toHaveBeenCalledWith(
      EMPTY_TREE,
      '4444444444444444444444444444444444444444',
      'src/a.ts',
      expect.stringContaining(EMPTY_TREE.slice(0, 8)),
      undefined,
    );
    expect(container.querySelector('.drawer-empty')).toBeNull();

    rerender(
      <CommitDrawer
        commit={root}
        compare={null}
        files={[]}
        loading
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={onOpenDiff}
      />,
    );
    expect(container.textContent).toContain('Loading file changes…');

    rerender(
      <CommitDrawer
        commit={root}
        compare={null}
        files={[]}
        loading={false}
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={onOpenDiff}
      />,
    );
    expect(container.querySelector('.drawer-empty')?.textContent).toBe('No file changes');
  });

  it('renders a compare-only drawer without commit metadata or parent chips', () => {
    const onSelectSha = vi.fn();
    const onOpenDiff = vi.fn();
    const { container } = render(
      <CommitDrawer
        commit={null}
        compare={{ a: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', b: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }}
        files={null}
        loading={false}
        onClose={() => {}}
        onSelectSha={onSelectSha}
        onOpenDiff={onOpenDiff}
      />,
    );

    expect(container.querySelector('.drawer')?.getAttribute('aria-label')).toBe('Compare commits');
    expect(container.querySelector('.drawer-title')?.textContent).toContain('→');
    expect(container.textContent).toContain('base');
    expect(container.textContent).toContain('aaaaaaaa');
    expect(container.textContent).toContain('target');
    expect(container.textContent).toContain('bbbbbbbb');
    expect(container.querySelector('.parent-list')).toBeNull();
    expect(container.querySelector('.commit-message')).toBeNull();
    expect(container.querySelector('.drawer-empty')?.textContent).toBe('No file changes');
    expect(container.querySelectorAll('.file-row')).toHaveLength(0);
    expect(onSelectSha).not.toHaveBeenCalled();
    expect(onOpenDiff).not.toHaveBeenCalled();
  });

  it('renders compare mode with A/B metadata and compare-side diffs', () => {
    const onOpenDiff = vi.fn();
    const { container } = render(
      <CommitDrawer
        commit={null}
        compare={{ a: '1111111111111111111111111111111111111111', b: '2222222222222222222222222222222222222222' }}
        files={[file({ path: 'src/compare.ts', status: 'A', additions: 9 })]}
        loading={false}
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={onOpenDiff}
      />,
    );

    expect(container.querySelector('.drawer')?.getAttribute('aria-label')).toBe('Compare commits');
    expect(container.querySelector('.drawer-title')?.textContent).toBe('11111111 → 22222222');
    expect(container.textContent).toContain('11111111');
    expect(container.textContent).toContain('22222222');

    fireEvent.click(container.querySelector('.file-row')!);
    expect(onOpenDiff).toHaveBeenCalledWith(
      '1111111111111111111111111111111111111111',
      '2222222222222222222222222222222222222222',
      'src/compare.ts',
      expect.stringContaining('11111111 → 22222222'),
      undefined,
    );
  });

  it('returns null when both commit and compare are absent', () => {
    const { container } = render(
      <CommitDrawer
        commit={null}
        compare={null}
        files={[]}
        loading={false}
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={() => {}}
      />,
    );
    expect(container.querySelector('.drawer')).toBeNull();
  });

  it('copies the commit SHA inline and renders an error state when loading fails', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { container } = render(
      <CommitDrawer
        commit={baseCommit}
        compare={null}
        files={null}
        loading={false}
        error="Could not read diff"
        onClose={() => {}}
        onSelectSha={() => {}}
        onOpenDiff={() => {}}
      />,
    );

    expect(container.querySelector('.drawer-error')?.textContent).toBe('Could not read diff');
    const copyChip = container.querySelector('.sha-chip') as HTMLButtonElement;
    fireEvent.click(copyChip);
    expect(writeText).toHaveBeenCalledWith(baseCommit.sha);
  });
});

describe('ContextMenu', () => {
  const baseCommit = commit({
    sha: '1111111111111111111111111111111111111111',
    parents: ['2222222222222222222222222222222222222222'],
    refs: ['feature/x'],
  });

  const renderMenu = (overrides: Partial<Parameters<typeof ContextMenu>[0]> = {}) => {
    const props = {
      x: 100,
      y: 100,
      commit: baseCommit,
      targetRef: 'feature/x',
      currentBranch: 'main',
      onClose: vi.fn(),
      onAction: vi.fn(),
      ...overrides,
    };
    const view = render(<ContextMenu {...props} />);
    return { ...props, ...view };
  };

  it('runs actions and closes, and disables merge for the current branch', () => {
    const { onAction, onClose, container } = renderMenu();

    fireEvent.click(
      Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Copy SHA')!,
    );
    expect(onAction).toHaveBeenCalledWith('copySha');
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(
      Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Copy message')!,
    );
    expect(onAction).toHaveBeenLastCalledWith('copyMessage');

    fireEvent.click(
      Array.from(container.querySelectorAll('button')).find(
        (button) => button.textContent === 'Cherry-pick onto current',
      )!,
    );
    expect(onAction).toHaveBeenLastCalledWith('cherryPick');

    const merge = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Merge into current',
    ) as HTMLButtonElement;
    expect(merge.disabled).toBe(false);
    fireEvent.click(merge!);
    expect(onAction).toHaveBeenLastCalledWith('merge');

    const disabled = renderMenu({ currentBranch: 'feature/x' });
    const disabledMerge = Array.from(disabled.container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Merge into current',
    ) as HTMLButtonElement;
    expect(disabledMerge.disabled).toBe(true);
  });

  it('disables compare when commit is already HEAD and clamps the menu to the viewport', () => {
    const headCommit = commit({
      sha: '3333333333333333333333333333333333333333',
      parents: [],
      isMerge: true,
    });
    const { container } = renderMenu({ commit: headCommit, headSha: headCommit.sha, x: 900, y: 700 });

    const compare = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Compare with HEAD',
    ) as HTMLButtonElement;
    expect(compare.disabled).toBe(true);

    expect(container.querySelector('.context-menu')?.getAttribute('style')).toContain('left: 772px');
    expect(container.querySelector('.context-menu')?.getAttribute('style')).toContain('top: 468px');

    const enabledRoot = renderMenu({ commit: headCommit, headSha: '4444444444444444444444444444444444444444' });
    const enabledCompare = Array.from(enabledRoot.container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Compare with HEAD',
    ) as HTMLButtonElement;
    expect(enabledCompare.disabled).toBe(false);
  });

  it('supports keyboard navigation, disables merge/cherry-pick on detached HEAD and closes on outside click', () => {
    const onClose = vi.fn();
    const { container } = renderMenu({ currentBranch: null, onClose });

    const merge = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Merge into current',
    ) as HTMLButtonElement;
    const cherryPick = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cherry-pick onto current',
    ) as HTMLButtonElement;
    expect(merge.disabled).toBe(true);
    expect(cherryPick.disabled).toBe(true);

    const enabled = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'));
    expect(document.activeElement).toBe(enabled[0]);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(enabled[1]);

    fireEvent.keyDown(window, { key: 'End' });
    expect(document.activeElement).toBe(enabled[enabled.length - 1]);

    fireEvent.keyDown(window, { key: 'Home' });
    expect(document.activeElement).toBe(enabled[0]);

    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(enabled[enabled.length - 1]);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('Tooltip', () => {
  it('returns null without a commit', () => {
    const { container } = render(<Tooltip commit={null} x={10} y={10} />);
    expect(container.querySelector('.tooltip')).toBeNull();
  });

  it('renders sha, merge/ref tags, author, dates, parents and a truncated message', () => {
    const longMessage = 'x'.repeat(300);
    const commitWithRefs = commit({
      sha: '1111111111111111111111111111111111111111',
      parents: ['2222222222222222222222222222222222222222', '3333333333333333333333333333333333333333'],
      isMerge: true,
      refs: ['develop', 'origin/develop', 'v1.0.0'],
      subject: 'feat: rich tooltip',
      message: `feat: rich tooltip\n\n${longMessage}`,
      date: 1_700_000_000_000,
    });

    const { container } = render(<Tooltip commit={commitWithRefs} x={2000} y={2000} />);
    const tooltip = container.querySelector('.tooltip') as HTMLElement;

    expect(tooltip.querySelector('.tooltip-sha')?.textContent).toBe('11111111');
    expect(tooltip.textContent).toContain('merge');
    expect(tooltip.textContent).toContain('develop');
    expect(tooltip.textContent).toContain('origin/develop');
    expect(tooltip.textContent).toContain('+1');
    expect(tooltip.textContent).toContain('feat: rich tooltip');
    expect(tooltip.textContent).toContain('Kerem Acar');
    expect(tooltip.textContent).toContain('2 parents');
    expect(tooltip.querySelector('.tooltip-message')?.textContent?.endsWith('…')).toBe(true);
    expect(tooltip.style.left).toBe(`${window.innerWidth - 336}px`);
    expect(tooltip.style.top).toBe(`${window.innerHeight - 240}px`);
  });

  it('omits the message block when the message is just the subject', () => {
    const { container } = render(
      <Tooltip commit={commit({ subject: 'same subject', message: 'same subject' })} x={10} y={10} />,
    );
    expect(container.querySelector('.tooltip-message')).toBeNull();
    expect(container.querySelector('.tooltip')?.getAttribute('style')).toContain('left: 26px');
  });

  it('omits parent count for normal single-parent commits and omits message equal to subject', () => {
    const subject = 'only one parent';
    const { container } = render(
      <Tooltip
        commit={commit({ parents: ['2222222222222222222222222222222222222222'], subject, message: subject })}
        x={10}
        y={10}
      />,
    );
    expect(container.querySelector('.tooltip')?.textContent).not.toContain('1 parent');
    expect(container.querySelector('.tooltip-message')).toBeNull();
  });
});
