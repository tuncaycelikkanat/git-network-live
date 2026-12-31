// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Commit, WorkingState } from '../../src/types';
import { CommitList, ROW_HEIGHT } from '../../webview/components/CommitList';
import type { CommitListProps } from '../../webview/contracts';
import { DARK_PALETTE } from '../../webview/theme';

const sha = (index: number) => index.toString(16).padStart(40, '0');

const commit = (index: number, overrides: Partial<Commit> = {}): Commit => ({
  sha: sha(index),
  parents: [sha(index + 1)],
  authorKey: 'mara',
  authorName: 'Mara Lindqvist',
  authorEmail: 'mara@example.com',
  authorColor: '#58a6ff',
  authorColorLight: '#0b5cad',
  date: 1_700_000_000_000 - index * 1000,
  subject: `subject ${index}`,
  message: `subject ${index}`,
  refs: [],
  refKinds: {},
  isMerge: false,
  ...overrides,
});

const linear = (count: number, first: Partial<Commit> = {}) =>
  Array.from({ length: count }, (_, i) => commit(i + 1, i === 0 ? first : {}));

const workingState = (overrides: Partial<WorkingState> = {}): WorkingState => ({
  branch: 'main',
  upstream: null,
  ahead: 0,
  behind: 0,
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
  files: [],
  operation: { kind: 'none' },
  stashes: [],
  worktrees: [],
  remotes: ['origin'],
  webUrl: null,
  undoLabel: null,
  undoId: null,
  ...overrides,
});

function makeProps(overrides: Partial<CommitListProps> = {}): CommitListProps {
  return {
    commits: linear(500, { refs: ['main'], refKinds: { main: 'local' } }),
    headSha: sha(1),
    currentBranch: 'main',
    selectedSha: null,
    compareA: null,
    compareB: null,
    hoveredSha: null,
    matches: null,
    activeMatch: null,
    reveal: null,
    forecasts: {},
    dark: true,
    palette: DARK_PALETTE,
    showTags: true,
    onSelect: vi.fn(),
    onOpenDetails: vi.fn(),
    onHover: vi.fn(),
    onMenu: vi.fn(),
    hasMore: false,
    loadingMore: false,
    onLoadMore: vi.fn(),
    working: null,
    workingSelected: false,
    onSelectWorking: vi.fn(),
    ...overrides,
  };
}

/** Holds the selection like App does. */
function Host(props: CommitListProps) {
  const [selected, setSelected] = useState<string | null>(props.selectedSha);
  return (
    <CommitList
      {...props}
      selectedSha={selected}
      onSelect={(id, toggle) => {
        props.onSelect(id, toggle);
        if (!toggle) setSelected(id);
      }}
    />
  );
}

const grid = () => screen.getByRole('grid');
const row = (index: number) => document.querySelector<HTMLElement>(`[data-id="${sha(index)}"]`)!;
const tabStops = () => [...document.querySelectorAll<HTMLElement>('.commit-list [tabindex="0"]')];
const focused = () => document.activeElement?.getAttribute('data-id');
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

