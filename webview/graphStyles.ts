/** The looks of the network. A style changes how the layout is drawn, never which commits it holds or how they connect. */
import {
  BRANCH_COLORS_DARK,
  chipsFor,
  estimateTextWidth,
  fitText,
  nodeRadius,
  OVERVIEW_ZOOM,
  lineWeight,
  roundedPath,
  type GraphLayout,
  type LabelOptions,
  type LayoutEdge,
  type LayoutNode,
  type LayoutSegment,
  type RefChip,
  type RefLabel,
} from '../src/graphLayout';
import type { LineCounts } from '../src/types';
import { initials } from './utils';

export const GRAPH_STYLES = [
  { id: 'classic', label: 'Classic', group: 'Standard' },
  { id: 'river', label: 'River', group: 'Standard' },
  { id: 'metro', label: 'Metro map', group: 'Standard' },
  { id: 'circuit', label: 'Circuit board', group: 'Standard' },
  { id: 'cards', label: 'Message cards', group: 'Standard' },
  { id: 'hearts', label: 'Hearts', group: 'Cute' },
  { id: 'cats', label: 'Cats', group: 'Cute' },
  { id: 'bunnies', label: 'Bunnies', group: 'Cute' },
] as const;

export type GraphStyleId = (typeof GRAPH_STYLES)[number]['id'];
export const DEFAULT_GRAPH_STYLE: GraphStyleId = 'classic';

export const isGraphStyle = (value: unknown): value is GraphStyleId => GRAPH_STYLES.some((style) => style.id === value);

interface StyleSpec {
  route: 'round' | 'cut' | 'curve';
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
  /** The name of a finished branch hangs below the middle of the branch. */
  below?: boolean;
  /** Needs the number of changed lines of every commit. */
  sizes?: boolean;
}

const CUTE: StyleSpec = { route: 'curve', line: 3, link: 2.5, stretch: [1, 1.15] };

const SPECS: Record<GraphStyleId, StyleSpec> = {
  classic: { route: 'round', line: 2, link: 1.75, stretch: [1, 1.4], upright: true, arrows: true },
  river: { route: 'curve', line: 3, link: 2, stretch: [1.9, 1.5], below: true, sizes: true },
  metro: { route: 'cut', line: 7, link: 7, stretch: [1, 1.2] },
  circuit: { route: 'cut', line: 2.5, link: 2.5, stretch: [1, 1.1], mono: true },
  cards: { route: 'round', line: 2.5, link: 2, stretch: [2.6, 1.7], above: true, halfHeight: 18 },
  hearts: CUTE,
  cats: CUTE,
  bunnies: { ...CUTE, stretch: [1, 1.25], halfHeight: 17 },
};

export const styleSpec = (id: GraphStyleId): StyleSpec => SPECS[id];
export const isCute = (id: GraphStyleId) => GRAPH_STYLES.some((style) => style.id === id && style.group === 'Cute');
/** Styles with room between their marks draw names as plain text instead of boxes. */
export const labelClass = (id: GraphStyleId) => (isCute(id) ? 'has-pills' : id === 'classic' ? '' : 'has-plain-names');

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

  const placed = spec.below && layout.mode === 'branch' ? shallow(place(0, 0)) : place(0, 0);
  if (!spec.upright || !labels || layout.nodes.size === 0) return placed;
  // Names that hang out of the graph need room, or they could not be scrolled into view.
  let top = 0;
  let bottom = 0;
  // They keep their size while the graph shrinks, so they need most of it at the lowest zoom that shows them.
  for (const k of [1, MIN_UPRIGHT_ZOOM]) {
    const extent = uprightExtent(placeUprightLabels(placed, { k, showTags, measure }));
    top = Math.max(top, -extent.top / k);
    bottom = Math.max(bottom, extent.bottom / k - placed.height);
  }
  return place(Math.ceil(top), Math.ceil(bottom));
}

const STREAM_TOP = 44;
const STREAM_GAP = 70;

/**
 * Moves side branches as close to the main streams as they fit, the short ones first, like nested brackets.
 * Curves need no room of their own between the rails, so far fewer rows are enough than for square corners.
 */
