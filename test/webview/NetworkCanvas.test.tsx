// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { buildGraphLayout } from '../../src/graphLayout';
import type { GraphLayout, LayoutCommit } from '../../src/graphLayout';
import { NetworkCanvas } from '../../webview/NetworkCanvas';

const layoutCommit = (overrides: Partial<LayoutCommit> = {}): LayoutCommit => ({
  sha: '1111111111111111111111111111111111111111',
  parents: [],
  authorKey: 'author-1',
  authorName: 'Tuncay',
  authorColor: '#58a6ff',
  authorColorLight: '#1f6feb',
  date: 1_700_000_000_000,
  subject: 'initial',
  refs: [],
  ...overrides,
});

const renderCanvas = (layout: GraphLayout, overrides: Partial<Parameters<typeof NetworkCanvas>[0]> = {}) => {
  const onViewportChange = vi.fn();
  const onSizeChange = vi.fn();
  const props = {
    layout,
    viewport: { x: 0, y: 0, k: 1 },
    onViewportChange,
    selectedSha: null,
    compareA: null,
    compareB: null,
    onHover: vi.fn(),
    onSelect: vi.fn(),
    onContextMenu: vi.fn(),
    hasMore: true,
    loadingMore: false,
    onLoadMore: vi.fn(),
    onSizeChange,
    focusToken: 0,
    fitToken: 0,
    fullscreen: false,
    ...overrides,
  };
  const view = render(<NetworkCanvas {...props} />);
  return { ...view, onViewportChange, onSizeChange, props };
};