describe('CommitList', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(440);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders only the rows near the viewport and reports the full count', () => {
    render(<CommitList {...makeProps()} />);
    expect(grid().getAttribute('aria-rowcount')).toBe('500');
    expect(document.querySelectorAll('[role="row"]').length).toBeLessThan(70);
    expect(tabStops()).toEqual([row(1)]);
  });

  it('moves with the keyboard, keeping one tab stop and the focus', () => {
    const props = makeProps();
    render(<Host {...props} />);
    row(1).focus();
    press('ArrowDown');
    expect(props.onSelect).toHaveBeenLastCalledWith(sha(2), false);
    expect(focused()).toBe(sha(2));
    press('End');
    expect(focused()).toBe(sha(500));
    expect(row(500).getAttribute('aria-selected')).toBe('true');
    expect(tabStops()).toEqual([row(500)]);
    press('ArrowRight');
    expect(focused()).toBe(sha(499));
    press('ArrowLeft');
    expect(focused()).toBe(sha(500));
    press('Home');
    expect(focused()).toBe(sha(1));
    press('PageDown');
    expect(focused()).toBe(sha(16));
  });

  it('keeps the focused row mounted while it is scrolled away', async () => {
    render(<Host {...makeProps()} />);
    row(1).focus();
    grid().scrollTop = 273 * ROW_HEIGHT;
    fireEvent.scroll(grid());
    await screen.findByText('subject 280');
    expect(focused()).toBe(sha(1));
    expect(screen.queryByText('subject 30')).toBeNull();
    press('ArrowDown');
    expect(focused()).toBe(sha(2));
    expect(grid().scrollTop).toBe(ROW_HEIGHT);
  });

  it('opens details, marks for compare and leaves other keys alone', () => {
    const props = makeProps();
    render(<Host {...props} />);
    row(1).focus();
    press('Enter');
    expect(props.onOpenDetails).toHaveBeenCalledWith(sha(1));
    press(' ');
    expect(props.onSelect).toHaveBeenLastCalledWith(sha(1), true);

    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    for (const init of [{ key: '/' }, { key: '?', shiftKey: true }, { key: 'F3' }, { key: 'f', ctrlKey: true }]) {
      press(init.key, init);
      expect(seen.mock.lastCall?.[0].defaultPrevented).toBe(false);
    }
    expect(seen).toHaveBeenCalledTimes(4);
    window.removeEventListener('keydown', seen);
  });

  it('moves without selecting while the second commit to compare is picked', () => {
    const props = makeProps({ compareA: sha(1) });
    render(<CommitList {...props} />);
    row(1).focus();
    press('ArrowDown');
    expect(focused()).toBe(sha(2));
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(row(1).textContent).toMatch(/^A/);
  });

  it('targets the commit, the ref or the working copy with the context menu', () => {
    const onMenu = vi.fn();
    const props = makeProps({
      onMenu,
      commits: linear(5, { refs: ['main', 'origin/main'], refKinds: { main: 'local', 'origin/main': 'remote' } }),
      working: workingState({ counts: { staged: 1, unstaged: 2, untracked: 0, conflicted: 0 } }),
    });
    render(<CommitList {...props} />);
    fireEvent.contextMenu(row(2), { clientX: 5, clientY: 6 });
    expect(onMenu).toHaveBeenLastCalledWith({ type: 'commit', commit: props.commits[1] }, 5, 6);
    fireEvent.contextMenu(screen.getByText('main'));
    expect(onMenu.mock.lastCall?.[0]).toMatchObject({ type: 'ref', ref: { name: 'main', kind: 'local', sha: sha(1) } });
    fireEvent.contextMenu(screen.getByText('origin'));
    expect(onMenu.mock.lastCall?.[0]).toMatchObject({ type: 'ref', ref: { name: 'origin/main', kind: 'remote' } });
    fireEvent.contextMenu(screen.getByText('Uncommitted changes'));
    expect(onMenu.mock.lastCall?.[0]).toEqual({ type: 'working' });

    onMenu.mockClear();
    row(2).focus();
    press('F10', { shiftKey: true });
    fireEvent.contextMenu(row(2));
    expect(onMenu).toHaveBeenCalledTimes(1);
  });

  it('shows the working copy row for changes or an operation, and nothing when clean', () => {
    const props = makeProps({ working: workingState() });
    const { rerender } = render(<CommitList {...props} />);
    expect(screen.queryByText(/ncommitted changes/)).toBeNull();
    const counts = { staged: 1, unstaged: 2, untracked: 3, conflicted: 1 };
    const operation = { kind: 'rebase' as const, progress: '3/7' };
    rerender(<CommitList {...props} working={workingState({ counts, operation })} />);
    expect(screen.getByText('1 conflict, 1 staged, 2 changed, 3 untracked')).toBeTruthy();
    expect(screen.getByText('Rebase in progress (3/7)')).toBeTruthy();
    expect(grid().getAttribute('aria-rowcount')).toBe('501');
    row(1).focus();
    press('ArrowUp');
    expect(props.onSelectWorking).toHaveBeenCalledOnce();
    expect(focused()).toBe('working');
  });

  it('folds many refs, keeps the conflict mark and marks the current branch', () => {
    const names = ['topic', 'main', 'a', 'b', 'c', 'v1.0'];
    const refKinds = Object.fromEntries(names.map((name) => [name, name === 'v1.0' ? 'tag' : 'local'] as const));
    const props = makeProps({
      commits: linear(3, { refs: names, refKinds }),
      forecasts: { c: { status: 'conflict', files: ['src/a.ts'] }, a: { status: 'clean', files: [] } },
      working: workingState({
        upstream: 'origin/main',
        stashes: [{ sha: sha(90), index: 0, message: 'half done', baseSha: sha(2), date: 0 }],
      }),
    });
    const { rerender } = render(<CommitList {...props} />);
    expect(row(1).querySelector('.is-current')?.getAttribute('title')).toBe(
      'Current branch: main\nIn sync with origin/main',
    );
    const more = screen.getByText('+3');
    expect(more.title).toBe('b\nc\nv1.0\nMerging c would conflict in:\n  src/a.ts');
    expect(more.querySelector('.ref-chip-warning')).toBeTruthy();
    expect(screen.getByText('stash').parentElement?.title).toBe('Stash 0: half done');
    rerender(<CommitList {...props} currentBranch={null} />);
    expect(row(1).querySelector('.is-current')?.textContent).toBe('HEAD');
  });

  it('opens the stash menu, or the working copy menu for several stashes', () => {
    const stash = (index: number) => ({ sha: sha(90 + index), index, message: 'wip', baseSha: sha(2), date: 0 });
    const props = makeProps({ working: workingState({ stashes: [stash(0)] }) });
    const { rerender } = render(<CommitList {...props} />);
    fireEvent.contextMenu(screen.getByText('stash'), { clientX: 3, clientY: 4 });
    expect(props.onMenu).toHaveBeenLastCalledWith({ type: 'stash', sha: sha(90) }, 3, 4);
    fireEvent.click(screen.getByText('stash'));
    fireEvent.dblClick(screen.getByText('stash'));
    expect(props.onSelectWorking).toHaveBeenCalledOnce();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onOpenDetails).not.toHaveBeenCalled();
    rerender(<CommitList {...props} working={workingState({ stashes: [stash(0), stash(1)] })} />);
    fireEvent.contextMenu(screen.getByText('2 stashes'), { clientX: 3, clientY: 4 });
    expect(props.onMenu).toHaveBeenLastCalledWith({ type: 'working' }, 3, 4);
    expect(props.onMenu).toHaveBeenCalledTimes(2);
  });

  it('shows synced remotes that the host left out of the refs', () => {
    const commits = linear(3, {
      refs: ['topic', 'main'],
      refKinds: { topic: 'local', main: 'local' },
      syncedRemotes: ['origin/topic', 'fork/topic'],
    });
    render(<CommitList {...makeProps({ commits })} />);
    const chip = screen.getByText('topic').parentElement;
    expect(chip?.title).toBe('Branch: topic\nIn sync with origin/topic, fork/topic');
    expect(row(1).querySelectorAll('.ref-chip')).toHaveLength(2);
    expect(row(1).querySelector('.is-current')?.textContent).toBe('main');
  });

  it('takes branch colours from App: the child for its lane, the merged parent for merge lines', () => {
    const commits = [
      commit(1, { parents: [sha(3), sha(2)], refs: ['main'], refKinds: { main: 'local' }, isMerge: true }),
      commit(2, { parents: [sha(3)] }),
      commit(3, { parents: [] }),
    ];
    const colors = new Map([
      [sha(1), 'red'],
      [sha(2), 'blue'],
    ]);
    render(<CommitList {...makeProps({ commits, colors })} />);
    const strokes = (selector: string) =>
      [...document.querySelectorAll(selector)].map((element) => element.getAttribute('stroke'));
    expect(strokes('.cl-lines path').sort()).toEqual(['blue', 'red']);
    expect(strokes('.cl-dot')).toEqual(['red', 'blue', '#e6edf3']);
  });

  it('asks for each page once and offers a retry', () => {
    const props = makeProps({ commits: linear(30), hasMore: true });
    const { rerender } = render(<CommitList {...props} />);
    expect(props.onLoadMore).toHaveBeenCalledTimes(1);
    rerender(<CommitList {...props} loadingMore />);
    expect(screen.getByText('Loading more commits')).toBeTruthy();
    rerender(<CommitList {...props} loadingMore={false} />);
    expect(props.onLoadMore).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Load more commits'));
    expect(props.onLoadMore).toHaveBeenCalledTimes(2);
    rerender(<CommitList {...props} commits={linear(45)} />);
    expect(props.onLoadMore).toHaveBeenCalledTimes(3);
  });

  it('does not load pages while far from the end or filtered', () => {
    const props = makeProps({ hasMore: true });
    const { rerender } = render(<CommitList {...props} />);
    const commits = props.commits.slice(0, 5);
    rerender(<CommitList {...props} commits={commits} matches={new Set(commits.map((c) => c.sha))} />);
    expect(props.onLoadMore).not.toHaveBeenCalled();
  });

  it('dims commits that do not match and marks the active match', () => {
    render(<CommitList {...makeProps({ matches: new Set([sha(2), sha(3)]), activeMatch: sha(3) })} />);
    expect(row(1).className).toContain('is-dimmed');
    expect(row(2).className).toBe('cl-row is-match');
    expect(row(3).className).toContain('is-active-match');
  });

  it('reveals a commit only when needed, and later if it was not loaded', () => {
    const props = makeProps();
    const { rerender } = render(<CommitList {...props} />);
    rerender(<CommitList {...props} reveal={{ sha: sha(5), seq: 1, ifHidden: true }} />);
    expect(grid().scrollTop).toBe(0);
    rerender(<CommitList {...props} reveal={{ sha: sha(300), seq: 2, ifHidden: true }} />);
    expect(grid().scrollTop).toBe(299 * ROW_HEIGHT - 207);
    const reveal = { sha: sha(600), seq: 3, ifHidden: true };
    rerender(<CommitList {...props} reveal={reveal} />);
    expect(grid().scrollTop).toBe(299 * ROW_HEIGHT - 207);
    rerender(<CommitList {...props} reveal={reveal} commits={linear(700)} />);
    expect(grid().scrollTop).toBe(599 * ROW_HEIGHT - 207);
  });

  it('holds the scroll position when rows appear above', () => {
    const props = makeProps();
    const { rerender } = render(<CommitList {...props} />);
    grid().scrollTop = 2205;
    fireEvent.scroll(grid());
    rerender(<CommitList {...props} commits={[commit(900, { parents: [sha(1)] }), ...props.commits]} />);
    expect(grid().scrollTop).toBe(2205 + ROW_HEIGHT);
  });

  it('reports hover once per row', () => {
    const props = makeProps();
    render(<CommitList {...props} />);
    fireEvent.pointerMove(row(2));
    fireEvent.pointerMove(row(2));
    fireEvent.pointerLeave(grid());
    expect(vi.mocked(props.onHover).mock.calls).toEqual([[sha(2)], [null]]);
  });
});
