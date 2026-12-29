/** The looks of the network. A style changes how the layout is drawn, never which commits it holds or how they connect. */
import {
  BRANCH_COLORS_DARK,
  chipsFor,
  estimateTextWidth,
  fitText,
  nodeRadius,
  OVERVIEW_ZOOM,
  roundedPath,
  verticalScale,
  type GraphLayout,
  type LabelOptions,
  type LayoutEdge,
  type LayoutNode,
  type LayoutSegment,
  type RefChip,
} from '../src/graphLayout';
import { initials } from './utils';

export const GRAPH_STYLES = [
  { id: 'classic', label: 'Classic', group: 'Standard' },
  { id: 'rings', label: 'Rings', group: 'Standard' },
  { id: 'curves', label: 'Curves', group: 'Standard' },
  { id: 'metro', label: 'Metro map', group: 'Standard' },
  { id: 'circuit', label: 'Circuit board', group: 'Standard' },
  { id: 'thin', label: 'Thin lines', group: 'Standard' },
  { id: 'mono', label: 'Single color', group: 'Standard' },
  { id: 'terminal', label: 'Terminal', group: 'Standard' },
  { id: 'bars', label: 'Branch bars', group: 'Informative' },
  { id: 'spine', label: 'Spine', group: 'Informative' },
  { id: 'trail', label: 'Path to HEAD', group: 'Informative' },
  { id: 'people', label: 'People', group: 'Informative' },
  { id: 'cards', label: 'Message cards', group: 'Informative' },
  { id: 'sized', label: 'Sized dots', group: 'Informative' },
  { id: 'heat', label: 'Heat blocks', group: 'Informative' },
  { id: 'flow', label: 'Flow', group: 'Informative' },
  { id: 'hearts', label: 'Hearts', group: 'Cute' },
  { id: 'cats', label: 'Cats', group: 'Cute' },
  { id: 'bunnies', label: 'Bunnies', group: 'Cute' },
  { id: 'bears', label: 'Bears', group: 'Cute' },
  { id: 'paws', label: 'Paws', group: 'Cute' },
  { id: 'flowers', label: 'Flowers', group: 'Cute' },
] as const;

export type GraphStyleId = (typeof GRAPH_STYLES)[number]['id'];
export const DEFAULT_GRAPH_STYLE: GraphStyleId = 'classic';

export const isGraphStyle = (value: unknown): value is GraphStyleId => GRAPH_STYLES.some((style) => style.id === value);

interface StyleSpec {
  route: 'round' | 'cut' | 'curve' | 'square';
  /** Width in pixels of a branch, and of the connectors between branches. */
  line: number;
  link: number;
  /** Extra room between commits and between rails. */
  stretch?: [number, number];
  /** Names are turned by 90 degrees and hang from their commit. */
  upright?: boolean;
  /** Labels sit above their commit, never beside it. */
  above?: boolean;
  /** Half the height of a commit, when it is taller than the usual dot. */
  halfHeight?: number;
  mono?: boolean;
  arrows?: boolean;
  /** Needs the number of changed lines of every commit. */
  sizes?: boolean;
  dash?: string;
}

const CUTE: StyleSpec = { route: 'curve', line: 3, link: 2.5, stretch: [1, 1.15] };

const SPECS: Record<GraphStyleId, StyleSpec> = {
  classic: { route: 'round', line: 2, link: 1.75, stretch: [1, 1.4], upright: true, arrows: true },
  rings: { route: 'round', line: 2, link: 1.5 },
  curves: { route: 'curve', line: 2.25, link: 2.25 },
  metro: { route: 'cut', line: 7, link: 7, stretch: [1, 1.2] },
  circuit: { route: 'cut', line: 2.5, link: 2.5, stretch: [1, 1.1], mono: true },
  thin: { route: 'round', line: 1.25, link: 1.25 },
  mono: { route: 'round', line: 1.5, link: 1.5 },
  terminal: { route: 'square', line: 1.25, link: 1.25, mono: true },
  bars: { route: 'round', line: 1.5, link: 1.5, stretch: [1, 1.1] },
  spine: { route: 'curve', line: 4, link: 2.5, stretch: [1, 1.15] },
  trail: { route: 'round', line: 1.5, link: 1.5 },
  people: { route: 'round', line: 2, link: 2, stretch: [1, 1.15] },
  cards: { route: 'round', line: 2.5, link: 2, stretch: [2.6, 1.7], above: true, halfHeight: 18 },
  sized: { route: 'round', line: 1.75, link: 1.75, stretch: [1, 1.15], sizes: true },
  heat: { route: 'cut', line: 1.5, link: 1.5, stretch: [1, 1.15], sizes: true },
  flow: { route: 'curve', line: 8, link: 8, stretch: [1, 1.4], sizes: true },
  hearts: CUTE,
  cats: CUTE,
  bunnies: { ...CUTE, stretch: [1, 1.25], halfHeight: 17 },
  bears: CUTE,
  paws: { ...CUTE, line: 3.5, link: 3.5, dash: '0.1 7' },
  flowers: CUTE,
};