function shallow(layout: GraphLayout): GraphLayout {
  const { branches, branchOf } = topology(layout);
  const drawn = branches.filter((branch) => branch.nodes.length > 0);
  if (drawn.length === 0) return layout;
  const rowOf = new Map<Branch, number>();
  const headOf = new Map<Branch, Branch>();
  for (const branch of [...drawn].sort((a, b) => a.nodes[0].x - b.nodes[0].x)) {
    if (!headOf.has(branch)) for (const mate of rowmates(branch)) headOf.set(mate, branch);
  }
  const span = (head: Branch) => {
    const start = Math.min(head.parent?.x ?? Infinity, head.nodes[0].x);
    const branch = rowmates(head).at(-1)!;
    const tip = branch.nodes.at(-1)!;
    // The name of an open branch stands to the right of its last commit.
    const end = branch.target
      ? Math.max(branch.target.x, branch.segment.maxX)
      : tip.x + (tip.refs.length > 0 ? 260 : 12);
    return [start, end] as const;
  };
  const taken: Array<Array<readonly [number, number]>> = [];
  const settle = (branch: Branch, first: number): number => {
    const [start, end] = span(branch);
    let row = first;
    // A row is free again as soon as the branch on it has ended.
    while (taken[row]?.some(([from, to]) => start < to && from < end)) row += 1;
    (taken[row] ??= []).push([start, end]);
    for (const mate of rowmates(branch)) rowOf.set(mate, row);
    return row;
  };
  const place = (branch: Branch, seen: Set<Branch>): number => {
    const known = rowOf.get(branch);
    if (known !== undefined) return known;
    const head = headOf.get(branch)!;
    if (head !== branch) return place(head, seen);
    seen.add(branch);
    const parent = branch.parent && branchOf.get(branch.parent.sha);
    return settle(branch, parent && !seen.has(parent) ? place(parent, seen) + 1 : 0);
  };
  const length = (branch: Branch) => span(branch)[1] - span(branch)[0];
  for (const branch of drawn.filter(isTrunk).sort((a, b) => a.segment.y - b.segment.y)) settle(branch, 0);
  for (const branch of drawn
    .filter((item) => !isTrunk(item) && headOf.get(item) === item)
    .sort((a, b) => length(a) - length(b)))
    place(branch, new Set());

  const yOf = (branch: Branch) => STREAM_TOP + rowOf.get(branch)! * STREAM_GAP;
  const moved = new Map<LayoutSegment, number>(drawn.map((branch) => [branch.segment, yOf(branch)]));
  const nodes = new Map<string, LayoutNode>();
  for (const node of layout.nodes.values()) {
    const branch = branchOf.get(node.sha);
    nodes.set(node.sha, branch ? { ...node, y: yOf(branch) } : node);
  }
  return {
    ...layout,
    nodes,
    segments: layout.segments.map((segment) => ({ ...segment, y: moved.get(segment) ?? segment.y })),
    stubs: layout.stubs.map((stub) => {
      const branch = drawn.find(({ segment, nodes: [first] }) => segment.y === stub.y && first.x >= stub.x - 1);
      return branch ? { ...stub, y: yOf(branch) } : stub;
    }),
    edges: layout.edges.map((edge) => {
      const from = nodes.get(edge.from)!;
      const to = nodes.get(edge.to)!;
      const points =
        edge.kind === 'straight'
          ? [from.x, from.y, to.x, to.y]
          : edge.kind === 'fork'
            ? [from.x, from.y, from.x, to.y, to.x, to.y]
            : [from.x, from.y, to.x, from.y, to.x, to.y];
      return { ...edge, points, path: route('curve', edge.kind, points, from, to) };
    }),
    height: STREAM_TOP + Math.max(...rowOf.values()) * STREAM_GAP + 54,
  };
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
  /** The branch that goes on from the last commit of this one, when this one was not merged itself. */
  next?: Branch;
  /** A finished side branch: it starts and ends on another branch. */
  merged: boolean;
}

