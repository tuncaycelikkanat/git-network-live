// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { buildGraphLayout } from '../../src/graphLayout';
import type { Commit } from '../../src/types';
import { StylePicker } from '../../webview/components/StylePicker';
import { buildSvg } from '../../webview/export';
import {
  GRAPH_STYLES,
  isGraphStyle,
  nodeArt,
  PAGE_INK,
  placeUprightLabels,
  styleLayout,
  topology,
  type GraphStyleId,
  type StyleScene,
} from '../../webview/graphStyles';
import { NetworkCanvas } from '../../webview/NetworkCanvas';
import { getGraphPalette } from '../../webview/theme';

const HOUR = 3_600_000;
const sha = (id: string) => id.padEnd(40, '0');
const hostile = '"><script>alert(1)</script>';

function commit(id: string, parents: string[], hours: number, refs: string[] = []): Commit {
  return {
    sha: sha(id),
    parents: parents.map(sha),
    authorKey: 'mara',
    authorName: id === 'b1' ? hostile : 'Mara Lindqvist',
    authorEmail: 'mara@example.com',
    authorColor: '#58a6ff',
    authorColorLight: '#0b5cad',
    date: 1_700_000_000_000 + hours * HOUR,
    subject: id === 'a4' ? "Merge branch 'topic'" : `${hostile} ${id}`,
    message: '',
    refs,
    refKinds: Object.fromEntries(refs.map((ref) => [ref, 'local' as const])),
    isMerge: parents.length > 1,
  };
}

/** main: a1 - a2 - a3 - a4, topic: a1 - b1 - b2 (merged by a4), wip: a2 - c1 */
const commits = [
  commit('c1', ['a2'], 7, ['wip', 'second', 'third']),
  commit('a4', ['a3', 'b2'], 6, ['main']),
  commit('a3', ['a2'], 5),
  commit('b2', ['b1'], 4),
  commit('a2', ['a1'], 3),
  commit('b1', ['a1'], 2),
  commit('a1', [], 1),
];
const base = buildGraphLayout(commits, { layoutMode: 'branch', minSlotPx: 40 });
const ids = GRAPH_STYLES.map((style) => style.id);
const sizes = Object.fromEntries(commits.map((item, index) => [item.sha, index * 40]));
const nothing = () => {};

function draw(id: GraphStyleId, k: number, layoutMode: 'branch' | 'author' = 'branch') {
  const plain = layoutMode === 'branch' ? base : buildGraphLayout(commits, { layoutMode, minSlotPx: 40 });
  return render(
    <NetworkCanvas
      commits={commits}
      layout={styleLayout(plain, id)}
      viewport={{ x: 200, y: 100, k }}
      graphStyle={id}
      sizes={sizes}
      headSha={sha('a4')}
      currentBranch="main"
      selectedSha={sha('a3')}
      compareA={null}
      compareB={null}
      hoveredSha={null}
      matches={null}
      activeMatch={null}
      highlightedAuthor={null}
      forecasts={{}}
      dark
      palette={getGraphPalette(true)}
      showTags
      hasMore={false}
      loadingMore={false}
      reveal={null}
      fitToken={0}
      latestToken={0}
      onViewportChange={nothing}
      onSizeChange={nothing}
      onSelect={nothing}
      onOpenDetails={nothing}
      onHover={nothing}
      onMenu={nothing}
      onLoadMore={nothing}
    />,
  ).container;
}

const overlaps = (a: number[], b: number[]) => a[0] < b[1] && b[0] < a[1];