export const styleSpec = (id: GraphStyleId): StyleSpec => SPECS[id];
export const isCute = (id: GraphStyleId) => GRAPH_STYLES.some((style) => style.id === id && style.group === 'Cute');
/** Styles with room between their marks draw names as plain text instead of boxes. */
export const labelClass = (id: GraphStyleId) =>
  isCute(id) ? 'has-pills' : id === 'classic' || id === 'rings' ? '' : 'has-plain-names';

const PASTEL_DARK = ['#ffd6e7', '#8ecbff', '#9be3b8', '#cdb2ff', '#ffd48a', '#ff9ecb', '#8fe3e0', '#ffa7a0'];
const PASTEL_LIGHT = ['#b03a6b', '#2f7fbf', '#2b8a59', '#8357c5', '#a86a10', '#cf3b85', '#1b8585', '#cc4a42'];

/* ---------- layout ---------- */

type Colored = { color: string; colorLight: string };

/** The same graph with the spacing and the branch colors that a style asks for. */
export function styleLayout(
  layout: GraphLayout,
  id: GraphStyleId,
  {
    showTags = true,
    labels = true,
    measure,
  }: { showTags?: boolean; labels?: boolean; measure?: (text: string) => number } = {},
): GraphLayout {
  const spec = SPECS[id];
  const [sx, sy] = spec.stretch ?? [1, 1];
  const cute = isCute(id);
  if (sx === 1 && sy === 1 && !cute && spec.route === 'round') return layout;

  const recolor = <T extends Colored>(item: T): T => {
    const index = cute ? BRANCH_COLORS_DARK.indexOf(item.color) : -1;
    return index < 0 ? item : { ...item, color: PASTEL_DARK[index], colorLight: PASTEL_LIGHT[index] };
  };
  // A curve leaves its branch point sideways, right where the name of the branch would begin.
  const startsOnCurve = topology(layout).branches.map((branch) => spec.route === 'curve' && Boolean(branch.parent));
  const place = (top: number, bottom: number): GraphLayout => {
    const y = (value: number) => value * sy + top;
    const nodes = new Map<string, LayoutNode>();
    for (const node of layout.nodes.values()) {
      const rail = recolor({ color: node.railColor, colorLight: node.railColorLight });
      nodes.set(node.sha, {
        ...node,
        x: node.x * sx,
        y: y(node.y),
        railColor: rail.color,
        railColorLight: rail.colorLight,
      });
    }
    return {
      ...layout,
      nodes,
      lanes: layout.lanes.map((lane) => ({
        ...lane,
        ...(lane.yStart === undefined ? {} : { yStart: y(lane.yStart) }),
        ...(lane.height === undefined ? {} : { height: lane.height * sy }),
      })),
      rails: layout.rails.map((rail) => ({ ...recolor(rail), y: y(rail.y) })),
      edges: layout.edges.map((edge) => {
        const points = edge.points.map((value, index) => (index % 2 === 0 ? value * sx : y(value)));
        const from = nodes.get(edge.from)!;
        const to = nodes.get(edge.to)!;
        return { ...recolor(edge), points, path: route(spec.route, edge.kind, points, from, to) };
      }),
      segments: layout.segments.map((segment, index) => ({
        ...recolor(segment),
        y: y(segment.y),
        minX: segment.minX * sx + (startsOnCurve[index] ? 26 : 0),
        maxX: segment.maxX * sx,
      })),
      gaps: layout.gaps.map((gap) => ({ ...gap, minX: gap.minX * sx, maxX: gap.maxX * sx })),
      stubs: layout.stubs.map((stub) => ({ ...recolor(stub), x: stub.x * sx, y: y(stub.y) })),
      width: layout.width * sx,
      height: layout.height * sy + top + bottom,
      laneHeight: layout.laneHeight * sy,
      minX: layout.minX * sx,
      maxX: layout.maxX * sx,
    };
  };

  const placed = place(0, 0);
  if (!spec.upright || !labels || layout.nodes.size === 0) return placed;
  // Names that hang out of the graph need room, or they could not be scrolled into view.
  let top = 0;
  let bottom = 0;
  for (const label of placeUprightLabels(placed, { k: 1, showTags, measure })) {
    for (const { y, length } of label.chips) {
      top = Math.max(top, 6 - y);
      bottom = Math.max(bottom, y + length + 6 - placed.height);
    }
  }
  return place(Math.ceil(top), Math.ceil(bottom));
}

function cutPath(points: number[], size: number): string {
  let d = `M ${points[0]} ${points[1]}`;
  for (let i = 2; i < points.length - 2; i += 2) {
    const [ax, ay, bx, by, cx, cy] = points.slice(i - 2, i + 4);
    const before = Math.hypot(bx - ax, by - ay) || 1;
    const after = Math.hypot(cx - bx, cy - by) || 1;
    const r = Math.min(size, before / 2, after / 2);
    d += ` L ${bx - ((bx - ax) / before) * r} ${by - ((by - ay) / before) * r}`;
    d += ` L ${bx + ((cx - bx) / after) * r} ${by + ((cy - by) / after) * r}`;
  }
  return `${d} L ${points[points.length - 2]} ${points[points.length - 1]}`;
}