interface Topology {
  branchOf: Map<string, Branch>;
  branches: Branch[];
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
    const near = byRow.get(node.y)?.filter(({ segment }) => segment.minX <= node.x && node.x <= segment.maxX);
    // A branch begins at the commit it leaves, which may be the last one of the branch before it.
    const branch = near?.filter(({ segment }) => segment.minX < node.x).at(-1) ?? near?.at(-1);
    if (!branch) continue;
    branch.nodes.push(node);
    result.branchOf.set(node.sha, branch);
  }
  const exits = new Map<Branch, number>();
  for (const edge of layout.edges) {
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
    const before = branch.parent && branch.nodes.length > 0 ? result.branchOf.get(branch.parent.sha) : undefined;
    if (!before?.parent || before.target || before.nodes.at(-1) !== branch.parent) continue;
    // Of several branches on top of it, the one that was merged goes on.
    if (!before.next || (!before.next.target && branch.target)) before.next = branch;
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
  sizes: Record<string, LineCounts> | null;
  measure?: (text: string) => number;
}

export interface Mark {
  tag: 'circle' | 'ellipse' | 'rect' | 'path' | 'text' | 'linearGradient' | 'stop';
  attrs: Record<string, string | number>;
  text?: string;
  children?: Mark[];
}

const pick = (scene: StyleScene, item: Colored) => {
  const color = scene.dark ? item.color : item.colorLight;
  // Author colors come from settings, and an export writes them into markup.
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : scene.ink.accent;
};
const railColor = (scene: StyleScene, node: LayoutNode) =>
  pick(scene, { color: node.railColor, colorLight: node.railColorLight });
const authorColor = (scene: StyleScene, node: LayoutNode) => pick(scene, node);

const sizeOf = (scene: StyleScene, sha: string) => {
  const [added, deleted] = scene.sizes?.[sha] ?? [15, 0];
  return Math.log2(1 + added + deleted);
};

export interface EdgePaint {
  color: string;
  width: number;
  opacity?: number;
  round?: boolean;
}

/** Returns how to draw each connection, or null where something else stands in for it. */
export function edgePainter(scene: StyleScene): (edge: LayoutEdge) => EdgePaint | null {
  const { id, layout } = scene;
  const spec = SPECS[id];
  const width = (edge: LayoutEdge) => (edge.kind === 'straight' ? spec.line : spec.link);
  const plain = (edge: LayoutEdge): EdgePaint => ({ color: pick(scene, edge), width: width(edge) });
  switch (id) {
    case 'metro':
      return (edge) => ({ ...plain(edge), round: true });
    case 'river':
      return (edge) => {
        const branch = branchOfEdge(layout, edge);
        const drawn =
          branch &&
          (edge.kind === 'straight' ||
            (edge.kind === 'fork' && branch.parent?.sha === edge.from && branch.nodes[0]?.sha === edge.to) ||
            (edge.kind === 'merge' && branch.target?.sha === edge.to && branch.nodes.at(-1)?.sha === edge.from));
        return drawn ? null : { ...plain(edge), opacity: 0.7 };
      };
    default:
      return plain;
  }
}

/** Shapes behind the commits, in unpanned screen pixels. */
export function backdrop(scene: StyleScene, k: number, left: number, right: number): Array<Mark & { key: string }> {
  return scene.id === 'river' && k >= OVERVIEW_ZOOM ? riverMarks(scene, k, left, right) : [];
}

/** A branch that carries the history of others, and so is drawn like the main stream. */
const isTrunk = (branch: Branch) => !branch.merged && (!branch.parent || branch.nodes.length >= 8);

/** Starts and ends on another branch, so there is room for its name below it. */
const isSide = (branch: Branch) => Boolean(branch.parent && (branch.target || branch.next)) && !isTrunk(branch);

/** A branch and those that go on from it, which share one row. */
function rowmates(branch: Branch): Branch[] {
  const all = [branch];
  for (let next = branch.next; next && !isTrunk(next) && !isTrunk(all.at(-1)!); next = next.next) all.push(next);
  return all;
}

