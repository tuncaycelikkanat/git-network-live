// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildGraphLayout, clampViewport, fitViewport, latestViewport } from '../../src/graphLayout';
import type { Commit, Viewport } from '../../src/types';
import type { NetworkCanvasProps } from '../../webview/contracts';
import { NetworkCanvas } from '../../webview/NetworkCanvas';
import { getGraphPalette } from '../../webview/theme';

const HOUR = 3_600_000;
const sha = (id: string) => id.padEnd(40, '0');

function commit(id: string, parents: string[], hours: number, overrides: Partial<Commit> = {}): Commit {
  return {
    sha: sha(id),
    parents: parents.map(sha),
    authorKey: 'author-1',
    authorName: 'Mara Lindqvist',
    authorEmail: 'mara@example.com',
    authorColor: '#58a6ff',
    authorColorLight: '#0b5cad',
    date: 1_700_000_000_000 + hours * HOUR,
    subject: `subject of ${id}`,
    message: '',
    refs: [],
    refKinds: {},
    isMerge: parents.length > 1,
    ...overrides,
  };
}

const local = (...refs: string[]) => ({
  refs,
  refKinds: Object.fromEntries(refs.map((ref) => [ref, 'local' as const])),
});

/** main: a1 - a2 - a3 - a4, topic: a1 - b1 - b2 (merged by a4), wip: a2 - c1 */
const history = (): Commit[] => [
  commit('c1', ['a2'], 7, local('wip')),
  commit('a4', ['a3', 'b2'], 6, { ...local('main'), subject: "Merge branch 'topic'" }),
  commit('a3', ['a2'], 5),
  commit('b2', ['b1'], 4),
  commit('a2', ['a1'], 3),
  commit('b1', ['a1'], 2),
  commit('a1', [], 1),
];

/** One long line, wider than the view. */
const line = (count: number, from = 0): Commit[] =>
  Array.from({ length: count }, (_, i) => {
    const index = from + count - 1 - i;
    return commit(
      `d${index}x`,
      index > from ? [`d${index - 1}x`] : [],
      index,
      index === from + count - 1 ? local('main') : {},
    );
  });

const SIZE = { width: 1000, height: 500 };

function setup(commits = history(), overrides: Partial<NetworkCanvasProps> = {}) {
  const calls = {
    onViewportChange: vi.fn<(viewport: Viewport) => void>(),
    onSizeChange: vi.fn(),
    onSelect: vi.fn(),
    onOpenDetails: vi.fn(),
    onHover: vi.fn(),
    onMenu: vi.fn(),
    onLoadMore: vi.fn(),
  };
  let viewport: Viewport = overrides.viewport ?? { x: 0, y: 0, k: 1 };
  let setProps: (props: Partial<NetworkCanvasProps>) => void = () => {};
  function Host() {
    const [view, setView] = useState(viewport);
    const [props, update] = useState<Partial<NetworkCanvasProps>>({ commits, ...overrides });
    setProps = (next) => update((old) => ({ ...old, ...next }));
    viewport = view;
    const shown = props.commits!;
    return (
      <NetworkCanvas
        headSha={shown[0]?.sha ?? null}
        currentBranch="main"
        selectedSha={null}
        compareA={null}
        compareB={null}
        hoveredSha={null}
        matches={null}
        activeMatch={null}
        reveal={null}
        forecasts={{}}
        dark
        palette={getGraphPalette(true)}
        showTags
        hasMore={false}
        loadingMore={false}
        highlightedAuthor={null}
        latestToken={0}
        {...calls}
        {...(props as { commits: Commit[] })}
        layout={props.layout ?? layoutOf(shown)}
        viewport={view}
        onViewportChange={(next) => {
          calls.onViewportChange(next);
          setView(next);
        }}
      />
    );
  }
  const view = render(<Host />);
  const canvas = view.container.querySelector('.canvas-viewport') as HTMLElement;
  const node = (id: string) => view.container.querySelector(`g[data-node="${sha(id)}"]`) as SVGGElement;
  return {
    ...view,
    ...calls,
    canvas,
    node,
    viewport: () => viewport,
    update: async (props: Partial<NetworkCanvasProps>) => {
      setProps(props);
      await settle();
    },
  };
}

const fit = () => fireEvent.click(screen.getByRole('button', { name: /fit/i }));