function route(
  shape: StyleSpec['route'],
  kind: LayoutEdge['kind'],
  points: number[],
  from: LayoutNode,
  to: LayoutNode,
): string {
  if (shape === 'round') return roundedPath(points);
  if (shape === 'cut') return cutPath(points, 9);
  if (shape === 'square') return cutPath(points, 0);
  // Three corners is the plain route. A longer one avoids other commits, so it keeps its shape.
  if (kind === 'straight' || points.length !== 6) return roundedPath(points, 14);
  const reach = Math.min(40, to.x - from.x);
  const bend = (x: number) => `C ${x + reach / 2} ${from.y} ${x + reach / 2} ${to.y} ${x + reach} ${to.y}`;
  return kind === 'fork'
    ? `M ${from.x} ${from.y} ${bend(from.x)} L ${to.x} ${to.y}`
    : `M ${from.x} ${from.y} L ${to.x - reach} ${from.y} ${bend(to.x - reach)}`;
}

/* ---------- branches ---------- */

export interface Branch {
  segment: LayoutSegment;
  /** Oldest first. */
  nodes: LayoutNode[];
  parent?: LayoutNode;
  target?: LayoutNode;
  /** A finished side branch: it starts and ends on another branch. */
  merged: boolean;
}

interface Topology {
  branchOf: Map<string, Branch>;
  branches: Branch[];
  /** First parent of every commit that has one here. */
  parentOf: Map<string, string>;
  /** Commits where branches meet. */
  junctions: Set<string>;
  /** Distance to the next commit on the same rail. */
  roomAfter: Map<string, number>;
}

const topologies = new WeakMap<GraphLayout, Topology>();

export function topology(layout: GraphLayout): Topology {
  const cached = topologies.get(layout);
  if (cached) return cached;
  const result: Topology = {
    branchOf: new Map(),
    branches: layout.segments.map((segment) => ({ segment, nodes: [], merged: false })),
    parentOf: new Map(),
    junctions: new Set(),
    roomAfter: new Map(),
  };
  const byRow = new Map<number, Branch[]>();
  for (const branch of result.branches) {
    const row = byRow.get(branch.segment.y);
    if (row) row.push(branch);
    else byRow.set(branch.segment.y, [branch]);
  }
  for (const row of byRow.values()) row.sort((a, b) => a.segment.minX - b.segment.minX);
  const lastOnRow = new Map<number, LayoutNode>();
  for (const node of Array.from(layout.nodes.values()).sort((a, b) => a.x - b.x)) {
    const before = lastOnRow.get(node.y);
    if (before) result.roomAfter.set(before.sha, node.x - before.x);
    lastOnRow.set(node.y, node);
    // The last branch that starts at or before the commit, because a rail is reused over time.
    const branch = byRow
      .get(node.y)
      ?.filter(({ segment }) => segment.minX <= node.x && node.x <= segment.maxX)
      .at(-1);
    if (!branch) continue;
    branch.nodes.push(node);
    result.branchOf.set(node.sha, branch);
  }
  const exits = new Map<Branch, number>();
  for (const edge of layout.edges) {
    if (edge.kind !== 'merge') result.parentOf.set(edge.to, edge.from);
    if (edge.kind === 'fork') result.junctions.add(edge.from);
    if (edge.kind === 'merge') result.junctions.add(edge.to);
    const from = result.branchOf.get(edge.from);
    const to = result.branchOf.get(edge.to);
    if (!from || !to || from === to) continue;
    if (edge.kind === 'fork' && to.nodes[0]?.sha === edge.to) to.parent = layout.nodes.get(edge.from);
    if (edge.kind === 'merge') {
      exits.set(from, (exits.get(from) ?? 0) + 1);
      if (from.nodes.at(-1)?.sha === edge.from) from.target = layout.nodes.get(edge.to);
    }
  }
  for (const branch of result.branches) {
    // A branch that was merged more than once lives on.
    branch.merged =
      Boolean(branch.parent && branch.target) &&
      exits.get(branch) === 1 &&
      !/^(main|master|develop|dev|trunk)$/i.test(branch.segment.label ?? '');
  }
  topologies.set(layout, result);
  return result;
}

const branchOfEdge = (layout: GraphLayout, edge: LayoutEdge) =>
  topology(layout).branchOf.get(edge.kind === 'merge' ? edge.from : edge.to);

/* ---------- drawing ---------- */

/** Colors that follow the theme: CSS variables on the page, plain values in an export. */
export interface Ink {
  bg: string;
  fg: string;
  strong: string;
  muted: string;
  accent: string;
}

export const PAGE_INK: Ink = {
  bg: 'var(--bg)',
  fg: 'var(--fg)',
  strong: 'var(--fg-strong)',
  muted: 'var(--muted)',
  accent: 'var(--accent)',
};