/** The course of a branch: out of its parent, along its own row and into the branch it ends in. */
function streamOf({ segment, nodes, parent, target }: Branch, k: number) {
  const y = segment.y * k;
  const [x0, y0] = parent ? [parent.x * k, parent.y * k] : [nodes[0].x * k, y];
  const [x1, y1] = target ? [target.x * k, target.y * k] : [nodes.at(-1)!.x * k, y];
  const into = parent ? Math.min(72 * k, nodes[0].x * k - x0) : 0;
  const out = target ? Math.min(72 * k, x1 - nodes.at(-1)!.x * k) : 0;
  const d =
    `M ${x0} ${y0}` +
    (parent ? ` C ${x0 + into * 0.55} ${y0} ${x0 + into * 0.45} ${y} ${x0 + into} ${y}` : '') +
    ` L ${x1 - out} ${y}` +
    (target ? ` C ${x1 - out * 0.45} ${y} ${x1 - out * 0.55} ${y1} ${x1} ${y1}` : '');
  return { d, x0, y0, x1, y1, y, into, out };
}

/** The streams as plain lines in layout coordinates, so that they keep their shape in the overview. */
export function distantStreams(scene: StyleScene): Array<{ color: string; d: string; nodes: LayoutNode[] }> {
  if (scene.id !== 'river') return [];
  return topology(scene.layout)
    .branches.filter((branch) => branch.nodes.length > 0)
    .map((branch) => ({ color: pick(scene, branch.segment), d: streamOf(branch, 1).d, nodes: branch.nodes }));
}

/** Every branch as one stream that takes over the color of the branch it leaves, and gives it back where it ends. */
function riverMarks(scene: StyleScene, k: number, left: number, right: number): Array<Mark & { key: string }> {
  const { layout } = scene;
  const weight = lineWeight(k);
  const water: Array<Mark & { key: string }> = [];
  const streams: Array<Mark & { key: string }> = [];
  const trunks: Array<Mark & { key: string }> = [];
  const stop = (offset: number, color: string, opacity = 1): Mark => ({
    tag: 'stop',
    attrs: { offset: Math.round(offset * 1000) / 1000, 'stop-color': color, 'stop-opacity': opacity },
  });
  for (const branch of topology(layout).branches) {
    const { segment, parent, target } = branch;
    if (branch.nodes.length === 0) continue;
    const { d, x0, y0, x1, y1, y, into, out } = streamOf(branch, k);
    if (Math.max(x0, x1) < left || Math.min(x0, x1) > right) continue;
    const color = pick(scene, segment);
    const span = x1 - x0;
    let line = color;
    if (span > 0 && (parent || target)) {
      const id = `river-${segment.sha}`;
      line = `url(#${id})`;
      water.push({
        key: `${segment.sha}-color`,
        tag: 'linearGradient',
        attrs: { id, gradientUnits: 'userSpaceOnUse', x1: x0, x2: x1, y1: 0, y2: 0 },
        children: [
          stop(0, parent ? railColor(scene, parent) : color),
          stop((into / span) * 0.6, color),
          stop(1 - (out / span) * 0.6, color),
          stop(1, target ? railColor(scene, target) : color),
        ],
      });
      // Up to the main stream, also when another branch goes on from this one or this one goes on from another.
      const shore = Math.min(y0, y1);
      const edge = y0 === y1 ? '' : y1 === y ? ` L ${x1} ${y0}` : y0 === y ? ` L ${x0} ${y1}` : null;
      if (isSide(branch) && edge !== null) {
        water.push({
          key: `${segment.sha}-depth`,
          tag: 'linearGradient',
          attrs: { id: `${id}-depth`, gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: shore, y2: y },
          children: [stop(0, color, 0), stop(1, color, scene.dark ? 0.24 : 0.16)],
        });
        water.push({ key: `${segment.sha}-water`, tag: 'path', attrs: { d: d + edge, fill: `url(#${id}-depth)` } });
      }
    }
    const trunk = isTrunk(branch);
    (trunk ? trunks : streams).push({
      key: segment.sha,
      tag: 'path',
      attrs: {
        d,
        fill: 'none',
        stroke: line,
        'stroke-width': (trunk ? 5 : 3) * weight,
        'stroke-linecap': 'round',
      },
    });
  }
  return [...water, ...streams, ...trunks];
}