const layouts = new WeakMap<Commit[], ReturnType<typeof buildGraphLayout>>();
function layoutOf(commits: Commit[]) {
  let layout = layouts.get(commits);
  if (!layout) {
    layout = buildGraphLayout(commits, { layoutMode: 'branch' });
    layouts.set(commits, layout);
  }
  return layout;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: SIZE.width,
    bottom: SIZE.height,
    ...SIZE,
  } as DOMRect);
});

afterEach(() => vi.restoreAllMocks());

describe('NetworkCanvas view', () => {
  it('opens on the newest commits, and stays there when the pane is resized before the first move', async () => {
    const commits = line(80);
    const { viewport, onSizeChange } = setup(commits);
    await settle();
    const layout = layoutOf(commits);
    expect(onSizeChange).toHaveBeenLastCalledWith(SIZE);
    expect(viewport()).toEqual(latestViewport(layout, SIZE, commits[0].sha));
    const newestX = layout.maxX * viewport().k + viewport().x;
    expect(newestX).toBeGreaterThan(SIZE.width / 2);
    expect(newestX).toBeLessThan(SIZE.width);
    expect(viewport().k).toBeGreaterThanOrEqual(0.75);
  });

  it('keeps the position it is given when it is opened again', async () => {
    const commits = line(80);
    const { viewport, onViewportChange } = setup(commits, { viewport: { x: -900, y: 200, k: 1 } });
    await settle();
    expect(viewport().x).toBe(-900);
    expect(onViewportChange.mock.calls.every(([next]) => next.x === -900)).toBe(true);
  });

  it('pans with the plain wheel in both directions and zooms at the cursor with Ctrl', async () => {
    const { canvas, viewport } = setup(line(80), { viewport: { x: -900, y: 0, k: 1 } });
    await settle();
    const y = viewport().y;
    fireEvent.wheel(canvas, { deltaX: 30, deltaY: 0 });
    await settle();
    expect(viewport()).toEqual({ x: -930, y, k: 1 });

    // The graph fits vertically, so a vertical wheel would otherwise do nothing.
    fireEvent.wheel(canvas, { deltaX: 0, deltaY: 50 });
    await settle();
    expect(viewport().x).toBe(-980);

    const before = viewport();
    const world = (300 - before.x) / before.k;
    fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 300, clientY: 100 });
    await settle();
    expect(viewport().k).toBeGreaterThan(1.1);
    expect((300 - viewport().x) / viewport().k).toBeCloseTo(world, 6);
  });

  it('zooms with the plain wheel when chosen, and still moves sideways', async () => {
    const { canvas, viewport } = setup(line(80), { viewport: { x: -900, y: 0, k: 1 }, wheel: 'zoom' });
    await settle();
    const y = viewport().y;
    fireEvent.wheel(canvas, { deltaX: 30, deltaY: 4 });
    await settle();
    expect(viewport().x).toBe(-930);
    fireEvent.wheel(canvas, { deltaX: 0, deltaY: 50, shiftKey: true });
    await settle();
    expect(viewport()).toEqual({ x: -980, y: expect.closeTo(y, -1), k: 1 });
    const world = (300 - viewport().x) / viewport().k;
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 300, clientY: 100 });
    await settle();
    expect(viewport().k).toBeGreaterThan(1.1);
    expect((300 - viewport().x) / viewport().k).toBeCloseTo(world, 6);
  });

  it('adds up wheel events that arrive before the parent renders', () => {
    const { canvas, onViewportChange } = setup(line(80), { viewport: { x: -900, y: 0, k: 1 } });
    fireEvent.wheel(canvas, { deltaX: 10 });
    fireEvent.wheel(canvas, { deltaX: 10 });
    expect(onViewportChange.mock.lastCall![0].x).toBe(-920);
  });

  it('drags from anywhere, tolerates missing pointer capture, and does not select at the end', async () => {
    const { canvas, node, viewport, onSelect } = setup(line(80), { viewport: { x: -900, y: 0, k: 1 } });
    await settle();
    const target = node('d30x');
    canvas.setPointerCapture = () => {
      throw new Error('capture unavailable');
    };
    canvas.releasePointerCapture = canvas.setPointerCapture;
    fireEvent.pointerDown(target, { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerMove(target, { clientX: 102, clientY: 100 });
    expect(viewport().x).toBe(-900);
    fireEvent.pointerMove(target, { clientX: 160, clientY: 100 });
    fireEvent.pointerUp(target, { clientX: 160, clientY: 100 });
    fireEvent.click(target);
    await settle();
    expect(viewport().x).toBe(-840);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerDown(target, { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerUp(target, { clientX: 100, clientY: 100 });
    fireEvent.click(target);
    expect(onSelect).toHaveBeenCalledWith(sha('d30x'), false);
  });

  it('fits on request and goes back to the newest commits', async () => {
    const commits = line(200);
    const { viewport, update, getByText } = setup(commits);
    await settle();
    const layout = layoutOf(commits);
    fit();
    await settle();
    expect(viewport()).toEqual(fitViewport(layout, SIZE));
    expect(viewport().k).toBeLessThan(0.2);
    await update({ latestToken: 1 });
    expect(viewport()).toEqual(latestViewport(layout, SIZE, commits[0].sha));
    fireEvent.click(getByText('Fit'));
    await settle();
    expect(viewport()).toEqual(fitViewport(layout, SIZE));
  });

  it('holds its place when older commits are loaded', async () => {
    const recent = line(80, 100);
    const { canvas, viewport, update } = setup(recent);
    await settle();
    fireEvent.wheel(canvas, { deltaX: -900 });
    await settle();
    const screenX = (commits: Commit[]) => layoutOf(commits).nodes.get(sha('d150x'))!.x * viewport().k + viewport().x;
    const before = screenX(recent);
    const all = line(180);
    await update({ commits: all });
    expect(screenX(all)).toBeCloseTo(before, 6);
  });

  it('reveals a commit, and leaves the view alone when it is already visible', async () => {
    const commits = line(80);
    const { viewport, update } = setup(commits);
    await settle();
    const start = viewport();
    await update({ reveal: { sha: sha('d78x'), seq: 1, ifHidden: true } });
    expect(viewport()).toEqual(start);
    await update({ reveal: { sha: sha('d20x'), seq: 2, ifHidden: true } });
    expect(layoutOf(commits).nodes.get(sha('d20x'))!.x + viewport().x).toBeCloseTo(SIZE.width / 2);
    await update({ reveal: { sha: sha('unknown'), seq: 3, ifHidden: false } });
    expect(viewport().x).not.toBe(start.x);
  });
});

describe('NetworkCanvas drawing', () => {
  it('names commits for screen readers, marks HEAD, and offers one tab stop', async () => {
    const { container, node } = setup(history(), { headSha: sha('a4') });
    await settle();
    expect(node('a4').getAttribute('aria-label')).toMatch(
      /^Merge branch 'topic', Mara Lindqvist, .*2023.*, main, HEAD$/,
    );
    expect(node('a4').getAttribute('class')).toContain('is-head');
    const stops = container.querySelectorAll('g[data-node][tabindex="0"]');
    expect(Array.from(stops, (stop) => stop.getAttribute('data-node'))).toEqual([sha('a4')]);
  });

  it('draws horizontal labels, the current branch, merged branch names and conflict marks', async () => {
    const { container } = setup(history(), {
      graphStyle: 'metro',
      headSha: sha('a4'),
      forecasts: { wip: { status: 'conflict', files: ['src/a.ts'] }, main: { status: 'clean', files: [] } },
    });
    await settle();
    expect(container.innerHTML).not.toContain('rotate(');
    expect(container.querySelector('.canvas-chip.is-current text')?.textContent).toBe('main');
    expect(container.querySelector('.canvas-chip.is-inferred text')?.textContent).toBe('topic');
    expect(container.querySelectorAll('.canvas-chip-warning')).toHaveLength(1);
    const wip = container.querySelector('[data-ref="wip"]')!;
    expect(wip.querySelector('.canvas-chip-warning')).not.toBeNull();
    expect(wip.querySelector('title')?.textContent).toContain('src/a.ts');
  });

  it('shows HEAD itself when no branch is checked out', async () => {
    const { container } = setup(history(), { headSha: sha('a3'), currentBranch: null });
    await settle();
    expect(container.querySelector('.canvas-chip.is-current text')?.textContent).toBe('HEAD');
  });

  it('dims commits that do not match without moving anything', async () => {
    const { container, node, viewport, update } = setup();
    await settle();
    const before = viewport();
    const places = () => Array.from(container.querySelectorAll('g[data-node]'), (n) => n.getAttribute('transform'));
    const old = places();
    await update({ matches: new Set([sha('b1')]), activeMatch: sha('b1') });
    expect(node('b1').getAttribute('class')).not.toContain('is-dim');
    expect(node('b1').querySelector('.is-match')).not.toBeNull();
    expect(node('a2').getAttribute('class')).toContain('is-dim');
    expect(places()).toEqual(old);
    expect(viewport()).toEqual(before);
    await update({ matches: null, activeMatch: null, highlightedAuthor: 'someone-else' });
    expect(node('b1').getAttribute('class')).toContain('is-dim');
  });

  it('draws the whole history with few elements when zoomed out', async () => {
    const { container } = setup(line(600));
    await settle();
    fit();
    await settle();
    expect(container.querySelectorAll('g[data-node]').length).toBeLessThan(5);
    expect(container.querySelector('.is-dots')?.getAttribute('d')?.match(/M/g)).toHaveLength(600);
    expect(container.querySelector('.canvas-chip.is-current text')?.textContent).toBe('main');
  });

  it('keeps a branch name at the left edge while the branch runs past it', async () => {
    const { container } = setup(line(80), { viewport: { x: -900, y: 0, k: 1 } });
    await settle();
    const name = container.querySelector('.canvas-names .canvas-chip')!;
    expect(name.querySelector('text')?.textContent).toBe('main');
    expect(name.getAttribute('transform')).toMatch(/^translate\(6 /);
  });

  it('does not repeat a branch name while the label at its tip is in view', async () => {
    const { container } = setup(line(80));
    await settle();
    expect(container.querySelector('.canvas-chip.is-current')).not.toBeNull();
    expect(container.querySelector('.canvas-names .canvas-chip')).toBeNull();
  });

  it('marks pauses on the time axis', async () => {
    const commits = [commit('p3', ['p2'], 24 * 20, local('main')), commit('p2', ['p1'], 1), commit('p1', [], 0)];
    const { container } = setup(commits);
    await settle();
    expect(container.querySelector('.canvas-axis-gap')?.textContent).toBe('3 weeks');
    expect(container.querySelectorAll('.canvas-break')).toHaveLength(1);
    expect(container.querySelectorAll('.canvas-axis-date').length).toBeGreaterThan(0);
  });

  it('shows an empty state, and offers older commits only when there are some', async () => {
    const empty = setup([]);
    await settle();
    expect(empty.container.querySelector('.canvas-empty')?.textContent).toBe('No commits to show');
    expect(empty.queryByText('Load older commits')).toBeNull();
    expect(empty.onViewportChange).not.toHaveBeenCalled();
    empty.unmount();

    const more = setup(history(), { hasMore: true });
    fireEvent.click(more.getByText('Load older commits'));
    expect(more.onLoadMore).toHaveBeenCalledTimes(1);
    await more.update({ loadingMore: true });
    expect((more.getByText('Loading…') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('NetworkCanvas interaction', () => {
  it('reports hover once per commit and clears it', async () => {
    const { canvas, node, onHover, update } = setup();
    await settle();
    fireEvent.pointerMove(node('b1'));
    expect(onHover).toHaveBeenLastCalledWith(sha('b1'));
    await update({ hoveredSha: sha('b1') });
    onHover.mockClear();
    fireEvent.pointerMove(node('b1'));
    expect(onHover).not.toHaveBeenCalled();
    fireEvent.pointerLeave(canvas);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it('finds commits by position, so that zoomed out dots stay usable', async () => {
    const commits = line(600);
    const { canvas, viewport, onSelect } = setup(commits);
    await settle();
    fit();
    await settle();
    const node = layoutOf(commits).nodes.get(sha('d300x'))!;
    const { x, y, k } = viewport();
    fireEvent.click(canvas, { clientX: node.x * k + x, clientY: node.y * k + y + 3, ctrlKey: true });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][1]).toBe(true);
    onSelect.mockClear();
    fireEvent.click(canvas, { clientX: 500, clientY: 480 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('opens commit and ref menus with the pointer and the keyboard', async () => {
    const commits = history();
    const { container, canvas, node, onMenu, onOpenDetails } = setup(commits);
    await settle();
    fireEvent.contextMenu(node('a3'), { clientX: 5, clientY: 6 });
    expect(onMenu).toHaveBeenLastCalledWith({ type: 'commit', commit: commits[2] }, 5, 6);
    fireEvent.contextMenu(container.querySelector('.network-svg [data-ref="wip"]')!, { clientX: 7, clientY: 8 });
    expect(onMenu).toHaveBeenLastCalledWith(
      { type: 'ref', ref: { name: 'wip', kind: 'local', sha: sha('c1') }, commit: commits[0] },
      7,
      8,
    );
    onMenu.mockClear();
    fireEvent.contextMenu(canvas, { clientX: 990, clientY: 490 });
    expect(onMenu).not.toHaveBeenCalled();

    fireEvent.keyDown(node('a3'), { key: 'F10', shiftKey: true });
    fireEvent.contextMenu(node('a3'));
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenu.mock.calls[0][0]).toEqual({ type: 'commit', commit: commits[2] });

    fireEvent.dblClick(node('b1'));
    expect(onOpenDetails).toHaveBeenCalledWith(sha('b1'));
  });

  it('walks the graph with the keyboard', async () => {
    const { node, onSelect, onOpenDetails } = setup(history(), { headSha: sha('a4') });
    await settle();
    const press = async (id: string, key: string) => {
      onSelect.mockClear();
      fireEvent.keyDown(node(id), { key });
      await settle();
      return document.activeElement?.getAttribute('data-node');
    };
    expect(await press('a4', 'ArrowLeft')).toBe(sha('a3'));
    expect(onSelect).toHaveBeenCalledWith(sha('a3'), false);
    expect(await press('a3', 'ArrowLeft')).toBe(sha('a2'));
    // Two children: the one on the same rail wins.
    expect(await press('a2', 'ArrowRight')).toBe(sha('a3'));
    expect(await press('b1', 'ArrowUp')).toMatch(/^a/);
    expect(await press('a1', 'ArrowDown')).toMatch(/^[bc]/);
    expect(await press('a2', 'Home')).toBe(sha('a1'));
    expect(await press('a1', 'End')).toBe(sha('c1'));
    await press('c1', ' ');
    expect(onSelect).toHaveBeenCalledWith(sha('c1'), true);
    await press('c1', 'Enter');
    expect(onOpenDetails).toHaveBeenCalledWith(sha('c1'));
  });

  it('zooms with + - 0 and leaves every other key to the page', async () => {
    const { node, viewport } = setup(line(80));
    await settle();
    fireEvent.keyDown(node('d79x'), { key: '+' });
    await settle();
    expect(viewport().k).toBeCloseTo(1.25);
    fireEvent.keyDown(node('d79x'), { key: '-' });
    fireEvent.keyDown(node('d79x'), { key: '-' });
    await settle();
    expect(viewport().k).toBeCloseTo(0.8);
    fireEvent.keyDown(node('d79x'), { key: '0' });
    await settle();
    expect(viewport().k).toBeCloseTo(1);

    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    for (const init of [{ key: 'Escape' }, { key: '/' }, { key: 'f', ctrlKey: true }, { key: 'Tab' }, { key: 'F3' }]) {
      // fireEvent returns false once a handler has prevented the default action.
      expect(fireEvent.keyDown(node('d79x'), init)).toBe(true);
    }
    window.removeEventListener('keydown', seen);
    expect(seen).toHaveBeenCalledTimes(5);
  });
});

describe('viewport limits', () => {
  it('never loses the graph and allows a lower zoom for long histories', () => {
    const layout = layoutOf(line(600));
    // A graph that is a little too tall starts at the top, so the names below it are not cut off.
    expect(latestViewport({ ...layout, height: SIZE.height + 20 }, SIZE, null).y).toBeLessThanOrEqual(0);
    const far = clampViewport({ x: 1e9, y: -1e9, k: 1 }, layout, SIZE);
    expect(far.x).toBeLessThan(SIZE.width);
    expect(far.y + layout.height).toBeGreaterThan(0);
    expect(clampViewport({ x: 0, y: 0, k: 0 }, layout, SIZE).k).toBeCloseTo(fitViewport(layout, SIZE).k);
    expect(clampViewport({ x: 0, y: 0, k: 99 }, layout, SIZE).k).toBe(2.5);
  });
});