export interface StyleScene {
  id: GraphStyleId;
  layout: GraphLayout;
  dark: boolean;
  ink: Ink;
  headSha: string | null;
  /** Changed lines per commit, for the styles that show them. */
  sizes: Record<string, number> | null;
  measure?: (text: string) => number;
}

export interface Mark {
  tag: 'circle' | 'ellipse' | 'rect' | 'path' | 'text';
  attrs: Record<string, string | number>;
  text?: string;
}

const pick = (scene: StyleScene, item: Colored) => {
  const color = scene.dark ? item.color : item.colorLight;
  // Author colors come from settings, and an export writes them into markup.
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : scene.ink.accent;
};
const railColor = (scene: StyleScene, node: LayoutNode) =>
  pick(scene, { color: node.railColor, colorLight: node.railColorLight });
const authorColor = (scene: StyleScene, node: LayoutNode) => pick(scene, node);

const sizeOf = (scene: StyleScene, sha: string) => Math.log2(1 + (scene.sizes?.[sha] ?? 15));

export interface EdgePaint {
  color: string;
  width: number;
  dash?: string;
  opacity?: number;
  round?: boolean;
}

/** First-parent history of HEAD. */
function trailOf(scene: StyleScene): Set<string> {
  const { parentOf } = topology(scene.layout);
  const trail = new Set<string>();
  let sha = scene.headSha ?? undefined;
  while (sha && !trail.has(sha)) {
    trail.add(sha);
    sha = parentOf.get(sha);
  }
  return trail;
}

/** Returns how to draw each connection, or null where something else stands in for it. */
export function edgePainter(scene: StyleScene): (edge: LayoutEdge) => EdgePaint | null {
  const { id, layout, ink } = scene;
  const spec = SPECS[id];
  const width = (edge: LayoutEdge) => (edge.kind === 'straight' ? spec.line : spec.link);
  const plain = (edge: LayoutEdge): EdgePaint => ({ color: pick(scene, edge), width: width(edge) });
  switch (id) {
    case 'metro':
      return (edge) => ({ ...plain(edge), round: true });
    case 'thin': {
      const current = scene.headSha ? topology(layout).branchOf.get(scene.headSha) : undefined;
      return (edge) =>
        current && branchOfEdge(layout, edge) === current
          ? { color: ink.accent, width: edge.kind === 'straight' ? 2 : 1.25 }
          : { color: ink.muted, width: 1.25, opacity: 0.6 };
    }
    case 'mono':
      return (edge) => {
        const branch = branchOfEdge(layout, edge);
        if (branch?.merged) return { color: ink.muted, width: 1.5, dash: '4 4' };
        const main = branch?.segment.rail === 0 && edge.kind === 'straight';
        return { color: main ? ink.strong : ink.muted, width: main ? 4 : 1.75 };
      };
    case 'people':
    case 'heat':
      return (edge) => ({ color: ink.muted, width: width(edge), opacity: 0.55 });
    case 'bars':
      return (edge) => {
        const { branchOf } = topology(layout);
        const inside =
          edge.kind === 'straight' && branchOf.get(edge.from) && branchOf.get(edge.from) === branchOf.get(edge.to);
        return inside ? null : { color: ink.muted, width: 1.5, opacity: 0.6 };
      };
    case 'spine':
      return (edge) => (branchOfEdge(layout, edge)?.merged ? null : plain(edge));
    case 'trail': {
      const trail = trailOf(scene);
      return (edge) =>
        edge.kind !== 'merge' && trail.has(edge.to) && trail.has(edge.from)
          ? { color: ink.accent, width: 4 }
          : { color: ink.muted, width: 1.5, opacity: 0.45 };
    }
    case 'flow': {
      const widths = new Map<Branch, number>();
      return (edge) => {
        const branch = branchOfEdge(layout, edge);
        let size = branch && widths.get(branch);
        if (branch && size === undefined) {
          const total = branch.nodes.reduce((sum, node) => sum + (scene.sizes?.[node.sha] ?? 15), 0);
          size = Math.round(Math.min(26, 2 + Math.log2(1 + total) * 1.8));
          widths.set(branch, size);
        }
        return { color: pick(scene, edge), width: size ?? 6, opacity: 0.5 };
      };
    }
    default:
      return (edge) => ({ ...plain(edge), ...(spec.dash ? { dash: spec.dash, round: true } : {}) });
  }
}

