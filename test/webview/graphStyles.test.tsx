// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import type { ComponentProps } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { buildGraphLayout, placeRefLabels } from '../../src/graphLayout';
import type { Commit, LineCounts } from '../../src/types';
import { SettingsPanel, type SettingsPanelProps } from '../../webview/components/SettingsPanel';
import { buildSvg } from '../../webview/export';
import {
  GRAPH_STYLES,
  backdrop,
  distantStreams,
  isGraphStyle,
  namesBelow,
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
const sizes = Object.fromEntries(commits.map((item, index) => [item.sha, [index * 30, index * 10] as LineCounts]));
const nothing = () => {};

function draw(
  id: GraphStyleId,
  k: number,
  layoutMode: 'branch' | 'author' = 'branch',
  props: Partial<ComponentProps<typeof NetworkCanvas>> = {},
) {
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
      latestToken={0}
      onViewportChange={nothing}
      onSizeChange={nothing}
      onSelect={nothing}
      onOpenDetails={nothing}
      onHover={nothing}
      onMenu={nothing}
      onLoadMore={nothing}
      {...props}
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
    for (const { more } of labels) if (more) expect(more.y + 6).toBeLessThanOrEqual(layout.height);
  });

  it('leaves room for upright names at every zoom that shows them, also in the picture', () => {
    const long = commits.map((item) =>
      item.sha === sha('a4') ? { ...item, refs: [`feature/${'long-'.repeat(12)}`] } : item,
    );
    const layout = styleLayout(buildGraphLayout(long, { layoutMode: 'branch', minSlotPx: 40 }), 'classic');
    for (const k of [1, 0.85, 0.75]) {
      for (const { chips } of placeUprightLabels(layout, { k })) {
        for (const { y, length } of chips) {
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y + length).toBeLessThanOrEqual(layout.height * k);
        }
      }
    }
  });

  it('keeps a short branch name, and the current branch even without room for it', () => {
    const named = (name: string) =>
      commits.map((item) =>
        item.sha === sha('b2') ? { ...item, refs: [name], refKinds: { [name]: 'local' as const } } : item,
      );
    const shown = (name: string, k = 1) => {
      const layout = styleLayout(buildGraphLayout(named(name), { layoutMode: 'branch', minSlotPx: 40 }), 'river');
      const labels = placeRefLabels(layout, { k, headSha: sha('b2'), currentBranch: name });
      return namesBelow(layout, labels, { k }).flatMap((label) => label.chips.filter((chip) => chip.current));
    };
    expect(shown('fix')).toMatchObject([{ text: 'fix' }]);
    expect(shown('w'.repeat(90), 0.5)).toHaveLength(1);
  });

  it('gives branch names in the picture no boxes where the canvas has none', () => {
    const rects = (id: GraphStyleId) =>
      Array.from(
        new DOMParser()
          .parseFromString(buildSvg(styleLayout(base, id), { graphStyle: id }), 'image/svg+xml')
          .querySelectorAll('title'),
      )
        .filter((title) => title.textContent === 'wip')
        .map((title) => title.nextElementSibling?.getAttribute('stroke'));
    expect(rects('metro')).toEqual(['none']);
    expect(rects('hearts')[0]).toMatch(/^#/);
  });

  it('lets a finished branch flow out of the main stream and back, with its name below', () => {
    const layout = styleLayout(base, 'river');
    const container = draw('river', 1);
    const topic = layout.nodes.get(sha('b2'))!;
    const main = layout.nodes.get(sha('a4'))!;
    const label = namesBelow(layout, placeRefLabels(layout, { k: 1 }), { k: 1 }).find(
      (item) => item.sha === topic.sha,
    )!;
    expect(topic.y).toBeGreaterThan(main.y);
    expect(label).toMatchObject({ inferred: true, chips: [{ name: 'topic' }] });
    expect(label.y).toBeGreaterThan(topic.y);

    const stops = container.querySelectorAll(`#river-${topic.sha} stop`);
    expect(stops).toHaveLength(4);
    expect(stops[0].getAttribute('stop-color')).toBe(main.railColor);
    expect(stops[1].getAttribute('stop-color')).toBe(topic.railColor);
    expect(container.querySelectorAll('.canvas-activity path').length).toBeGreaterThan(0);
    // Who made a commit has to be readable on every one of them, merges and HEAD included.
    const marks = Array.from(container.querySelectorAll('[data-node] .canvas-marks'), (node) => node.textContent);
    expect(marks).toHaveLength(commits.length);
    expect(marks.filter((text) => text === 'ML')).toHaveLength(commits.length - 1);
    expect(marks).not.toContain('');
  });

  it('says how many lines were added and deleted where the pointer is in the strip', () => {
    const onHover = vi.fn();
    const props = { onHover, hoveredSha: null as string | null };
    const view = draw('river', 1, 'branch', props);
    const strip = view.querySelector('.canvas-activity')!;
    const at = styleLayout(base, 'river').nodes.get(sha('a3'))!.x + 200;
    fireEvent.pointerMove(strip, { clientX: at + 3 });
    expect(onHover).toHaveBeenLastCalledWith(sha('a3'));
    cleanup();

    const hovered = draw('river', 1, 'branch', { onHover, hoveredSha: sha('a3') });
    const again = hovered.querySelector('.canvas-activity')!;
    fireEvent.pointerMove(again, { clientX: at });
    const tip = hovered.querySelector('.canvas-tip')!;
    expect(tip.textContent).toContain('+60 −20 lines');
    expect(tip.textContent).toContain('a3');
    expect(hovered.querySelector('.canvas-activity-mark')).not.toBeNull();
    // The merge has no bar of its own.
    fireEvent.pointerMove(again, { clientX: styleLayout(base, 'river').nodes.get(sha('a4'))!.x + 200 });
    expect(onHover).not.toHaveBeenCalledWith(sha('a4'));
    fireEvent.pointerLeave(again);
    expect(onHover).toHaveBeenLastCalledWith(null);
    expect(hovered.querySelector('.canvas-tip')).toBeNull();
  });

  it('keeps a branch on top of another one in the same stream, each with its color and name', () => {
    const history = [
      { ...commit('a2', ['a1', 'q1'], 40, ['main']), subject: "Merge branch 'upper'" },
      // Deleted after it was merged, while the one below it is still there.
      commit('q1', ['p2'], 30),
      commit('p2', ['p1'], 20, ['lower']),
      commit('p1', ['a1'], 10),
      commit('a1', [], 1),
    ];
    const layout = styleLayout(buildGraphLayout(history, { layoutMode: 'branch', minSlotPx: 40 }), 'river');
    const [lower, upper] = ['p2', 'q1'].map((name) => layout.nodes.get(sha(name))!);
    expect(lower.y).toBe(upper.y);
    expect(lower.railColor).not.toBe(upper.railColor);
    const names = namesBelow(layout, placeRefLabels(layout, { k: 1 }), { k: 1 });
    for (const [node, name] of [
      [lower, 'lower'],
      [upper, 'upper'],
    ] as const) {
      const label = names.find((item) => item.sha === node.sha)!;
      expect(label.chips[0].name).toBe(name);
      expect(label.y).toBeGreaterThan(node.y);
    }
    const scene = { id: 'river', layout, dark: true, headSha: null, sizes: null, ink: {} } as never;
    const water = backdrop(scene, 1, -Infinity, Infinity).filter(({ key }) => key.endsWith('-water'));
    expect(water).toHaveLength(2);
  });

  it.each(['classic', 'river'] as const)('%s keeps its shape at every zoom', (id) => {
    const spot = (container: Element, name: string) => {
      const at = container.querySelector(`[data-node="${sha(name)}"]`)!.getAttribute('transform')!;
      return at
        .match(/-?[\d.]+/g)!
        .slice(0, 2)
        .map(Number);
    };
    const layout = styleLayout(base, id);
    const [from, to] = [layout.nodes.get(sha('a1'))!, layout.nodes.get(sha('b2'))!];
    for (const k of [2, 1, 0.6, 0.4]) {
      const container = draw(id, k);
      const [[x0, y0], [x1, y1]] = [spot(container, 'a1'), spot(container, 'b2')];
      cleanup();
      // Commits stand on whole pixels, so each distance may be off by one.
      expect(Math.abs(x1 - x0 - (to.x - from.x) * k)).toBeLessThanOrEqual(1);
      expect(Math.abs(y1 - y0 - (to.y - from.y) * k)).toBeLessThanOrEqual(1);
    }
  });

  it('draws the same streams from far away', () => {
    const scene = { id: 'river', layout: styleLayout(base, 'river'), dark: true, headSha: null, sizes: null } as never;
    const topic = distantStreams(scene).find(({ nodes }) => nodes.some((node) => node.sha === sha('b2')))!;
    expect(topic.d.match(/C/g)).toHaveLength(2);
    expect(distantStreams({ ...(scene as object), id: 'classic' } as never)).toEqual([]);
  });

  it('never puts two branches of a river on the same place', () => {
    const history = [commit('t9', ['t8'], 90, ['main'])];
    for (let i = 8; i > 0; i -= 1) {
      history.push(commit(`t${i}`, i > 1 ? [`t${i - 1}`, `s${i}`] : [], i * 10));
      if (i > 1) history.push(commit(`s${i}`, [`t${Math.max(1, i - 3)}`], i * 10 - 5));
    }
    const layout = styleLayout(buildGraphLayout(history, { layoutMode: 'branch', minSlotPx: 40 }), 'river');
    const spans = topology(layout).branches.map(({ segment, nodes, parent, target }) => ({
      y: segment.y,
      x: [Math.min(nodes[0].x, parent?.x ?? Infinity), Math.max(nodes.at(-1)!.x, target?.x ?? 0)],
    }));
    expect(new Set(spans.map((span) => span.y)).size).toBeGreaterThan(2);
    const clash = spans.some((a, i) => spans.some((b, j) => i < j && a.y === b.y && overlaps(a.x, b.x)));
    expect(clash).toBe(false);
    for (const { y } of spans) expect(y).toBeLessThan(layout.height);
  });

  it('knows which branches are finished', () => {
    const merged = topology(base).branches.filter((branch) => branch.merged);
    expect(merged.map((branch) => branch.nodes.map((node) => node.sha))).toEqual([[sha('b1'), sha('b2')]]);
  });

  it('draws bigger commits bigger, and all alike until the sizes are known', () => {
    const layout = styleLayout(base, 'river');
    const radius = (id: string, known: Record<string, LineCounts> | null) => {
      const scene: StyleScene = { id: 'river', layout, dark: true, ink: PAGE_INK, headSha: null, sizes: known };
      return nodeArt(scene, layout.nodes.get(sha(id))!, 1).marks[0].attrs.r;
    };
    const known = { [sha('a1')]: [2, 0], [sha('a2')]: [100, 800] } as Record<string, LineCounts>;
    expect(radius('a2', known)).toBeGreaterThan(Number(radius('a1', known)));
    expect(radius('a2', null)).toBe(radius('a1', null));
  });
});

