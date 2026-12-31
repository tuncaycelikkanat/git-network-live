import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import {
  axisText,
  buildTimeAxis,
  clampViewport,
  commitAt,
  commitOnNextRail,
  commitsBetween,
  commitsByColumn,
  fitText,
  fitViewport,
  formatDay,
  labelHeight,
  latestViewport,
  nodeRadius,
  OVERVIEW_ZOOM,
  lineWeight,
  placeRailNames,
  placeRefLabels,
  subjectRoom,
  type AxisTick,
  type GraphLayout,
  type LayoutNode,
  type RailName,
  type RefChip,
  type RefLabel,
} from '../src/graphLayout';
import type { BranchForecast, Commit, LineCounts, Viewport } from '../src/types';
import type { NetworkCanvasProps } from './contracts';
import { MinusIcon, PlusIcon } from './components/Icons';
import {
  arrowHeads,
  backdrop,
  DEFAULT_GRAPH_STYLE,
  distantStreams,
  edgePainter,
  labelClass,
  nodeArt,
  nodeOutline,
  PAGE_INK,
  namesBelow,
  placeUprightLabels,
  styleSpec,
  UPRIGHT_WIDTH,
  usesUprightLabels,
  type EdgePaint,
  type Outline,
  type StyleScene,
  type UprightLabel,
} from './graphStyles';
import { clamp, formatDate, shortSha } from './utils';
import { MarkView } from './components/MarkView';
import { measureMono, measureText } from './measure';
import './canvas.css';

/** The scene is drawn this far past every edge, and redrawn once a pan has used up half of it. */
const OVERSCAN = 320;
const ANCHOR_STEP = 320;
const DRAG_THRESHOLD = 4;
const SUBJECT_ZOOM = 1.6;

type Size = { width: number; height: number };

const nodeLabels = new WeakMap<LayoutNode, string>();

function nodeLabel(node: LayoutNode): string {
  let label = nodeLabels.get(node);
  if (label === undefined) {
    label = [node.subject, node.authorName, formatDay(node.date), ...node.refs].join(', ');
    nodeLabels.set(node, label);
  }
  return label;
}

const conflictTitle = (files: string[]) =>
  `Merging would conflict${files.length > 0 ? ` in:\n${files.slice(0, 12).join('\n')}` : ''}${
    files.length > 12 ? `\nand ${files.length - 12} more` : ''
  }`;

/** The nearest whole pixel of the screen, which is not a whole CSS pixel on scaled displays. */
const snap = (value: number) => {
  const ratio = window.devicePixelRatio || 1;
  return Math.round(value * ratio) / ratio;
};

const same = (a: Viewport, b: Viewport) => a.x === b.x && a.y === b.y && a.k === b.k;

/* ---------- edges ---------- */