describe('NetworkCanvas interactions', () => {
  it('drags the viewport, tolerates missing pointer capture and stops on release', () => {
    const graph = buildGraphLayout([layoutCommit()]);
    const { container, onViewportChange } = renderCanvas(graph);
    const viewport = container.querySelector('.canvas-viewport') as HTMLElement;

    vi.spyOn(viewport, 'setPointerCapture').mockImplementation(() => {
      throw new Error('capture unavailable');
    });
    vi.spyOn(viewport, 'releasePointerCapture').mockImplementation(() => {
      throw new Error('release unavailable');
    });

    fireEvent.pointerDown(viewport, { clientX: 10, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 40, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 60, clientY: 70, pointerId: 1 });
    // Small graphs that fit in the viewport stay centered instead of drifting into empty space.
    expect(onViewportChange).toHaveBeenLastCalledWith({
      x: (900 - graph.width) / 2,
      y: (600 - graph.height) / 2,
      k: 1,
    });

    // Dragging infinitely far is strictly clamped within the graph bounds.
    fireEvent.pointerMove(viewport, { clientX: 99999, clientY: -99999, pointerId: 1 });
    const clamped = onViewportChange.mock.calls.at(-1)![0];
    expect(clamped.x).toBe((900 - graph.width) / 2);
    expect(clamped.y).toBe((600 - graph.height) / 2);

    fireEvent.pointerUp(viewport, { clientX: 60, clientY: 70, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(onViewportChange).toHaveBeenCalledTimes(3);
  });

  it('renders initials with a light fill on the dark node', () => {
    const graph = buildGraphLayout([layoutCommit()]);
    const { container } = renderCanvas(graph);
    const text = container.querySelector('text');
    expect(text?.getAttribute('fill')).toBe('#f0f6fc');
  });

  it('zooms around the pointer directly with the mouse wheel', () => {
    const graph = buildGraphLayout([layoutCommit()]);
    const { container, onViewportChange } = renderCanvas(graph, {
      viewport: { x: 100, y: 200, k: 2 },
    });
    const viewport = container.querySelector('.canvas-viewport') as HTMLElement;

    fireEvent.wheel(viewport, { deltaY: -200, clientX: 300, clientY: 400 });
    const factor = Math.exp(200 * 0.0015);
    const k = 2 * factor;
    const worldX = (300 - 100) / 2;
    const expectedX = 300 - worldX * k;
    const expectedY = (600 - graph.height * k) / 2;
    expect(onViewportChange).toHaveBeenLastCalledWith({
      x: expectedX,
      y: expectedY,
      k,
    });
  });

  it('provides zoom in, zoom out and fit controls', () => {
    const graph = buildGraphLayout([layoutCommit()]);
    const { container, onViewportChange } = renderCanvas(graph, {
      viewport: { x: 100, y: 200, k: 1 },
    });

    fireEvent.click(container.querySelector('[aria-label="Zoom in"]') as HTMLButtonElement);
    expect(onViewportChange).toHaveBeenLastCalledWith(expect.objectContaining({ k: 1.25 }));

    onViewportChange.mockClear();
    fireEvent.click(container.querySelector('[aria-label="Zoom out"]') as HTMLButtonElement);
    expect(onViewportChange).toHaveBeenLastCalledWith(expect.objectContaining({ k: 0.8 }));

    onViewportChange.mockClear();
    const fit = Array.from(container.querySelectorAll('.canvas-tools button')).find(
      (button) => button.textContent?.trim() === 'Fit',
    ) as HTMLButtonElement;
    fireEvent.click(fit);
    const last = onViewportChange.mock.calls.at(-1)![0];
    expect(last.k).toBeGreaterThan(1);
    expect(last.x).toBe((900 - graph.width * last.k) / 2);
  });

  it('focuses the latest commit when the focus token changes', async () => {
    const graph = buildGraphLayout([
      layoutCommit({ sha: '1111111111111111111111111111111111111111', date: 1_000 }),
      layoutCommit({
        sha: '2222222222222222222222222222222222222222',
        parents: ['1111111111111111111111111111111111111111'],
        date: 2_000,
        authorKey: 'author-2',
        authorName: 'Mehmet',
      }),
    ]);
    const { rerender, onViewportChange } = renderCanvas(graph);

    rerender(
      <NetworkCanvas
        layout={graph}
        viewport={{ x: 0, y: 0, k: 1 }}
        onViewportChange={onViewportChange}
        selectedSha={null}
        compareA={null}
        compareB={null}
        onHover={vi.fn()}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
        hasMore={false}
        loadingMore={false}
        onLoadMore={vi.fn()}
        onSizeChange={vi.fn()}
        focusToken={1}
        fitToken={0}
        fullscreen={false}
      />,
    );

    await waitFor(() => expect(onViewportChange).toHaveBeenLastCalledWith(expect.objectContaining({ k: 1 })));
    const last = onViewportChange.mock.calls.at(-1)![0];
    expect(last.x).toBe((900 - graph.width) / 2);
    expect(last.y).toBe((600 - graph.height) / 2);
  });

  it('reports hover and clears it when the pointer leaves a node', () => {
    const graph = buildGraphLayout([layoutCommit({ sha: '1111111111111111111111111111111111111111' })]);
    const { container, props } = renderCanvas(graph);
    const node = container.querySelector('[data-node]')!;

    fireEvent.mouseOver(node, { clientX: 5, clientY: 6 });
    expect(props.onHover).toHaveBeenLastCalledWith('1111111111111111111111111111111111111111', 5, 6);
    fireEvent.mouseOut(node);
    expect(props.onHover).toHaveBeenLastCalledWith(null, 0, 0);
  });

  it('shows ref badges, truncation and an overflow count', () => {
    const graph = buildGraphLayout([
      layoutCommit({
        refs: ['feature/very-long-branch-name-exceeding-limit', 'main', 'develop', 'tag/one', 'tag/two'],
      }),
    ]);
    const { container } = renderCanvas(graph);
    expect(container.textContent).toContain('feature/very-long-branch-na…');
    expect(container.textContent).toContain('+3');
    expect(container.querySelectorAll('[data-node]')).toHaveLength(1);
  });

  it('filters edges with missing endpoints and tolerates pointerup without a drag', () => {
    const graph = buildGraphLayout([
      layoutCommit({ sha: '1111111111111111111111111111111111111111' }),
      layoutCommit({
        sha: '2222222222222222222222222222222222222222',
        parents: ['1111111111111111111111111111111111111111'],
        date: 1_700_000_001_000,
      }),
    ]);
    graph.edges.push({
      from: 'ffffffffffffffffffffffffffffffffffffffff',
      to: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      path: 'M 0 0 L 0 1',
      color: '#ffffff',
      colorLight: '#24292f',
      kind: 'straight',
    });

    const { container, onViewportChange } = renderCanvas(graph);
    const node = container.querySelector('[data-node]')!;
    const viewport = container.querySelector('.canvas-viewport') as HTMLElement;

    fireEvent.pointerDown(node, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(viewport, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it('renders the empty state and hides the floating load-more pill when fully loaded', () => {
    const graph = buildGraphLayout([]);
    const { container, onViewportChange } = renderCanvas(graph, {
      hasMore: false,
    });
    expect(container.querySelector('.canvas-empty')?.textContent).toContain('No commits to display');
    expect(container.querySelector('.canvas-footer')).toBeNull();
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it('keeps long edges visible via AABB culling when both endpoints are offscreen', () => {
    const c1 = layoutCommit({ sha: '1'.repeat(40), date: 1_000 });
    const c2 = layoutCommit({ sha: '2'.repeat(40), parents: [c1.sha], date: 2_000 });
    const graph = buildGraphLayout([c2, c1]);
    // Stretch c1 far left and c2 far right of the [0..900] viewport
    graph.nodes.get(c1.sha)!.x = -1200;
    graph.nodes.get(c2.sha)!.x = 2400;
    graph.edges[0].path = 'M -1190 32 L 2390 32';

    const { container } = renderCanvas(graph, { viewport: { x: 0, y: 0, k: 1 } });
    expect(container.querySelectorAll('[data-node]')).toHaveLength(0);
    expect(container.querySelectorAll('path[marker-end]')).toHaveLength(1);
  });
});