describe('graph styles', () => {
  it('has unique ids and accepts nothing else', () => {
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(isGraphStyle)).toBe(true);
    expect(['', 'constructor', null, 3].some(isGraphStyle)).toBe(false);
  });

  it.each(ids)('%s keeps every commit, ref and connection usable at any zoom', (id) => {
    for (const mode of ['branch', 'author'] as const) {
      for (const k of [1.2, 1, 0.6, 0.4]) {
        const container = draw(id, k, mode);
        expect(container.querySelectorAll('[data-node]')).toHaveLength(commits.length);
        expect(container.querySelector('[data-ref="main"]')).not.toBeNull();
        expect(container.querySelectorAll('.canvas-ring.is-selected')).toHaveLength(1);
        expect(container.innerHTML).not.toMatch(/NaN|undefined|Infinity/);
      }
    }
  });

  it.each(ids)('%s exports a well-formed picture without markup from the repository', (id) => {
    const layout = styleLayout(base, id);
    for (const dark of [true, false]) {
      for (const zoom of [1, 0.5, 0.2]) {
        const svg = buildSvg(layout, { graphStyle: id, dark, zoom, headSha: sha('a4'), currentBranch: 'main', sizes });
        expect(svg).not.toMatch(/NaN|undefined|Infinity|var\(|<script/);
        const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
        expect(parsed.querySelector('parsererror')).toBeNull();
      }
    }
  });

  it.each(ids)('%s spreads the layout without changing it', (id) => {
    const before = JSON.stringify([...base.nodes.values()]);
    const layout = styleLayout(base, id);
    expect(JSON.stringify([...base.nodes.values()])).toBe(before);
    expect(layout.edges).toHaveLength(base.edges.length);
    for (const node of layout.nodes.values()) {
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeLessThanOrEqual(layout.height);
      expect(topology(layout).branchOf.has(node.sha)).toBe(true);
    }
  });

  it('draws the classic look with arrows and upright names that fit the graph', () => {
    const layout = styleLayout(base, 'classic');
    const container = draw('classic', 1);
    expect(container.querySelectorAll('.canvas-backdrop path').length).toBeGreaterThan(0);
    expect(container.querySelector('.canvas-chip.is-upright.is-current')?.textContent).toContain('main');
    expect(container.innerHTML).toContain('rotate(90)');

    const labels = placeUprightLabels(layout, { k: 1 });
    const boxes = labels.flatMap((label) =>
      label.chips.map((chip) => ({ x: [chip.x - 8, chip.x + 8], y: [chip.y, chip.y + chip.length] })),
    );
    for (const box of boxes) {
      expect(box.y[0]).toBeGreaterThanOrEqual(0);
      expect(box.y[1]).toBeLessThanOrEqual(layout.height);
    }
    const clash = boxes.some((a, i) => boxes.some((b, j) => i < j && overlaps(a.x, b.x) && overlaps(a.y, b.y)));
    expect(clash).toBe(false);
    expect(labels.find((label) => label.sha === sha('c1'))?.hidden).toHaveLength(1);
  });

  it('knows which branches are finished', () => {
    const merged = topology(base).branches.filter((branch) => branch.merged);
    expect(merged.map((branch) => branch.nodes.map((node) => node.sha))).toEqual([[sha('b1'), sha('b2')]]);
  });

  it('draws bigger commits bigger, and all alike until the sizes are known', () => {
    const layout = styleLayout(base, 'sized');
    const radius = (id: string, known: Record<string, number> | null) => {
      const scene: StyleScene = { id: 'sized', layout, dark: true, ink: PAGE_INK, headSha: null, sizes: known };
      return nodeArt(scene, layout.nodes.get(sha(id))!, 1).marks[1].attrs.r;
    };
    const known = { [sha('a1')]: 2, [sha('a2')]: 900 };
    expect(radius('a2', known)).toBeGreaterThan(Number(radius('a1', known)));
    expect(radius('a2', null)).toBe(radius('a1', null));
  });
});

describe('StylePicker', () => {
  it('offers every style, starts at the current one and stays open while trying them', () => {
    const onChange = vi.fn();
    render(<StylePicker value="metro" dark onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Graph style' }));
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(GRAPH_STYLES.map((style) => expect.stringContaining(style.label))),
    );
    const metro = screen.getByRole('menuitemradio', { name: 'Metro map' });
    expect(metro.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(metro);
    fireEvent.keyDown(metro, { key: 'ArrowRight' });
    expect(document.activeElement?.textContent).toContain('Circuit board');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cats' }));
    expect(onChange).toHaveBeenCalledWith('cats');
    expect(screen.getByRole('menu')).toBeTruthy();
  });
});