/** Shapes behind the commits, in unpanned screen pixels. */
export function backdrop(scene: StyleScene, k: number, left: number, right: number): Array<Mark & { key: string }> {
  const { id, layout, ink } = scene;
  if (k < OVERVIEW_ZOOM || (id !== 'bars' && id !== 'spine')) return [];
  const ky = verticalScale(k);
  const marks: Array<Mark & { key: string }> = [];
  for (const branch of topology(layout).branches) {
    const { segment, nodes, parent, target } = branch;
    if (nodes.length === 0 || segment.maxX * k < left || segment.minX * k > right) continue;
    const color = pick(scene, segment);
    if (id === 'bars') {
      const half = k < 0.75 ? 6 : 10;
      const x = nodes[0].x * k - 10;
      const box = { x, y: segment.y * ky - half, width: nodes.at(-1)!.x * k + 10 - x, height: half * 2, rx: 4 };
      // An opaque base keeps connectors from showing through.
      marks.push({ key: `${segment.sha}-base`, tag: 'rect', attrs: { ...box, fill: ink.bg } });
      marks.push({ key: segment.sha, tag: 'rect', attrs: { ...box, fill: color, 'fill-opacity': 0.28 } });
    } else if (branch.merged && parent && target) {
      const [x0, y0, x1, y1] = [parent.x * k, parent.y * ky, target.x * k, target.y * ky];
      const y = segment.y * ky;
      const reach = Math.min(40 * k, (x1 - x0) / 2);
      const d =
        `M ${x0} ${y0} C ${x0 + reach * 0.2} ${y0 + (y - y0) * 0.75} ${x0 + reach * 0.4} ${y} ${x0 + reach} ${y} L ${x1 - reach} ${y} ` +
        `C ${x1 - reach * 0.4} ${y} ${x1 - reach * 0.2} ${y1 + (y - y1) * 0.75} ${x1} ${y1}`;
      marks.push({
        key: segment.sha,
        tag: 'path',
        attrs: { d, fill: y0 === y1 ? color : 'none', 'fill-opacity': 0.12, stroke: color, 'stroke-width': 2 },
      });
    }
  }
  return marks;
}

/** One path of arrow heads per color. SVG markers would only appear at the end of a combined path. */
export function arrowHeads(
  scene: StyleScene,
  k: number,
  shown: (edge: LayoutEdge) => boolean,
): Array<{ color: string; d: string }> {
  if (!SPECS[scene.id].arrows || k < 0.75) return [];
  const ky = verticalScale(k);
  const gap = nodeRadius(k) + 1.5;
  const groups = new Map<string, string[]>();
  for (const edge of scene.layout.edges) {
    if (!shown(edge)) continue;
    const [ax, ay, bx, by] = edge.points.slice(-4);
    const dx = Math.sign(bx - ax);
    const dy = dx === 0 ? Math.sign(by - ay) : 0;
    const x = bx * k - dx * gap;
    const y = by * ky - dy * gap;
    const head = `M ${x} ${y} l ${-6 * dx - 3 * dy} ${-6 * dy - 3 * dx} l ${6 * dy} ${6 * dx} z`;
    const color = pick(scene, edge);
    const group = groups.get(color);
    if (group) group.push(head);
    else groups.set(color, [head]);
  }
  return Array.from(groups, ([color, parts]) => ({ color, d: parts.join('') }));
}

/* ---------- commits ---------- */

export interface Outline {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
}

const box = (halfWidth: number, halfHeight: number, rx: number): Outline => ({
  x: -halfWidth,
  y: -halfHeight,
  width: halfWidth * 2,
  height: halfHeight * 2,
  rx,
});

/** The space a commit takes when it is not round. Selection rings follow it. */
export function nodeOutline(scene: StyleScene, node: LayoutNode, k: number): Outline | null {
  if (k < 0.75) return null;
  const scale = nodeRadius(k) / 10;
  switch (scene.id) {
    case 'people':
      return box(11 * scale, 11 * scale, 5);
    case 'heat':
      return box(14 * scale, 11 * scale, 3);
    case 'circuit':
      return box(6 * scale, 6 * scale, 0);
    case 'cards': {
      const room = (topology(scene.layout).roomAfter.get(node.sha) ?? Infinity) * k;
      return { x: -12, y: -18, width: Math.max(24, Math.min(170, room - 8)), height: 36, rx: 4 };
    }
    default:
      return null;
  }
}

const INK_ON_PASTEL = '#4a2a3a';

/** Bow on merges, crown on HEAD: both have to survive being 6 pixels tall. */
const BOW: Mark[] = [
  {
    tag: 'path',
    attrs: {
      d: 'M6 -8 L1.5 -11 L1.5 -5 Z M6 -8 L10.5 -11 L10.5 -5 Z',
      fill: '#ff5c9a',
      stroke: '#8a1f4d',
      'stroke-width': 0.9,
      'stroke-linejoin': 'round',
    },
  },
  { tag: 'circle', attrs: { cx: 6, cy: -8, r: 1.5, fill: '#ffffff' } },
];
const CROWN: Mark = {
  tag: 'path',
  attrs: {
    d: 'M-5.5 -9.5 L-6.5 -16 L-3 -13 L0 -17.5 L3 -13 L6.5 -16 L5.5 -9.5 Z',
    fill: '#ffc83d',
    stroke: '#8a5a00',
    'stroke-width': 0.8,
    'stroke-linejoin': 'round',
  },
};
const HEART = 'M0 9.5 C-4 6 -10.5 2 -10.5 -3.6 A5.4 5.4 0 0 1 0 -5.6 A5.4 5.4 0 0 1 10.5 -3.6 C10.5 2 4 6 0 9.5 Z';