describe('SettingsPanel', () => {
  const makeProps = (): SettingsPanelProps => ({
    wheel: 'move',
    onWheelChange: vi.fn(),
    layoutMode: 'branch',
    onLayoutModeChange: vi.fn(),
    showTags: true,
    onShowTagsChange: vi.fn(),
    showMinimap: false,
    onShowMinimapChange: vi.fn(),
    theme: 'dracula',
    onThemeChange: vi.fn(),
    graphStyle: 'metro',
    onGraphStyleChange: vi.fn(),
    dark: true,
  });
  const radio = (name: string) => screen.getByRole('radio', { name });

  it('offers every theme and graph style in one place and marks the current ones', () => {
    const props = makeProps();
    render(<SettingsPanel {...props} />);
    for (const { label } of GRAPH_STYLES) expect(radio(label)).toBeTruthy();
    expect(within(screen.getByRole('radiogroup', { name: 'Theme' })).getAllByRole('radio')).toHaveLength(7);
    expect(radio('Dracula').getAttribute('aria-checked')).toBe('true');
    expect(radio('Metro map').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio('Cats'));
    expect(props.onGraphStyleChange).toHaveBeenCalledWith('cats');
    fireEvent.click(radio('VS Code'));
    expect(props.onThemeChange).toHaveBeenCalledWith('auto');
  });

  it('chooses with the arrow keys and can reach a group that does not hold the current choice', () => {
    const props = makeProps();
    render(<SettingsPanel {...props} />);
    radio('Metro map').focus();
    fireEvent.keyDown(radio('Metro map'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(radio('Circuit board'));
    expect(props.onGraphStyleChange).toHaveBeenCalledWith('circuit');
    const cute = within(screen.getByRole('radiogroup', { name: 'Cute graph styles' })).getAllByRole('radio');
    expect(cute.map((item) => item.tabIndex)).toEqual([0, ...cute.slice(1).map(() => -1)]);
  });

  it('switches the wheel, the grouping, tags and the minimap', () => {
    const props = makeProps();
    render(<SettingsPanel {...props} />);
    fireEvent.click(radio('Zooms'));
    expect(props.onWheelChange).toHaveBeenCalledWith('zoom');
    fireEvent.click(radio('Author'));
    expect(props.onLayoutModeChange).toHaveBeenCalledWith('author');
    fireEvent.click(screen.getByRole('switch', { name: 'Tags' }));
    expect(props.onShowTagsChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('switch', { name: 'Minimap' }));
    expect(props.onShowMinimapChange).toHaveBeenCalledWith(true);
  });
});
