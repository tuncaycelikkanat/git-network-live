// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { buildGraphLayout, verticalScale, type GraphLayout, type LayoutCommit } from '../../src/graphLayout';
import { Minimap } from '../../webview/components/Minimap';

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
      y: 600 / 2 - pointY * verticalScale(2),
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

  it('draws the graph once and only moves the frame while panning', () => {
    const calls: string[] = [];
    const context = new Proxy({} as Record<string, unknown>, {
      get: (_, name) => () => calls.push(String(name)),
      set: () => true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 400,
      height: 64,
    } as DOMRect);
    const graph = buildGraphLayout([
      layoutCommit({ sha: '2'.repeat(40), parents: ['1'.repeat(40)], date: 2_000 }),
      layoutCommit({ sha: '1'.repeat(40), date: 1_000 }),
    ]);
    const props = { layout: graph, viewSize: { width: 200, height: 100 }, onViewportChange: vi.fn() };
    const { container, rerender } = render(<Minimap {...props} viewport={{ x: 0, y: 0, k: 1 }} />);
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(calls.filter((name) => name === 'stroke')).toHaveLength(1);
        expect(calls.filter((name) => name === 'fillRect')).toHaveLength(2);
        const drawn = calls.length;
        const frame = container.querySelector('rect')!;
        const before = frame.getAttribute('x');
        rerender(<Minimap {...props} viewport={{ x: -50, y: 0, k: 1 }} />);
        expect(frame.getAttribute('x')).not.toBe(before);
        setTimeout(() => {
          expect(calls).toHaveLength(drawn);
          vi.restoreAllMocks();
          resolve();
        }, 30);
      }, 60);
    });
  });
});