const circle = (cx: number, cy: number, r: number, fill: string): Mark => ({
  tag: 'circle',
  attrs: { cx, cy, r, fill },
});
const oval = (cx: number, cy: number, rx: number, ry: number, fill: string): Mark => ({
  tag: 'ellipse',
  attrs: { cx, cy, rx, ry, fill },
});
const stroke = (d: string, color: string, width: number): Mark => ({
  tag: 'path',
  attrs: { d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round' },
});
const eyes = (x: number, y: number): Mark[] => [circle(-x, y, 1.25, INK_ON_PASTEL), circle(x, y, 1.25, INK_ON_PASTEL)];

/** Drawn for a radius of 10. */
function cuteMarks(id: GraphStyleId, line: string, detailed: boolean, dark: boolean): Mark[] {
  const animal = id === 'cats' || id === 'bunnies' || id === 'bears';
  // Branch colors are dark on a light page. A face needs light fur to be seen, with the branch color as its outline.
  const color = animal && !dark && detailed ? lighten(line) : line;
  const outlined = (mark: Mark): Mark =>
    color === line ? mark : { ...mark, attrs: { ...mark.attrs, stroke: line, 'stroke-width': 1.3 } };
  switch (id) {
    case 'cats':
      return [
        outlined({ tag: 'path', attrs: { d: 'M-9 -1 L-8.5 -11 L-2 -7 Z M9 -1 L8.5 -11 L2 -7 Z', fill: color } }),
        outlined(oval(0, 1, 10, 8.6, color)),
        ...(detailed
          ? [
              ...eyes(3.8, 0),
              { tag: 'path', attrs: { d: 'M-1.3 2.6 h2.6 l-1.3 1.5 Z', fill: '#ff5c9a' } } as Mark,
              stroke('M-2.4 5 Q-1.2 6.4 0 5 Q1.2 6.4 2.4 5', INK_ON_PASTEL, 0.9),
              stroke('M-6 3 L-12 2 M-6 4.6 L-11.6 5.4 M6 3 L12 2 M6 4.6 L11.6 5.4', INK_ON_PASTEL, 0.7),
            ]
          : []),
      ];
    case 'bunnies':
      return [
        outlined(oval(-4, -9, 2.9, 7, color)),
        outlined(oval(4, -9, 2.9, 7, color)),
        outlined(oval(0, 2.5, 9, 7.8, color)),
        ...(detailed
          ? [
              oval(-4, -9, 1.2, 4.6, '#ff8fbb'),
              oval(4, -9, 1.2, 4.6, '#ff8fbb'),
              ...eyes(3.4, 1.4),
              circle(-6, 4.4, 1.5, '#ff8fbb'),
              circle(6, 4.4, 1.5, '#ff8fbb'),
              stroke('M-1.8 4.6 Q-0.9 5.8 0 4.6 Q0.9 5.8 1.8 4.6', INK_ON_PASTEL, 0.9),
            ]
          : []),
      ];
    case 'bears':
      return [
        outlined(circle(-7, -6.5, 3.7, color)),
        outlined(circle(7, -6.5, 3.7, color)),
        outlined(circle(0, 0.5, 9.6, color)),
        ...(detailed
          ? [
              circle(-7, -6.5, 1.7, '#ff8fbb'),
              circle(7, -6.5, 1.7, '#ff8fbb'),
              oval(0, 4, 4.4, 3.4, '#fff6ee'),
              ...eyes(3.8, -1.2),
              oval(0, 2.8, 1.5, 1.1, INK_ON_PASTEL),
              stroke('M-1.4 5 Q0 6.4 1.4 5', INK_ON_PASTEL, 0.9),
            ]
          : []),
      ];
    case 'paws':
      return [
        {
          tag: 'path',
          attrs: {
            d: 'M0 -1 C4 -1 7.5 3 7 6.4 C6.4 9.8 2.6 8.4 0 8.4 C-2.6 8.4 -6.4 9.8 -7 6.4 C-7.5 3 -4 -1 0 -1 Z',
            fill: color,
          },
        },
        oval(-7.6, -2, 2.2, 2.9, color),
        oval(-2.9, -6.4, 2.3, 3.1, color),
        oval(2.9, -6.4, 2.3, 3.1, color),
        oval(7.6, -2, 2.2, 2.9, color),
      ];
    case 'flowers':
      return [
        ...[0, 1, 2, 3, 4].map((petal) => {
          const angle = (petal * 72 - 90) * (Math.PI / 180);
          return circle(Math.round(Math.cos(angle) * 58) / 10, Math.round(Math.sin(angle) * 58) / 10, 4.6, color);
        }),
        circle(0, 0, 3.6, '#ffd34d'),
      ];
    default:
      return [
        { tag: 'path', attrs: { d: HEART, fill: color } },
        ...(detailed ? [oval(-5, -4, 1.9, 1.3, '#ffffff')] : []),
      ];
  }
}

const label = (text: string, size: number, fill: string, extra: Mark['attrs'] = {}): Mark => ({
  tag: 'text',
  attrs: {
    'font-size': Math.round(size * 10) / 10,
    'font-weight': 600,
    'text-anchor': 'middle',
    'dominant-baseline': 'central',
    fill,
    ...extra,
  },
  text,
});

export interface NodeArt {
  /** The marks are drawn for a radius of 10 and scaled by this. */
  scale: number;
  marks: Mark[];
}

export function nodeArt(scene: StyleScene, node: LayoutNode, k: number): NodeArt {
  const { id, ink, layout } = scene;
  const head = node.sha === scene.headSha;
  const branch = railColor(scene, node);
  const author = authorColor(scene, node);
  const scale = nodeRadius(k) / 10;
  if (k < OVERVIEW_ZOOM) {
    return { scale: 1, marks: [{ tag: 'circle', attrs: { r: 4, fill: head ? ink.strong : branch } }] };
  }
  const dot = (r: number, fill: string, line?: string, width = 0): Mark => ({
    tag: 'circle',
    attrs: { r, fill, ...(line ? { stroke: line, 'stroke-width': width } : {}) },
  });

  if (isCute(id)) {
    const detailed = k >= 0.75;
    return {
      scale: detailed ? scale : 0.7,
      marks: [
        ...cuteMarks(id, branch, detailed, scene.dark),
        ...(node.isMerge && !head && detailed ? BOW : []),
        // Long ears would run through the crown.
        ...(head
          ? [id === 'bunnies' ? { ...CROWN, attrs: { ...CROWN.attrs, transform: 'translate(0 5)' } } : CROWN]
          : []),
      ],
    };
  }

  if (k < 0.75) {
    const color = id === 'classic' || id === 'rings' || id === 'people' ? author : branch;
    const open = node.isMerge || head;
    return {
      scale: 1,
      marks: [
        open
          ? dot(5, head ? ink.strong : ink.bg, color, 2)
          : dot(id === 'metro' ? 1.4 : 5, id === 'metro' ? ink.bg : color),
      ],
    };
  }

  const face = (merge: number): Mark[] => [
    dot(10, head && id === 'rings' ? ink.strong : ink.bg, author, node.isMerge ? merge : 1.75),
    ...(node.isMerge && !(head && id === 'rings') ? [dot(7.25, 'none', author, 1)] : []),
    label(initials(node.authorName), 8.5, head && id === 'rings' ? ink.bg : ink.strong),
  ];
  const square = (half: number, attrs: Mark['attrs']): Mark => ({
    tag: 'rect',
    attrs: { x: -half, y: -half, width: half * 2, height: half * 2, ...attrs },
  });

  switch (id) {
    case 'classic':
      return { scale, marks: face(2.5) };
    case 'rings':
      return { scale, marks: face(1.75) };
    case 'metro':
      if (head) return { scale, marks: [dot(9, ink.strong, ink.bg, 2), dot(4, branch)] };
      return {
        scale,
        marks: [topology(layout).junctions.has(node.sha) ? dot(7.5, ink.bg, ink.strong, 3) : dot(3.2, ink.bg)],
      };
    case 'circuit':
      return {
        scale,
        marks: [
          square(6, { fill: node.isMerge || head ? ink.bg : branch, stroke: branch, 'stroke-width': 2.5 }),
          ...(node.isMerge || head ? [square(head ? 3.4 : 2, { fill: head ? ink.strong : branch })] : []),
        ],
      };
    case 'thin': {
      const current =
        scene.headSha && topology(layout).branchOf.get(node.sha) === topology(layout).branchOf.get(scene.headSha);
      if (head) return { scale, marks: [dot(5, ink.bg, ink.accent, 2.5)] };
      return { scale, marks: [dot(current ? 4.5 : 3.5, current ? ink.accent : ink.muted)] };
    }
    case 'mono':
      if (head) return { scale, marks: [dot(7, ink.accent, ink.bg, 2)] };
      return { scale, marks: [dot(node.isMerge ? 6 : 4.5, node.isMerge ? ink.bg : ink.strong, ink.strong, 2)] };
    case 'terminal':
      return {
        scale,
        marks: [
          square(6, { fill: ink.bg }),
          label(head ? '◉' : node.isMerge ? '○' : '●', 15, head ? ink.strong : branch, { 'font-weight': 400 }),
        ],
      };
    case 'bars': {
      const width = node.isMerge ? 10 : 5;
      return {
        scale,
        marks: [
          { tag: 'rect', attrs: { x: -width / 2, y: -6, width, height: 12, rx: 2, fill: head ? ink.strong : branch } },
        ],
      };
    }
    case 'spine':
      if (topology(layout).branchOf.get(node.sha)?.merged && !head) return { scale, marks: [dot(2.8, branch)] };
      return { scale, marks: [head ? dot(8.5, branch, ink.strong, 2) : dot(6, ink.bg, branch, 3)] };
    case 'trail': {
      const on = trailCache(scene).has(node.sha);
      return { scale, marks: [dot(head ? 9 : on ? 6 : 4, on ? ink.accent : ink.muted, ink.bg, 2)] };
    }
    case 'people':
      return {
        scale,
        marks: [
          square(11, { rx: 5, fill: author, ...(head ? { stroke: ink.strong, 'stroke-width': 2.5 } : {}) }),
          label(initials(node.authorName), 10, readableOn(author)),
        ],
      };
    case 'cards': {
      const card = nodeOutline(scene, node, k)!;
      const room = card.width - 16;
      const measure = scene.measure ?? estimateTextWidth;
      const line = (value: string, y: number, fill: string): Mark => ({
        tag: 'text',
        attrs: { x: card.x + 8, y, 'font-size': 11, 'dominant-baseline': 'central', fill },
        text: fitText(value, room, measure),
      });
      return {
        scale: 1,
        marks: [
          {
            tag: 'rect',
            attrs: { ...card, fill: ink.bg, stroke: branch, 'stroke-width': head ? 2.5 : 1 },
          },
          ...(room >= 24 ? [line(node.subject, -7, ink.strong), line(node.authorName, 8, ink.muted)] : []),
        ],
      };
    }
    case 'sized': {
      const r = Math.min(13, 2.5 + sizeOf(scene, node.sha) * 1.05);
      return {
        scale,
        marks: [dot(r + 1.5, ink.bg), dot(r, branch), ...(head ? [dot(r + 3.5, 'none', ink.strong, 1.5)] : [])],
      };
    }
    case 'heat':
      return {
        scale,
        marks: [
          { tag: 'rect', attrs: { ...box(14, 11, 3), fill: ink.bg } },
          {
            tag: 'rect',
            attrs: {
              ...box(14, 11, 3),
              fill: branch,
              'fill-opacity': Math.round(Math.min(1, 0.22 + sizeOf(scene, node.sha) * 0.08) * 100) / 100,
              ...(head ? { stroke: ink.strong, 'stroke-width': 2 } : {}),
            },
          },
        ],
      };
    case 'flow':
      return { scale, marks: [dot(head ? 6.5 : 3.8, ink.strong, ink.bg, 1.5)] };
    default:
      return {
        scale,
        marks: [
          head ? dot(7, ink.bg, branch, 3) : dot(6, node.isMerge ? ink.bg : branch, node.isMerge ? branch : ink.bg, 2),
        ],
      };
  }
}

const trails = new WeakMap<GraphLayout, { head: string | null; trail: Set<string> }>();

function trailCache(scene: StyleScene): Set<string> {
  let known = trails.get(scene.layout);
  if (!known || known.head !== scene.headSha) {
    known = { head: scene.headSha, trail: trailOf(scene) };
    trails.set(scene.layout, known);
  }
  return known.trail;
}

/** More than halfway to white. */
function lighten(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const part = (at: number) =>
    Math.round(255 - (255 - parseInt(color.slice(at, at + 2), 16)) * 0.42)
      .toString(16)
      .padStart(2, '0');
  return `#${part(1)}${part(3)}${part(5)}`;
}

function readableOn(color: string): string {
  const hex = color.length === 4 ? color.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3') : color;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#ffffff';
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? '#1b1b1b' : '#ffffff';
}

/* ---------- upright labels ---------- */

export interface UprightLabel {
  sha: string;
  chips: Array<{ chip: RefChip; x: number; y: number; length: number }>;
  hidden: string[];
  /** Where the count of hidden names goes. */
  more: { x: number; y: number } | null;
}

export const UPRIGHT_WIDTH = 16;
const UPRIGHT_GAP = 6;

/** Names turned by 90 degrees: above the first rail, below every other one. Unpanned screen pixels. */
export function placeUprightLabels(layout: GraphLayout, options: LabelOptions): UprightLabel[] {
  const { k } = options;
  const ky = verticalScale(k);
  const measure = options.measure ?? estimateTextWidth;
  const offset = nodeRadius(k) + UPRIGHT_GAP;
  const labels: UprightLabel[] = [];
  for (const node of layout.nodes.values()) {
    if (node.refs.length === 0 && node.sha !== options.headSha) continue;
    const all = chipsFor(node, options, measure);
    if (all.length === 0) continue;
    // Commits are one column apart, so a second name only fits while columns are wide.
    const shown = all.slice(0, k >= 0.95 ? 2 : 1);
    const up = layout.mode === 'branch' && node.railIndex === 0;
    const x = node.x * k;
    const start = node.y * ky + (up ? -offset : offset);
    let longest = 0;
    const chips = shown.map((chip, index) => {
      const length = Math.ceil(measure(chip.text) + 12 + (chip.conflictFiles ? 14 : 0));
      longest = Math.max(longest, length);
      return {
        chip,
        x: shown.length === 1 ? x : x + (index === 0 ? -9.5 : 9.5),
        y: up ? start - length : start,
        length,
      };
    });
    const hidden = all.slice(shown.length).map((chip) => chip.name);
    labels.push({
      sha: node.sha,
      chips,
      hidden,
      more: hidden.length > 0 ? { x, y: up ? start - longest - 9 : start + longest + 9 } : null,
    });
  }
  return labels;
}

/** Below this zoom upright names would be crowded, so they lie down like in the other styles. */
export const usesUprightLabels = (id: GraphStyleId, k: number) => SPECS[id].upright === true && k >= 0.75;