interface EdgeLayerProps {
  scene: StyleScene;
  /** Thick lines get thinner when zoomed out. */
  weight: number;
  /** Width of a commit in the overview. */
  dotSize: number;
  isDim: ((node: LayoutNode) => boolean) | null;
  /** During a search every line steps back, so that the matching commits stand out. */
  dimAll: boolean;
  overview: boolean;
  /** Hides connectors behind the branches when they are too dense to follow. */
  faint: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** One path per color keeps the element count independent of the number of commits. */
const EdgeLayer = memo(function EdgeLayer({
  scene,
  weight,
  dotSize,
  isDim,
  dimAll,
  overview,
  faint,
  minX,
  maxX,
  minY,
  maxY,
}: EdgeLayerProps) {
  const { layout, dark } = scene;
  const paths = useMemo(() => {
    const groups = new Map<string, { key: string; color: string; className: string; paint?: EdgePaint; d: string[] }>();
    const add = (className: string, color: string, d: string, paint?: EdgePaint) => {
      const key = `${className}${color}${paint ? `/${paint.width}/${paint.opacity ?? ''}` : ''}`;
      const group = groups.get(key);
      if (group) group.d.push(d);
      else groups.set(key, { key, color, className, paint, d: [d] });
    };
    const paintOf = edgePainter(scene);
    for (const edge of layout.edges) {
      const from = layout.nodes.get(edge.from);
      const to = layout.nodes.get(edge.to);
      if (!from || !to) continue;
      // Long edges stay visible even when both of their commits are off-screen.
      if (Math.max(from.x, to.x) < minX || Math.min(from.x, to.x) > maxX) continue;
      if (Math.max(from.y, to.y) < minY || Math.min(from.y, to.y) > maxY) continue;
      const dim = dimAll || (isDim !== null && isDim(from) && isDim(to));
      const crossing = edge.kind !== 'straight';
      const className = `${crossing ? (faint ? 'is-faint' : 'is-crossing') : ''}${dim ? ' is-dim' : ''}`;
      // From far away every style is the same thin line.
      const paint = overview && !(scene.id === 'river' && !paintOf(edge)) ? undefined : paintOf(edge);
      if (paint !== null) add(className, paint?.color ?? (dark ? edge.color : edge.colorLight), edge.path, paint);
    }
    for (const stub of layout.stubs) {
      if (stub.x < minX || stub.x - 30 > maxX) continue;
      add('is-stub', dark ? stub.color : stub.colorLight, `M ${stub.x} ${stub.y} h -30`);
    }
    if (overview) {
      for (const { color, d, nodes } of distantStreams(scene))
        add(dimAll || (isDim !== null && nodes.every(isDim)) ? ' is-dim' : '', color, d);
      for (const node of layout.nodes.values()) {
        const dim = isDim !== null && isDim(node);
        add(`is-dots${dim ? ' is-dim' : ''}`, dark ? node.railColor : node.railColorLight, `M${node.x} ${node.y}h0`);
      }
    }
    // Connectors first, then branches, then dots.
    const depth = (name: string) =>
      name.startsWith('is-dots') ? 2 : name.startsWith('is-faint') || name.startsWith('is-crossing') ? 0 : 1;
    return Array.from(groups.values(), (group) => ({ ...group, d: group.d.join('') })).sort(
      (a, b) => depth(a.className) - depth(b.className) || Number(b.d.length) - Number(a.d.length),
    );
  }, [scene, isDim, dimAll, overview, faint, minX, maxX, minY, maxY]);

  return (
    <>
      {paths.map((path) => (
        <path
          key={path.key}
          className={path.className}
          stroke={path.color}
          d={path.d}
          style={
            path.className.startsWith('is-dots')
              ? { strokeWidth: dotSize }
              : path.paint && {
                  strokeWidth: path.paint.width > 3 ? path.paint.width * weight : path.paint.width,
                  strokeLinecap: path.paint.round ? 'round' : undefined,
                  opacity: path.className.includes('is-dim') ? undefined : path.paint.opacity,
                }
          }
        />
      ))}
    </>
  );
});

/* ---------- commits and labels ---------- */

interface NodeProps {
  node: LayoutNode;
  x: number;
  y: number;
  r: number;
  k: number;
  scene: StyleScene;
  head: boolean;
  dim: boolean;
  selected: boolean;
  compare: 'A' | 'B' | null;
  hovered: boolean;
  match: boolean;
  tabStop: boolean;
}

/** A line around a commit that follows its shape. */
function Ring({ kind, outline, r, gap }: { kind: string; outline: Outline | null; r: number; gap: number }) {
  const className = `canvas-ring is-${kind}`;
  if (!outline) return <circle className={className} r={r + gap} />;
  const { x, y, width, height, rx } = outline;
  return (
    <rect
      className={className}
      x={x - gap}
      y={y - gap}
      width={width + gap * 2}
      height={height + gap * 2}
      rx={rx && rx + gap / 2}
    />
  );
}

const CommitNode = memo(function CommitNode({
  node,
  x,
  y,
  r,
  k,
  scene,
  head,
  dim,
  selected,
  compare,
  hovered,
  match,
  tabStop,
}: NodeProps) {
  const outline = nodeOutline(scene, node, k);
  const art = nodeArt(scene, node, k);
  const ring = (kind: string, gap: number) => <Ring kind={kind} outline={outline} r={r} gap={gap} />;
  return (
    <g
      data-node={node.sha}
      className={`canvas-node${head ? ' is-head' : ''}${dim ? ' is-dim' : ''}`}
      transform={`translate(${Math.round(x)} ${Math.round(y)})`}
      role="button"
      tabindex={tabStop ? 0 : -1}
      aria-label={`${nodeLabel(node)}${head ? ', HEAD' : ''}${compare ? `, compare ${compare}` : ''}`}
      aria-pressed={selected}
    >
      {match && ring('match', 7)}
      {compare && ring('compare', selected ? 7 : 3.5)}
      {selected && ring('selected', 3.5)}
      {hovered && !selected && !compare && ring('hover', 3)}
      {ring('focus', 5.5)}
      {/* A dimmed commit still hides the lines that run behind it. */}
      {dim && !outline && <circle className="canvas-base" r={r} />}
      {dim && outline && <rect className="canvas-base" {...outline} />}
      <g className="canvas-marks" transform={art.scale === 1 ? undefined : `scale(${art.scale})`}>
        {art.marks.map((mark, index) => (
          <MarkView key={index} mark={mark} />
        ))}
      </g>
    </g>
  );
});

function Chip({
  chip,
  sha,
  x,
  y,
  color,
  height,
  className = '',
}: {
  chip: RefChip;
  sha: string;
  x: number;
  y: number;
  color: string;
  height: number;
  className?: string;
}) {
  const state = chip.current ? 'is-current' : `is-${chip.kind}`;
  const textX = chip.kind === 'tag' ? 17 : 7;
  return (
    <g
      className={`canvas-chip ${state} ${className}`}
      style={{ '--rail': color }}
      transform={`translate(${Math.round(x)} ${Math.round(y - height / 2)})`}
      data-sha={sha}
      data-ref={chip.name}
      data-kind={chip.kind}
    >
      <title>{chip.conflictFiles ? `${chip.name}\n${conflictTitle(chip.conflictFiles)}` : chip.name}</title>
      <rect x="0.5" y="0.5" width={chip.width - 1} height={height - 1} rx="4" />
      {chip.kind === 'tag' && <path className="canvas-chip-tag" d={`M5.5 ${height / 2 - 3.5}h4l4 3.5-4 3.5h-4z`} />}
      <text x={textX} y={height / 2}>
        {chip.text}
      </text>
      {chip.conflictFiles && (
        <path
          className="canvas-chip-warning"
          d={`M${chip.width - 11} ${height / 2 - 4.5}l5 9h-10zM${chip.width - 11} ${height / 2 - 1}v2`}
        />
      )}
    </g>
  );
}

function RefLabelView({ label, node, dark, dim, height }: LabelViewProps) {
  const color = dark ? node.railColor : node.railColorLight;
  let x = label.x;
  return (
    <>
      {label.chips.map((chip) => {
        const at = x;
        x += chip.width + 4;
        return (
          <Chip
            key={chip.name}
            className={label.inferred ? 'is-inferred' : ''}
            chip={chip}
            sha={label.sha}
            x={at}
            y={label.y}
            color={color}
            height={height}
          />
        );
      })}
      {label.hidden.length > 0 && !label.inferred && (
        <g
          className="canvas-chip is-more"
          transform={`translate(${Math.round(x)} ${Math.round(label.y - height / 2)})`}
          data-sha={label.sha}
        >
          <title>{label.hidden.join('\n')}</title>
          <rect x="0.5" y="0.5" width="25" height={height - 1} rx="2" />
          <text x="13" y={height / 2} text-anchor="middle">
            +{label.hidden.length}
          </text>
        </g>
      )}
      {label.subject && (
        <text className={`canvas-subject${dim ? ' is-dim' : ''}`} x={label.subject.x} y={label.subject.y ?? label.y}>
          {label.subject.text}
        </text>
      )}
    </>
  );
}

function UprightLabelView({ label, node, dark }: { label: UprightLabel; node: LayoutNode; dark: boolean }) {
  const color = dark ? node.railColor : node.railColorLight;
  const half = UPRIGHT_WIDTH / 2;
  return (
    <>
      {label.chips.map(({ chip, x, y, length }) => (
        <g
          key={chip.name}
          className={`canvas-chip is-upright ${chip.current ? 'is-current' : `is-${chip.kind}`}`}
          style={{ '--rail': color }}
          transform={`translate(${Math.round(x)} ${Math.round(y)})`}
          data-sha={label.sha}
          data-ref={chip.name}
          data-kind={chip.kind}
        >
          <title>{chip.conflictFiles ? `${chip.name}\n${conflictTitle(chip.conflictFiles)}` : chip.name}</title>
          <line y1={-6} y2={length + 6} stroke={color} />
          <rect x={-half + 0.5} y="0.5" width={UPRIGHT_WIDTH - 1} height={length - 1} rx="4" />
          <text transform={`translate(0 ${(length - (chip.conflictFiles ? 14 : 0)) / 2}) rotate(90)`}>{chip.text}</text>
          {chip.conflictFiles && (
            <path className="canvas-chip-warning" d={`M0 ${length - 15}l5 9h-10zM0 ${length - 11.5}v2`} />
          )}
        </g>
      ))}
      {label.more && (
        <g
          className="canvas-chip is-more"
          transform={`translate(${Math.round(label.more.x)} ${Math.round(label.more.y)})`}
          data-sha={label.sha}
        >
          <title>{label.hidden.join('\n')}</title>
          <rect x="-11.5" y="-7.5" width="23" height="15" rx="3" />
          <text text-anchor="middle">+{label.hidden.length}</text>
        </g>
      )}
    </>
  );
}

interface LabelViewProps {
  label: RefLabel;
  node: LayoutNode;
  dark: boolean;
  dim: boolean;
  height: number;
}

/* ---------- scene ---------- */

interface SceneProps {
  scene: StyleScene;
  measure: (text: string) => number;
  labels: RefLabel[];
  uprightLabels: UprightLabel[];
  k: number;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  selectedSha: string | null;
  compareA: string | null;
  compareB: string | null;
  hoveredSha: string | null;
  activeMatch: string | null;
  tabStop: string | null;
  isDim: ((node: LayoutNode) => boolean) | null;
  searching: boolean;
  bandFill: string;
  bandLine: string;
}

/** Everything that moves with a pan. Panning alone never renders this again. */
const Scene = memo(function Scene({
  scene,
  measure,
  labels,
  uprightLabels,
  k,
  anchorX,
  anchorY,
  width,
  height,
  selectedSha,
  compareA,
  compareB,
  hoveredSha,
  activeMatch,
  tabStop,
  isDim,
  searching,
  bandFill,
  bandLine,
}: SceneProps) {
  const { layout, dark, headSha } = scene;
  const overview = k < OVERVIEW_ZOOM;
  const r = nodeRadius(k);
  const left = -anchorX - OVERSCAN;
  const right = -anchorX + width + OVERSCAN;
  const top = -anchorY - OVERSCAN;
  const bottom = -anchorY + height + OVERSCAN;

  const nodes = useMemo(() => {
    const pinned = [headSha, tabStop, selectedSha, compareA, compareB, activeMatch, overview ? hoveredSha : null];
    const shown = new Set<LayoutNode>();
    if (!overview) {
      for (const node of commitsBetween(layout, (left - 20) / k, (right + 20) / k)) {
        if (node.y * k > top - 20 && node.y * k < bottom + 20) shown.add(node);
      }
    }
    for (const sha of pinned) {
      const node = sha ? layout.nodes.get(sha) : undefined;
      if (node) shown.add(node);
    }
    return Array.from(shown);
  }, [
    layout,
    k,
    left,
    right,
    top,
    bottom,
    headSha,
    tabStop,
    selectedSha,
    compareA,
    compareB,
    activeMatch,
    overview && hoveredSha,
  ]);

  const arrows = useMemo(
    () =>
      arrowHeads(scene, k, (edge) => {
        const x = (layout.nodes.get(edge.to)?.x ?? 0) * k;
        return x > left && x < right;
      }),
    [scene, k, left, right],
  );
  const shapes = useMemo(() => backdrop(scene, k, left, right), [scene, k, left, right]);
  const showSubjects = k >= SUBJECT_ZOOM && uprightLabels.length === 0 && scene.id !== 'cards';

  return (
    <svg
      className="network-svg"
      style={{ left: -OVERSCAN, top: -OVERSCAN }}
      width={width + OVERSCAN * 2}
      height={height + OVERSCAN * 2}
    >
      <g transform={`translate(${anchorX + OVERSCAN} ${anchorY + OVERSCAN})`}>
        {layout.mode === 'author' &&
          layout.lanes.map((lane) => {
            const y = (lane.yStart ?? 0) * k;
            const band = (lane.height ?? layout.laneHeight) * k;
            return (
              <g key={lane.key}>
                {lane.index % 2 === 1 && <rect x={left} y={y} width={right - left} height={band} fill={bandFill} />}
                <line x1={left} x2={right} y1={y + band} y2={y + band} stroke={bandLine} />
              </g>
            );
          })}
        {layout.gaps.map((gap) => {
          const x = Math.round(((gap.minX + gap.maxX) / 2) * k) + 0.5;
          if (overview || x < left || x > right) return null;
          return <line key={gap.minX} className="canvas-break" x1={x} x2={x} y1={top} y2={bottom} />;
        })}
        <g className="canvas-edges" transform={`scale(${k})`}>
          <EdgeLayer
            scene={scene}
            weight={lineWeight(k)}
            dotSize={r * 2}
            isDim={isDim}
            dimAll={searching}
            overview={overview}
            faint={k < 0.12}
            // The overview draws the whole history once, so zooming there only changes the scale.
            minX={overview ? -Infinity : left / k}
            maxX={overview ? Infinity : right / k}
            minY={overview ? -Infinity : top / k}
            maxY={overview ? Infinity : bottom / k}
          />
        </g>
        <g className={searching || isDim ? 'canvas-backdrop is-dim' : 'canvas-backdrop'}>
          {shapes.map(({ key, ...mark }) => (
            <MarkView key={key} mark={mark} />
          ))}
          {arrows.map(({ color, d }) => (
            <path key={color} fill={color} d={d} />
          ))}
        </g>
        {showSubjects &&
          nodes.map((node) => {
            // Below a merge the next branch flows away, so there is no room for text.
            if (isDim?.(node) || (scene.id === 'river' && node.isMerge)) return null;
            if (labels.some((label) => label.sha === node.sha && label.subject)) return null;
            const room = subjectRoom(layout, node, k);
            const text = room >= 48 ? fitText(node.subject, room, measure) : '';
            return (
              text && (
                <text key={node.sha} className="canvas-subject" x={node.x * k + r + 3} y={node.y * k + 10}>
                  {text}
                </text>
              )
            );
          })}
        {nodes.map((node) => (
          <CommitNode
            key={node.sha}
            node={node}
            x={node.x * k}
            y={node.y * k}
            r={overview ? 4 : r}
            k={k}
            scene={scene}
            head={node.sha === headSha}
            dim={isDim !== null && isDim(node) && node.sha !== selectedSha}
            selected={node.sha === selectedSha}
            compare={node.sha === compareA ? 'A' : node.sha === compareB ? 'B' : null}
            hovered={node.sha === hoveredSha}
            match={node.sha === activeMatch}
            tabStop={node.sha === tabStop}
          />
        ))}
        {uprightLabels.map((label) => {
          const node = layout.nodes.get(label.sha)!;
          if (node.x * k < left - 20 || node.x * k > right + 20) return null;
          return <UprightLabelView key={label.sha} label={label} node={node} dark={dark} />;
        })}
        {labels.map((label) => {
          if (label.x > right || label.x + label.width + 300 < left) return null;
          if (label.y < top - 20 || label.y > bottom + 20) return null;
          return (
            <RefLabelView
              key={label.sha}
              label={label}
              node={layout.nodes.get(label.sha)!}
              dark={dark}
              dim={isDim?.(layout.nodes.get(label.sha)!) ?? false}
              height={labelHeight(k)}
            />
          );
        })}
      </g>
    </svg>
  );
});

const ACTIVITY_HEIGHT = 40;

const changedLines = (scene: StyleScene, sha: string) => {
  const [added, deleted] = scene.sizes?.[sha] ?? [0, 0];
  return added + deleted;
};
/** A merge brings no work of its own. */
const hasBar = (scene: StyleScene, node: LayoutNode) => !node.isMerge && changedLines(scene, node.sha) > 0;

/** Changed lines of every commit, below the commit itself. */
const Activity = memo(function Activity({
  scene,
  k,
  anchorX,
  width,
}: {
  scene: StyleScene;
  k: number;
  anchorX: number;
  width: number;
}) {
  const paths = new Map<string, string>();
  for (const node of commitsBetween(scene.layout, (-anchorX - OVERSCAN) / k, (-anchorX + width + OVERSCAN) / k)) {
    if (!hasBar(scene, node)) continue;
    const lines = changedLines(scene, node.sha);
    const height = Math.min(ACTIVITY_HEIGHT - 18, 2 + Math.log2(1 + lines) * 1.8);
    const color = scene.dark ? node.railColor : node.railColorLight;
    paths.set(
      color,
      `${paths.get(color) ?? ''}M${Math.round(node.x * k + anchorX + OVERSCAN)} ${ACTIVITY_HEIGHT}v${-height}`,
    );
  }
  return (
    <svg style={{ left: -OVERSCAN }} width={width + OVERSCAN * 2} height={ACTIVITY_HEIGHT}>
      {Array.from(paths, ([color, d]) => (
        <path key={color} d={d} stroke={color} stroke-width={clamp(k * 18, 1, 18)} />
      ))}
    </svg>
  );
});

function LineCount({ lines: [added, deleted] }: { lines: LineCounts }) {
  return (
    <span className="canvas-tip-lines">
      <b className="is-added">+{added.toLocaleString()}</b> <b className="is-deleted">−{deleted.toLocaleString()}</b>{' '}
      {added + deleted === 1 ? 'line' : 'lines'}
    </span>
  );
}

function RailNames({
  layout,
  names,
  viewport,
  dark,
  currentBranch,
  forecasts,
}: {
  layout: GraphLayout;
  names: RailName[];
  viewport: Viewport;
  dark: boolean;
  currentBranch: string | null;
  forecasts: Record<string, BranchForecast>;
}) {
  const height = labelHeight(viewport.k);
  return (
    <svg className="canvas-names">
      {names.map(({ segment, x, y, width, text }) => {
        const node = layout.nodes.get(segment.sha);
        const name = segment.label!;
        const forecast = segment.inferred ? undefined : forecasts[name];
        const conflictFiles = forecast?.status === 'conflict' ? forecast.files : null;
        return (
          <Chip
            key={`${segment.sha}`}
            className={segment.inferred ? 'is-inferred' : ''}
            chip={{
              name,
              kind: node?.refKinds?.[name] ?? 'local',
              text,
              width: width + (conflictFiles ? 14 : 0),
              current: !segment.inferred && name === currentBranch,
              conflictFiles,
            }}
            sha={segment.sha}
            x={x + viewport.x}
            y={y + viewport.y}
            height={height}
            color={dark ? segment.color : segment.colorLight}
          />
        );
      })}
      {layout.mode === 'author' &&
        layout.lanes.map((lane) => {
          const text = fitText(lane.name, 150, measureText);
          return (
            <g
              key={lane.key}
              className="canvas-chip is-lane"
              transform={`translate(4 ${Math.round((lane.yStart ?? 0) * viewport.k + viewport.y) + 2})`}
            >
              <title>{lane.name}</title>
              <rect width={Math.ceil(measureText(text)) + 12} height={height} />
              <rect
                className="canvas-chip-line"
                style={{ fill: dark ? lane.color : lane.colorLight }}
                width="2.5"
                height={height}
                rx="1"
              />
              <text x="7" y={height / 2}>
                {text}
              </text>
            </g>
          );
        })}
    </svg>
  );
}

/** Width of the date held at the left end of the axis. */
const AXIS_NOW_WIDTH = 92;
/** Width of the button before it. */
const AXIS_MORE_WIDTH = 126;

const AxisTicks = memo(function AxisTicks({ ticks, offset }: { ticks: AxisTick[]; offset: number }) {
  return (
    <>
      {ticks.map((tick) => (
        <span
          key={`${tick.kind}${tick.x}`}
          className={`canvas-axis-${tick.kind}`}
          style={{ left: `${Math.round(tick.x + offset)}px` }}
          title={tick.kind === 'gap' ? `No commits for ${axisText(tick)}` : formatDay(tick.date)}
        >
          {axisText(tick)}
        </span>
      ))}
    </>
  );
});

/* ---------- canvas ---------- */

export const NetworkCanvas = memo(function NetworkCanvas({
  layout,
  viewport,
  onViewportChange,
  onSizeChange,
  commits,
  headSha,
  currentBranch,
  selectedSha,
  compareA,
  compareB,
  hoveredSha,
  matches,
  activeMatch,
  reveal,
  forecasts,
  highlightedAuthor,
  dark,
  palette,
  showTags,
  onSelect,
  onOpenDetails,
  onHover,
  onMenu,
  hasMore,
  loadingMore,
  onLoadMore,
  latestToken,
  graphStyle = DEFAULT_GRAPH_STYLE,
  wheel = 'move',
  sizes = null,
}: NetworkCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 900, height: 600 });
  const [measured, setMeasured] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focusedSha, setFocusedSha] = useState<string | null>(null);
  const [tipSha, setTipSha] = useState<string | null>(null);
  /** The commit whose bar in the strip of changed lines is under the pointer. */
  const [barSha, setBarSha] = useState<string | null>(null);

  // Several input events can arrive before the parent renders again, so they build on this copy.
  const live = useRef(viewport);
  const untouched = viewport.x === 0 && viewport.y === 0 && viewport.k === 1;
  /** Keeps the view on the newest commits, or fitted, through resizes and reloads until the user moves it. */
  const follow = useRef<'latest' | 'fit' | null>(untouched ? 'latest' : null);
  const rendered = useRef(viewport);
  if (rendered.current !== viewport) {
    // The minimap moved the view.
    if (!same(live.current, viewport)) follow.current = null;
    rendered.current = viewport;
    live.current = viewport;
  }

  const move = useCallback(
    (next: Viewport, following: 'latest' | 'fit' | null = null) => {
      follow.current = following;
      const clamped = clampViewport(next, layout, size);
      if (same(clamped, live.current)) return;
      live.current = clamped;
      onViewportChange(clamped);
    },
    [layout, size, onViewportChange],
  );

  const goTo = useCallback(
    (target: 'latest' | 'fit') => {
      if (layout.nodes.size === 0) return;
      move(target === 'fit' ? fitViewport(layout, size) : latestViewport(layout, size, headSha), target);
    },
    [layout, size, headSha, move],
  );

  const show = useCallback(
    (sha: string, ifHidden: boolean) => {
      const node = layout.nodes.get(sha);
      if (!node) return;
      const { x, y, k } = live.current;
      const sx = node.x * k + x;
      const sy = node.y * k + y;
      const near = (
        value: number,
        low: number,
        high: number,
        length: number,
        marginLow: number,
        marginHigh: number,
      ) => {
        if (value >= low && value <= high) return ifHidden ? 0 : length / 2 - value;
        // A short hop keeps the surroundings in place; a long jump centers the commit.
        if (value < low - length / 2 || value > high + length / 2) return length / 2 - value;
        return value < low ? low + marginLow - value : high - marginHigh - value;
      };
      const dx = near(sx, 20, size.width - 20, size.width, 80, 120);
      const dy = near(sy, 26, size.height - 20, size.height, 16, 32);
      if (dx !== 0 || dy !== 0) move({ x: x + dx, y: y + dy, k });
    },
    [layout, size, move],
  );

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      setMeasured(true);
      setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => onSizeChange(size), [size, onSizeChange]);

  const previous = useRef({ layout, size });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { layout, size };
    if (!measured || layout.nodes.size === 0) return;
    if (follow.current) {
      goTo(follow.current);
      return;
    }
    let next = live.current;
    const { k } = next;
    if (before.layout !== layout) {
      // Older commits are added on the left. Hold on to a commit near the center so that nothing jumps.
      const centerX = (before.size.width / 2 - next.x) / next.k;
      const centerY = (before.size.height / 2 - next.y) / k;
      let anchor: LayoutNode | undefined;
      let distance = Infinity;
      for (const node of before.layout.nodes.values()) {
        const d = Math.hypot(node.x - centerX, node.y - centerY);
        if (d < distance && layout.nodes.has(node.sha)) [anchor, distance] = [node, d];
      }
      if (!anchor) {
        goTo('latest');
        return;
      }
      const moved = layout.nodes.get(anchor.sha)!;
      next = { x: next.x + (anchor.x - moved.x) * next.k, y: next.y + (anchor.y - moved.y) * k, k: next.k };
    }
    const selected = selectedSha ? before.layout.nodes.get(selectedSha) : undefined;
    const sx = selected ? selected.x * live.current.k + live.current.x : -1;
    const sy = selected ? selected.y * k + live.current.y : -1;
    move(next);
    // Opening the details panel shrinks the graph. Do not let it cover the commit it describes.
    if (selected && sx >= 0 && sy >= 0 && sx <= before.size.width && sy <= before.size.height) show(selected.sha, true);
  }, [layout, size, measured]);

  const tokens = useRef({ latestToken });
  useEffect(() => {
    if (tokens.current.latestToken !== latestToken) goTo('latest');
    tokens.current = { latestToken };
  }, [latestToken]);

  // A request left over from before this view was opened counts only if it is still the selection.
  const revealed = useRef(reveal && reveal.sha !== selectedSha ? reveal.seq : null);
  useLayoutEffect(() => {
    if (!reveal || reveal.seq === revealed.current || !layout.nodes.has(reveal.sha)) return;
    revealed.current = reveal.seq;
    show(reveal.sha, reveal.ifHidden);
  }, [reveal, layout]);

  const zoomAt = useCallback(
    (factor: number, px = size.width / 2, py = size.height / 2) => {
      const { x, y, k: old } = live.current;
      const { k } = clampViewport({ x, y, k: old * factor }, layout, size);
      const worldX = (px - x) / old;
      const worldY = (py - y) / old;
      move({ x: px - worldX * k, y: py - worldY * k, k });
    },
    [layout, size, move],
  );

  /* ---------- pointer ---------- */

  const drag = useRef<{ x: number; y: number; from: Viewport; active: boolean } | null>(null);
  const dragged = useRef(false);

  const commitUnder = (event: MouseEvent): string | null => {
    const target = event.target as Element;
    const owner = target.closest?.('[data-node], [data-sha]');
    if (owner) return owner.getAttribute('data-node') ?? owner.getAttribute('data-sha');
    if (target.closest?.('.canvas-tools')) return null;
    const rect = containerRef.current!.getBoundingClientRect();
    const { x, y, k } = live.current;
    const hit = commitAt(layout, k, event.clientX - rect.left - x, event.clientY - rect.top - y, nodeRadius(k) + 5);
    return hit?.sha ?? null;
  };

  const handlePointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (event.button > 1 || (event.target as Element).closest('.canvas-tools')) return;
    drag.current = { x: event.clientX, y: event.clientY, from: live.current, active: false };
  };

  const handlePointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) {
      const sha = commitUnder(event);
      if (sha !== hoveredSha) onHover(sha);
      if (sha !== tipSha) setTipSha(null);
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      start.active = true;
      dragged.current = true;
      setDragging(true);
      setTipSha(null);
      try {
        // Capturing earlier would send the click of a plain press to this element instead of the commit.
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Without capture the drag still works inside the canvas.
      }
    }
    move({ x: start.from.x + dx, y: start.from.y + dy, k: live.current.k });
  };

  const endDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The pointer was never captured.
    }
  };

  const handleWheel = (event: JSX.TargetedWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    let dx = event.deltaX * unit;
    let dy = event.deltaY * unit;
    // Sideways movement can only mean moving, and Shift is how a plain mouse asks for it.
    const sideways = event.shiftKey || Math.abs(dx) > Math.abs(dy);
    if (event.ctrlKey || event.metaKey || (wheel === 'zoom' && !sideways)) {
      const rect = event.currentTarget.getBoundingClientRect();
      // Pinches arrive as many small steps, wheel notches as one of about 100.
      const speed = Math.abs(dy) < 40 ? 0.01 : 0.0022;
      zoomAt(Math.exp(-dy * speed), event.clientX - rect.left, event.clientY - rect.top);
      return;
    }
    const fitsVertically = layout.height * live.current.k <= size.height;
    if (dx === 0 && (event.shiftKey || fitsVertically)) [dx, dy] = [dy, 0];
    const { x, y, k } = live.current;
    move({ x: x - dx, y: y - dy, k });
  };

  const handleClick = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    if (dragged.current) return;
    const sha = commitUnder(event);
    if (!sha) return;
    onSelect(sha, event.ctrlKey || event.metaKey);
    focusCommit(sha);
  };

  const commitBySha = useMemo(() => new Map(commits.map((commit) => [commit.sha, commit])), [commits]);
  const menuKeyAt = useRef(-Infinity);

  const handleContextMenu = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    const chip = (event.target as Element).closest?.('[data-ref]');
    const sha = commitUnder(event);
    const commit = sha ? commitBySha.get(sha) : undefined;
    event.preventDefault();
    // Browsers follow the menu key with an event of their own.
    if (performance.now() - menuKeyAt.current < 400) return;
    if (!commit) return;
    setTipSha(null);
    const name = chip?.getAttribute('data-ref');
    const kind = chip?.getAttribute('data-kind');
    if (name && commit.refs.includes(name) && (kind === 'local' || kind === 'remote' || kind === 'tag')) {
      onMenu({ type: 'ref', ref: { name, kind, sha: commit.sha }, commit }, event.clientX, event.clientY);
    } else {
      onMenu({ type: 'commit', commit }, event.clientX, event.clientY);
    }
  };

  /* ---------- keyboard ---------- */

  const newestSha = useMemo(() => commitsByColumn(layout).at(-1)?.sha ?? null, [layout]);
  const tabStop =
    [focusedSha, selectedSha, headSha].find((sha): sha is string => sha !== null && layout.nodes.has(sha)) ?? newestSha;
  /** A commit that gets focus as soon as it is drawn. */
  const pendingFocus = useRef<string | null>(null);

  const focusNode = (sha: string): boolean => {
    const element = containerRef.current?.querySelector<SVGElement>(`g[data-node="${sha}"]`);
    element?.focus({ preventScroll: true });
    return element != null;
  };

  const focusCommit = (sha: string) => {
    setFocusedSha(sha);
    pendingFocus.current = focusNode(sha) ? null : sha;
  };

  useLayoutEffect(() => {
    if (pendingFocus.current && focusNode(pendingFocus.current)) pendingFocus.current = null;
  });

  useEffect(() => setFocusedSha(selectedSha), [selectedSha]);

  const childrenBySha = useMemo(() => {
    const map = new Map<string, Commit[]>();
    for (const commit of commits) {
      for (const parent of commit.parents) {
        const list = map.get(parent);
        if (list) list.push(commit);
        else map.set(parent, [commit]);
      }
    }
    return map;
  }, [commits]);

  const neighbour = (node: LayoutNode, key: string): LayoutNode | null | undefined => {
    const shown = (list: Commit[]) =>
      list.map((commit) => layout.nodes.get(commit.sha)).filter((item): item is LayoutNode => item !== undefined);
    switch (key) {
      case 'ArrowLeft':
        return commitBySha
          .get(node.sha)
          ?.parents.map((sha) => layout.nodes.get(sha))
          .find((item) => item !== undefined);
      case 'ArrowRight': {
        const children = shown(childrenBySha.get(node.sha) ?? []).sort((a, b) => a.x - b.x);
        return children.find((child) => child.y === node.y) ?? children[0];
      }
      case 'ArrowUp':
        return commitOnNextRail(layout, node, -1);
      case 'ArrowDown':
        return commitOnNextRail(layout, node, 1);
      case 'Home':
        return commitsByColumn(layout)[0];
      default:
        return commitsByColumn(layout).at(-1);
    }
  };

  const handleKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const sha = (event.target as Element).closest?.('[data-node]')?.getAttribute('data-node');
    const node = sha ? layout.nodes.get(sha) : undefined;
    const used = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const centerOnNode = (factor: number) => {
      if (!node) return zoomAt(factor);
      const { x, y, k } = live.current;
      zoomAt(factor, clamp(node.x * k + x, 0, size.width), clamp(node.y * k + y, 0, size.height));
    };
    if (event.key === '+' || event.key === '=') {
      used();
      centerOnNode(1.25);
      return;
    }
    if (event.key === '-') {
      used();
      centerOnNode(1 / 1.25);
      return;
    }
    if (event.key === '0') {
      used();
      centerOnNode(1 / live.current.k);
      return;
    }
    if (!node) return;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const commit = commitBySha.get(node.sha);
      if (!commit) return;
      used();
      menuKeyAt.current = performance.now();
      const rect = containerRef.current!.getBoundingClientRect();
      const { x, y, k } = live.current;
      onMenu(
        { type: 'commit', commit },
        rect.left + clamp(node.x * k + x, 0, size.width),
        rect.top + clamp(node.y * k + y + nodeRadius(k), 0, size.height),
      );
      return;
    }
    if (event.shiftKey) return;
    if (event.key === 'Enter') {
      used();
      onOpenDetails(node.sha);
    } else if (event.key === ' ') {
      used();
      onSelect(node.sha, true);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      used();
      const next = neighbour(node, event.key);
      if (!next || next === node) return;
      show(next.sha, true);
      focusCommit(next.sha);
      onSelect(next.sha, false);
    }
  };

  /* ---------- drawing ---------- */

  useEffect(() => {
    if (!hoveredSha || dragging) return;
    // Hovering in the list also sets hoveredSha; the card belongs to this pane's own pointer.
    if (!containerRef.current?.matches(':hover')) return;
    const timer = window.setTimeout(() => setTipSha(hoveredSha), 350);
    return () => window.clearTimeout(timer);
  }, [hoveredSha, dragging]);

  const isDim = useMemo(() => {
    if (!matches && highlightedAuthor === null) return null;
    return (node: LayoutNode) =>
      (matches !== null && !matches.has(node.sha)) ||
      (highlightedAuthor !== null && node.laneKey !== highlightedAuthor);
  }, [matches, highlightedAuthor]);

  const { k } = viewport;
  const spec = styleSpec(graphStyle);
  const measure = spec.mono ? measureMono : measureText;
  const scene = useMemo<StyleScene>(
    () => ({ id: graphStyle, layout, dark, ink: PAGE_INK, headSha, sizes: spec.sizes ? sizes : null, measure }),
    [graphStyle, layout, dark, headSha, spec.sizes && sizes, measure],
  );
  const upright = usesUprightLabels(graphStyle, k);
  const halfHeight = k >= 0.75 ? spec.halfHeight : undefined;
  const [labels, uprightLabels] = useMemo<[RefLabel[], UprightLabel[]]>(() => {
    const options = { k, headSha, currentBranch, showTags, forecasts, measure, halfHeight };
    return upright
      ? [[], placeUprightLabels(layout, options)]
      : [
          spec.below
            ? namesBelow(layout, placeRefLabels(layout, options), { k, measure })
            : placeRefLabels(layout, { ...options, above: spec.above && halfHeight !== undefined }),
          [],
        ];
  }, [layout, k, headSha, currentBranch, showTags, forecasts, measure, spec, halfHeight, upright]);
  const view = { k, left: -viewport.x, right: size.width - viewport.x };
  // Upright names already hang from their commits, so only a branch whose tip is out of view is named again.
  const names = placeRailNames(layout, labels, view, measure, halfHeight).filter(
    ({ segment }) =>
      (!upright || !segment.inferred) &&
      // Already named below the branch, unless that place is out of view.
      !(
        spec.below &&
        labels.some((l) => l.sha === segment.sha && l.x + l.width > view.left + 20 && l.x < view.right - 20)
      ),
  );

  const anchorX = Math.round(viewport.x / ANCHOR_STEP) * ANCHOR_STEP;
  const anchorY = Math.round(viewport.y / ANCHOR_STEP) * ANCHOR_STEP;

  const ticks = useMemo(() => buildTimeAxis(layout, k), [layout, k]);
  const firstDate = useMemo(() => {
    const visible = viewport.x < 0 ? commitsBetween(layout, -viewport.x / k, Infinity)[0] : undefined;
    return visible ? formatDay(visible.date) : null;
  }, [layout, viewport.x, k]);
  const axisLead = hasMore ? AXIS_MORE_WIDTH : 0;
  const axisStart = firstDate ? axisLead + AXIS_NOW_WIDTH : hasMore ? axisLead : -200;
  const firstTick = ticks.findIndex((tick) => tick.x - (tick.kind === 'gap' ? 48 : 0) + viewport.x >= axisStart);
  const lastTick = ticks.findIndex((tick) => tick.x + viewport.x > size.width);
  const shownTicks = useMemo(
    () => (firstTick < 0 ? [] : ticks.slice(firstTick, lastTick < 0 ? undefined : lastTick)),
    [ticks, firstTick, lastTick],
  );

  const handleStripMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (drag.current) return;
    const x = (event.clientX - event.currentTarget.getBoundingClientRect().left - viewport.x) / k;
    // Generous, because a small change makes a bar that is hard to hit.
    const reach = Math.max(30, 8 / k);
    let nearest: LayoutNode | null = null;
    for (const node of commitsBetween(layout, x - reach, x + reach)) {
      if (hasBar(scene, node) && (!nearest || Math.abs(node.x - x) < Math.abs(nearest.x - x))) nearest = node;
    }
    const sha = nearest?.sha ?? null;
    if (sha !== barSha) setBarSha(sha);
    if (sha !== hoveredSha) onHover(sha);
  };

  const tipFor = barSha ?? tipSha;
  const tipNode = tipFor && tipFor === hoveredSha && !dragging ? layout.nodes.get(tipFor) : undefined;
  const tipLines = tipNode && scene.sizes?.[tipNode.sha];
  const barNode = hoveredSha && !dragging ? layout.nodes.get(hoveredSha) : undefined;
  const tipX = tipNode ? tipNode.x * k + viewport.x : 0;
  const tipY = tipNode ? tipNode.y * k + viewport.y : 0;

  const colors = {
    '--graph-selected': palette.selectedRing,
    '--graph-compare': palette.compareRing,
    '--graph-warning': palette.yellow,
    '--graph-tag-bg': palette.tagBg,
    '--graph-tag-line': palette.tagStroke,
    '--graph-tag-fg': palette.tagFg,
  } as JSX.CSSProperties;

  return (
    <div className={`canvas-scroll ${labelClass(graphStyle)}${spec.mono ? ' is-mono' : ''}`} style={colors}>
      <div className="canvas-axis">
        <div
          className="canvas-axis-track"
          aria-hidden="true"
          style={{ transform: `translateX(${viewport.x - anchorX}px)` }}
        >
          <AxisTicks ticks={shownTicks} offset={anchorX} />
        </div>
        <div className="canvas-axis-lead">
          {hasMore && (
            <button type="button" style={{ width: `${AXIS_MORE_WIDTH}px` }} onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Load older commits'}
            </button>
          )}
          {firstDate && (
            <span className="canvas-axis-now" aria-hidden="true">
              {firstDate}
            </span>
          )}
        </div>
      </div>
      <div
        ref={containerRef}
        className={`canvas-viewport${dragging ? ' is-dragging' : ''}`}
        role="application"
        aria-label="Commit network. Arrow keys move between commits."
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => hoveredSha && !drag.current && onHover(null)}
        onWheel={handleWheel}
        onClick={handleClick}
        onDblClick={(event) => {
          const sha = commitUnder(event);
          if (sha) onOpenDetails(sha);
        }}
        onContextMenu={handleContextMenu}
        onKeyDown={handleKeyDown}
        onFocusIn={(event) => {
          const sha = (event.target as Element).getAttribute('data-node');
          if (!sha) return;
          setFocusedSha(sha);
          show(sha, true);
        }}
      >
        <div
          className="canvas-world"
          // Between two pixels every line and letter would be smeared over both.
          style={{ transform: `translate(${snap(viewport.x - anchorX)}px, ${snap(viewport.y - anchorY)}px)` }}
        >
          <Scene
            scene={scene}
            measure={measure}
            labels={labels}
            uprightLabels={uprightLabels}
            k={k}
            anchorX={anchorX}
            anchorY={anchorY}
            width={size.width}
            height={size.height}
            selectedSha={selectedSha}
            compareA={compareA}
            compareB={compareB}
            hoveredSha={hoveredSha}
            activeMatch={activeMatch}
            tabStop={tabStop}
            isDim={isDim}
            searching={matches !== null}
            bandFill={palette.bandEven}
            bandLine={palette.railGuide}
          />
        </div>
        <RailNames
          layout={layout}
          names={names}
          viewport={viewport}
          dark={dark}
          currentBranch={currentBranch}
          forecasts={forecasts}
        />

        {tipNode && (
          <div
            className={`canvas-tip${barSha ? ' is-bar' : ''}`}
            aria-hidden="true"
            style={{
              left: `${clamp(tipX + 14, 4, Math.max(4, size.width - 348))}px`,
              ...(barSha
                ? { bottom: '6px' }
                : tipY > size.height / 2
                  ? { bottom: `${size.height - tipY + 20}px` }
                  : { top: `${tipY + 20}px` }),
            }}
          >
            <strong>{tipNode.subject}</strong>
            <span>
              {tipNode.authorName}, {formatDate(tipNode.date)}, {shortSha(tipNode.sha)}
            </span>
            {tipLines && <LineCount lines={tipLines} />}
          </div>
        )}

        {layout.nodes.size === 0 && <div className="canvas-empty">No commits to show</div>}

        <div className="canvas-tools" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoomAt(1 / 1.25)} aria-label="Zoom out" title="Zoom out">
            <MinusIcon />
          </button>
          <span className="canvas-tools-value">{k < 0.095 ? (k * 100).toFixed(1) : Math.round(k * 100)}%</span>
          <button type="button" onClick={() => zoomAt(1.25)} aria-label="Zoom in" title="Zoom in">
            <PlusIcon />
          </button>
          <button type="button" onClick={() => goTo('fit')} title="Fit the whole graph">
            Fit
          </button>
        </div>
      </div>
      {spec.below && scene.sizes && (
        <div
          className="canvas-activity"
          aria-hidden="true"
          onPointerMove={handleStripMove}
          onPointerLeave={() => {
            setBarSha(null);
            if (barSha) onHover(null);
          }}
        >
          {barNode && (
            <div
              className="canvas-activity-mark"
              style={{ left: `${Math.round(barNode.x * k + viewport.x)}px`, width: `${clamp(k * 18, 1, 18) + 6}px` }}
            />
          )}
          <div style={{ transform: `translateX(${snap(viewport.x - anchorX)}px)` }}>
            <Activity scene={scene} k={k} anchorX={anchorX} width={size.width} />
          </div>
          <span>Changed lines</span>
        </div>
      )}
    </div>
  );
});