/** One path of arrow heads per color. SVG markers would only appear at the end of a combined path. */
export function arrowHeads(
  scene: StyleScene,
  k: number,
  shown: (edge: LayoutEdge) => boolean,
): Array<{ color: string; d: string }> {
  if (!SPECS[scene.id].arrows || k < 0.75) return [];
  const gap = nodeRadius(k) + 1.5;
  const groups = new Map<string, string[]>();
  for (const edge of scene.layout.edges) {
    if (!shown(edge)) continue;
    const [ax, ay, bx, by] = edge.points.slice(-4);
    const dx = Math.sign(bx - ax);
    const dy = dx === 0 ? Math.sign(by - ay) : 0;
    const x = bx * k - dx * gap;
    const y = by * k - dy * gap;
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

/** Always wide enough for the initials of the author, and wider the more lines the commit changed. */
function riverRadius(scene: StyleScene, node: LayoutNode): number {
  if (node.sha === scene.headSha) return 11;
  if (node.isMerge) return 9;
  return Math.round(Math.min(14.5, 8.5 + sizeOf(scene, node.sha) * 0.5) * 10) / 10;
}

/** The space a commit takes when it is not the usual circle. Selection rings follow it. */
export function nodeOutline(scene: StyleScene, node: LayoutNode, k: number): Outline | null {
  if (k < 0.75) return null;
  const scale = nodeRadius(k) / 10;
  switch (scene.id) {
    case 'river': {
      const r = (riverRadius(scene, node) + 1) * scale;
      return box(r, r, r);
    }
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
  const animal = id === 'cats' || id === 'bunnies';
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
      scale: detailed ? scale : Math.max(0.5, scale),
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
    const color = id === 'classic' ? author : branch;
    const open = node.isMerge || head;
    const r = id === 'river' ? riverRadius(scene, node) * scale : nodeRadius(k);
    return {
      scale: 1,
      marks: [
        open
          ? dot(r, head ? ink.strong : ink.bg, color, 2)
          : dot(id === 'metro' ? 1.4 : r, id === 'metro' ? ink.bg : color),
      ],
    };
  }

  const square = (half: number, attrs: Mark['attrs']): Mark => ({
    tag: 'rect',
    attrs: { x: -half, y: -half, width: half * 2, height: half * 2, ...attrs },
  });

  switch (id) {
    case 'river': {
      const r = riverRadius(scene, node);
      const who = (fill: string) => label(initials(node.authorName), 8.5 + Math.max(0, r - 9) * 0.4, fill);
      if (head) {
        const halo: Mark = { tag: 'circle', attrs: { r: r + 7, fill: branch, 'fill-opacity': 0.22 } };
        return { scale, marks: [halo, dot(r, ink.bg, branch, 3), who(ink.strong)] };
      }
      // A merge brings no work of its own, so it stays hollow.
      if (node.isMerge) return { scale, marks: [dot(r, ink.bg, branch, 2), who(ink.strong)] };
      return { scale, marks: [dot(r, branch, ink.bg, 2.5), who(readableOn(branch))] };
    }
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
    default:
      return {
        scale,
        marks: [
          dot(10, ink.bg, author, node.isMerge ? 2.5 : 1.75),
          ...(node.isMerge ? [dot(7.25, 'none', author, 1)] : []),
          label(initials(node.authorName), 8.5, ink.strong),
        ],
      };
  }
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

/* ---------- names below a branch ---------- */

/**
 * Puts the name of every finished branch below its middle, as wide as the branch allows. From further away there is
 * room for the current branch only. Unpanned screen pixels.
 */
export function namesBelow(
  layout: GraphLayout,
  labels: RefLabel[],
  { k, measure = estimateTextWidth }: { k: number; measure?: (text: string) => number },
): RefLabel[] {
  const { branches, branchOf } = topology(layout);
  const bySha = new Map(labels.map((label) => [label.sha, label]));
  const result = labels.filter((label) => {
    const branch = branchOf.get(label.sha);
    return !(
      branch &&
      isSide(branch) &&
      branch.nodes.at(-1)?.sha === label.sha &&
      label.chips.some((chip) => chip.kind !== 'tag') &&
      (k >= 0.5 || !label.chips.some((chip) => chip.current))
    );
  });
  if (k < 0.5) return result;
  const lines = (label: RefLabel) => [
    { x0: label.x, x1: label.x + label.width, y: label.y },
    ...(label.subject
      ? [{ x0: label.subject.x, x1: label.subject.x + measure(label.subject.text), y: label.subject.y ?? label.y }]
      : []),
  ];
  const taken = result.flatMap(lines);
  /** Leaves out the message, or the whole name, where another branch already has its text. */
  const put = (label: RefLabel) => {
    const free = ({ x0, x1, y }: { x0: number; x1: number; y: number }) =>
      !taken.some((other) => Math.abs(other.y - y) < 14 && other.x0 < x1 + 4 && x0 < other.x1 + 4);
    const [name, message] = lines(label);
    if (!free(name) && !label.chips.some((chip) => chip.current)) return;
    const kept = message && label.chips.length > 0 && !free(message) ? { ...label, subject: null } : label;
    result.push(kept);
    taken.push(...lines(kept));
  };
  for (const branch of branches) {
    const { segment, nodes, parent, target } = branch;
    if (!isSide(branch) || !parent) continue;
    const tip = nodes.at(-1)!;
    const end = target?.x ?? (tip.x + branch.next!.nodes[0].x) / 2;
    const known = bySha.get(tip.sha)?.chips ?? [];
    const own = known.find((chip) => chip.name === segment.label) ?? known.find((chip) => chip.kind !== 'tag');
    const room = Math.max(0, (end - parent.x) * k - 6);
    const middle = ((nodes[0].x + tip.x) / 2) * k;
    const y = segment.y * k + nodeRadius(k) + 13;
    const message = k >= 0.75 ? fitText(tip.subject, room, measure) : '';
    const subject = { x: middle - measure(message) / 2, text: message };
    const name = own?.name ?? segment.label;
    if (!name) {
      // Nobody knows what the branch was called, but its last message still says what it was about.
      if (message.length >= 4) {
        const width = measure(message);
        put({ sha: tip.sha, x: middle - width / 2, y, width, chips: [], hidden: [], subject });
      }
      continue;
    }
    // Every finished branch of a remote would begin with the same name of that remote.
    const short = own?.kind === 'remote' ? name.slice(name.indexOf('/') + 1) : name;
    const text = fitText(short, room, measure, true);
    if (text !== short && text.length < 4) {
      // Too narrow for a name, but the current branch is always marked.
      if (own?.current) put(bySha.get(tip.sha)!);
      continue;
    }
    const width = Math.ceil(measure(text)) + 14 + (own?.conflictFiles ? 14 : 0);
    const chip: RefChip = {
      name,
      text,
      width,
      kind: own?.kind ?? 'local',
      current: own?.current ?? false,
      conflictFiles: own?.conflictFiles ?? null,
    };
    put({
      sha: tip.sha,
      x: middle - width / 2,
      y,
      width,
      chips: [chip],
      hidden: known.filter((other) => other !== own).map((other) => other.name),
      subject: message ? { ...subject, y: y + 15 } : null,
      ...(own ? {} : { inferred: true }),
    });
  }
  return result;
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
    const start = node.y * k + (up ? -offset : offset);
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
const MIN_UPRIGHT_ZOOM = 0.75;
export const usesUprightLabels = (id: GraphStyleId, k: number) => SPECS[id].upright === true && k >= MIN_UPRIGHT_ZOOM;

/** The highest and the lowest place that upright names reach, with a small margin. */
export function uprightExtent(labels: UprightLabel[]): { top: number; bottom: number } {
  const extent = { top: 0, bottom: 0 };
  const add = (top: number, bottom: number) => {
    extent.top = Math.min(extent.top, top);
    extent.bottom = Math.max(extent.bottom, bottom);
  };
  for (const { chips, more } of labels) {
    for (const { y, length } of chips) add(y - 6, y + length + 6);
    // The count of further names, centered on this height.
    if (more) add(more.y - 10, more.y + 10);
  }
  return extent;
}
