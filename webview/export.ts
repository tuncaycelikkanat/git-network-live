import {
  axisText,
  buildTimeAxis,
  labelHeight,
  OVERVIEW_ZOOM,
  lineWeight,
  placeRailNames,
  placeRefLabels,
  type GraphLayout,
  type RefChip,
} from '../src/graphLayout';
import type { BranchForecast, LineCounts } from '../src/types';
import { EXPORT_LANE_MARGIN, getGraphPalette, GRAPH_FONT_FAMILY, type GraphPalette } from './theme';
import {
  arrowHeads,
  backdrop,
  DEFAULT_GRAPH_STYLE,
  distantStreams,
  edgePainter,
  isCute,
  labelClass,
  namesBelow,
  nodeArt,
  placeUprightLabels,
  styleSpec,
  UPRIGHT_WIDTH,
  uprightExtent,
  usesUprightLabels,
  type GraphStyleId,
  type Mark,
  type StyleScene,
  type UprightLabel,
} from './graphStyles';

function stripXmlControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    // Skip unpaired surrogates which are invalid in XML 1.0.
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += value[i];
  }
  return out;
}

function escapeXml(value: string): string {
  return stripXmlControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** `share` of the first hex color over the second. */
function mixColors(top: string, base: string, share: number): string {
  const parts = (hex: string) => {
    const full = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex;
    return [1, 3, 5].map((at) => parseInt(full.slice(at, at + 2), 16));
  };
  const below = parts(base);
  const mixed = parts(top).map((value, i) => Math.round(value * share + below[i] * (1 - share)));
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function safeColor(value: string, fallback: string): string {
  const trimmed = (value ?? '').trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed) ? trimmed : fallback;
}

export interface ExportOptions {
  dark?: boolean;
  palette?: GraphPalette;
  showTags?: boolean;
  headSha?: string | null;
  currentBranch?: string | null;
  forecasts?: Record<string, BranchForecast>;
  /** Zoom to draw at. Below 100% the picture simplifies the way the canvas does. */
  zoom?: number;
  /** The layout has to be prepared with `styleLayout` for the same style. */
  graphStyle?: GraphStyleId;
  sizes?: Record<string, LineCounts> | null;
}

const markup = ({ tag, attrs, text, children = [] }: Mark): string =>
  `<${tag}${Object.entries(attrs)
    .map(([name, value]) => ` ${name}="${escapeXml(String(value))}"`)
    .join('')}>${text === undefined ? children.map(markup).join('') : escapeXml(text)}</${tag}>`;

const AXIS_HEIGHT = 24;
const MONO_FONT_FAMILY = "ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";
const round = (value: number) => Math.round(value * 10) / 10;

export function buildSvg(layout: GraphLayout, options: ExportOptions = {}): string {
  const dark = options.dark !== false;
  const palette = options.palette ?? getGraphPalette(dark);
  const headSha = options.headSha ?? null;
  const k = options.zoom ?? 1;
  const overview = k < OVERVIEW_ZOOM;
  const pick = (item: { color: string; colorLight: string }) =>
    safeColor(dark ? item.color : item.colorLight, palette.accent);
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, extra = '') =>
    `<line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="${color}"${extra}/>`;
  const text = (x: number, y: number, value: string, fill: string, extra = '') =>
    `<text x="${round(x)}" y="${round(y)}" fill="${fill}" dominant-baseline="central"${extra}>${escapeXml(value)}</text>`;

  const id = options.graphStyle ?? DEFAULT_GRAPH_STYLE;
  const spec = styleSpec(id);
  const scene: StyleScene = {
    id,
    layout,
    dark,
    ink: {
      bg: palette.bg,
      fg: palette.fg,
      strong: palette.fgStrong,
      muted: palette.muted,
      accent: palette.accent,
    },
    headSha,
    sizes: options.sizes ?? null,
  };
  const halfHeight = k >= 0.75 ? spec.halfHeight : undefined;
  const labelOptions = {
    k,
    headSha,
    currentBranch: options.currentBranch,
    showTags: options.showTags,
    forecasts: options.forecasts,
    halfHeight,
    above: spec.above && halfHeight !== undefined,
  };
  const uprightNames = usesUprightLabels(id, k);
  const upright = uprightNames ? placeUprightLabels(layout, labelOptions) : [];
  const besides = uprightNames ? [] : placeRefLabels(layout, labelOptions);
  const labels = spec.below ? namesBelow(layout, besides, { k }) : besides;
  const named = new Set(spec.below ? labels.map((label) => label.sha) : []);
  // The whole graph is in the picture, so an upright name is never out of view.
  const names = uprightNames
    ? []
    : placeRailNames(layout, labels, { k, left: -Infinity, right: Infinity }, undefined, halfHeight).filter(
        ({ segment }) => !named.has(segment.sha),
      );

  const offsetX = EXPORT_LANE_MARGIN + 34;
  const graphRight = labels.reduce(
    (right, label) => Math.max(right, label.x + label.width, label.subject ? label.subject.x + 290 : 0),
    layout.width * k + (id === 'cards' ? 150 : 0),
  );
  const width = Math.ceil(graphRight + offsetX + 16);
  const legendHeight = layout.mode === 'branch' ? layout.lanes.length * 28 + 24 : 0;
  // The layout leaves room for upright names, but they are measured in another way here.
  const extent = uprightExtent(upright);
  const above = Math.ceil(-extent.top);
  const graphHeight = above + Math.max(Math.ceil(Math.max(layout.height * k, extent.bottom)), legendHeight);
  const height = graphHeight + AXIS_HEIGHT;

  const bands =
    layout.mode === 'author'
      ? layout.lanes
          .map((lane) => {
            const y = (lane.yStart ?? 0) * k;
            const band = (lane.height ?? layout.laneHeight) * k;
            const fill =
              lane.index % 2 === 1
                ? `<rect x="-24" y="${round(y)}" width="${width}" height="${round(band)}" fill="${palette.bandEven}"/>`
                : '';
            return fill + line(-24, y + band, width, y + band, palette.railGuide);
          })
          .join('')
      : '';

  const stroke = (color: string, strokeWidth: number, d: string, extra = '') =>
    `<path d="${escapeXml(d)}" stroke="${color}" stroke-width="${strokeWidth}"${extra}/>`;
  const connectors = layout.edges.filter((edge) => edge.kind !== 'straight');
  const lines = layout.edges.filter((edge) => edge.kind === 'straight');
  const faint = k < 0.12;
  const paintOf = edgePainter(scene);
  const weight = lineWeight(k);
  const edges = [
    ...[...connectors, ...lines].map((edge) => {
      if (overview && !(id === 'river' && !paintOf(edge))) {
        const connector = edge.kind !== 'straight';
        return stroke(pick(edge), connector ? 1.5 : 2, edge.path, connector && faint ? ' opacity="0.3"' : '');
      }
      const paint = paintOf(edge);
      if (!paint) return '';
      return stroke(
        safeColor(paint.color, palette.accent),
        paint.width > 3 ? paint.width * weight : paint.width,
        edge.path,
        (paint.round ? ' stroke-linecap="round"' : '') +
          (paint.opacity === undefined ? '' : ` opacity="${paint.opacity}"`),
      );
    }),
    ...(overview ? distantStreams(scene) : []).map(({ color, d }) => stroke(safeColor(color, palette.accent), 2, d)),
    ...layout.stubs.map((stub) => stroke(pick(stub), 2, `M ${stub.x} ${stub.y} h -30`, ' stroke-dasharray="2 4"')),
  ].join('');
  const scale = k === 1 ? '' : ` transform="scale(${k})"`;
  // Older viewers ignore this and only draw thinner lines.
  const edgeMarkup = `<g fill="none" stroke-linejoin="round"${scale}>${
    k === 1 ? edges : edges.replace(/<path /g, '<path vector-effect="non-scaling-stroke" ')
  }</g>`;

  const shapeMarkup =
    backdrop(scene, k, -Infinity, Infinity)
      .map(({ key: _, ...mark }) => markup(mark))
      .join('') +
    arrowHeads(scene, k, () => true)
      .map(({ color, d }) => `<path fill="${safeColor(color, palette.accent)}" d="${d}"/>`)
      .join('');

  const nodeMarkup = Array.from(layout.nodes.values())
    .map((node) => {
      const art = nodeArt(scene, node, k);
      const size = art.scale === 1 ? '' : ` scale(${art.scale})`;
      return `<g transform="translate(${round(node.x * k)} ${round(node.y * k)})${size}">${art.marks.map(markup).join('')}</g>`;
    })
    .join('');

  const chipHeight = labelHeight(k);
  const chipRadius = isCute(id) ? chipHeight / 2 : 4;
  const plainNames = labelClass(id) === 'has-plain-names';
  const chipColors = (chip: RefChip, color: string, plain = false) => {
    if (chip.current) return { fill: palette.fgStrong, border: palette.fgStrong, fg: palette.bg };
    if (chip.kind === 'tag') return { fill: palette.tagBg, border: palette.tagStroke, fg: palette.tagFg };
    const remote = chip.kind === 'remote';
    if (plain || plainNames)
      return { fill: palette.bg, border: 'none', fg: plain || remote ? palette.muted : palette.fgStrong };
    return {
      fill: mixColors(color, palette.bg, remote ? 0.06 : 0.16),
      border: mixColors(color, palette.bg, remote ? 0.35 : 0.6),
      fg: remote ? palette.muted : palette.badgeFg,
    };
  };
  const chipMarkup = (chip: RefChip, x: number, centerY: number, color: string, plain = false) => {
    const y = Math.round(centerY - chipHeight / 2);
    const tag = chip.kind === 'tag';
    const { fill, border, fg } = chipColors(chip, color, plain);
    const left = Math.round(x);
    const mark = tag
      ? `<path d="M${left + 5.5} ${y + chipHeight / 2 - 3.5}h4l4 3.5-4 3.5h-4z" fill="none" stroke="${fg}"/>`
      : '';
    const warningX = left + chip.width - 11;
    const warning = chip.conflictFiles
      ? `<path d="M${warningX} ${y + chipHeight / 2 - 4.5}l5 9h-10zM${warningX} ${y + chipHeight / 2 - 1}v2" fill="none" stroke="${chip.current ? palette.bg : palette.yellow}" stroke-width="1.4" stroke-linejoin="round"/>`
      : '';
    return `<g><title>${escapeXml(chip.name)}</title><rect x="${left + 0.5}" y="${y + 0.5}" width="${chip.width - 1}" height="${chipHeight - 1}" rx="${chipRadius}" fill="${fill}" stroke="${border}"/>${mark}${text(
      left + (tag ? 17 : 7),
      y + chipHeight / 2,
      chip.text,
      fg,
      chip.current ? ' font-weight="600"' : '',
    )}${warning}</g>`;
  };

  const uprightChip = ({ chip, x, y, length }: UprightLabel['chips'][number], color: string) => {
    const { fill, border, fg } = chipColors(chip, color);
    const middle = (length - (chip.conflictFiles ? 14 : 0)) / 2;
    const warning = chip.conflictFiles
      ? `<path d="M0 ${length - 15}l5 9h-10zM0 ${length - 11.5}v2" fill="none" stroke="${chip.current ? palette.bg : palette.yellow}" stroke-width="1.4" stroke-linejoin="round"/>`
      : '';
    return `<g transform="translate(${round(x)} ${round(y)})"><title>${escapeXml(chip.name)}</title>${line(0, -6, 0, length + 6, color)}<rect x="${-UPRIGHT_WIDTH / 2 + 0.5}" y="0.5" width="${UPRIGHT_WIDTH - 1}" height="${length - 1}" rx="4" fill="${fill}" stroke="${border}"/><g transform="translate(0 ${middle}) rotate(90)">${text(0, 0, chip.text, fg, ` text-anchor="middle" font-size="10"${chip.current ? ' font-weight="600"' : ''}`)}</g>${warning}</g>`;
  };
  const uprightMarkup = upright
    .map((label) => {
      const node = layout.nodes.get(label.sha)!;
      const color = pick({ color: node.railColor, colorLight: node.railColorLight });
      const more = label.more
        ? text(label.more.x, label.more.y, `+${label.hidden.length}`, palette.muted, ' text-anchor="middle"')
        : '';
      return label.chips.map((chip) => uprightChip(chip, color)).join('') + more;
    })
    .join('');

  const nameMarkup = names
    .map(({ segment, x, y, width: nameWidth, text: name }) => {
      return chipMarkup(
        {
          name: segment.label ?? '',
          kind: 'local',
          text: name,
          width: nameWidth,
          current: false,
          conflictFiles: null,
        },
        x,
        y,
        pick(segment),
        true,
      );
    })
    .join('');
  const labelMarkup = labels
    .map((label) => {
      const node = layout.nodes.get(label.sha)!;
      const color = pick({ color: node.railColor, colorLight: node.railColorLight });
      let x = label.x;
      const parts = label.chips.map((chip) => {
        const chipX = x;
        x += chip.width + 4;
        return chipMarkup(chip, chipX, label.y, color, label.inferred);
      });
      if (label.hidden.length > 0) parts.push(text(x + 4, label.y, `+${label.hidden.length}`, palette.muted));
      if (label.subject)
        parts.push(text(label.subject.x, label.subject.y ?? label.y, label.subject.text, palette.muted));
      return parts.join('');
    })
    .join('');

  const breaks = overview
    ? ''
    : layout.gaps
        .map((gap) => {
          const x = Math.round(((gap.minX + gap.maxX) / 2) * k) + 0.5;
          return line(x, -above, x, graphHeight - above, palette.border, ' stroke-dasharray="3 3"');
        })
        .join('');
  const axis = buildTimeAxis(layout, k)
    .map((tick) =>
      tick.kind === 'gap'
        ? text(tick.x, AXIS_HEIGHT / 2, axisText(tick), palette.muted, ' text-anchor="end" font-style="italic"')
        : line(tick.x, AXIS_HEIGHT - 5, tick.x, AXIS_HEIGHT, palette.muted) +
          text(tick.x + 5, AXIS_HEIGHT / 2, axisText(tick), palette.muted),
    )
    .join('');

  const legend = layout.lanes
    .map((lane, index) => {
      const y =
        layout.mode === 'author' ? ((lane.yStart ?? 0) + (lane.height ?? layout.laneHeight) / 2) * k : 24 + index * 28;
      const count = `${lane.commitCount} ${lane.commitCount === 1 ? 'commit' : 'commits'}`;
      return `<circle cx="16" cy="${round(y)}" r="4" fill="${pick(lane)}"/>${text(28, y - 6, truncate(lane.name, 22), palette.fgStrong)}${text(28, y + 7, count, palette.muted, ' font-size="10"')}`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escapeXml(spec.mono ? MONO_FONT_FAMILY : GRAPH_FONT_FAMILY)}" font-size="11">
  <rect width="100%" height="100%" fill="${palette.bg}"/>
  ${line(0, AXIS_HEIGHT, width, AXIS_HEIGHT, palette.border)}
  ${line(EXPORT_LANE_MARGIN - 12, 0, EXPORT_LANE_MARGIN - 12, height, palette.border)}
  <g transform="translate(${offsetX} 0)">${axis}</g>
  <g transform="translate(0 ${AXIS_HEIGHT + above})">${legend}</g>
  <g transform="translate(${offsetX} ${AXIS_HEIGHT + above})">
    ${bands}
    ${breaks}
    ${edgeMarkup}
    ${shapeMarkup}
    ${nameMarkup}
    ${nodeMarkup}
    ${uprightMarkup}
    ${labelMarkup}
  </g>
</svg>`;
}

const MAX_CANVAS_DIM = 8192;

export async function exportPng(
  layout: GraphLayout,
  scale = 2,
  dark = true,
  options: Omit<ExportOptions, 'dark'> = {},
): Promise<Blob> {
  const palette = options.palette ?? getGraphPalette(dark);
  // A long history would come out as an unreadable sliver, so it is drawn zoomed out instead of scaled down.
  const room = MAX_CANVAS_DIM / scale - EXPORT_LANE_MARGIN - 360;
  const zoom = options.zoom ?? Math.min(1, room / Math.max(1, layout.maxX));
  const svg = buildSvg(layout, { ...options, dark, palette, zoom });
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('SVG rasterization failed'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    const rawW = image.width || layout.width + EXPORT_LANE_MARGIN + 36;
    const rawH = image.height || layout.height;
    const safeScale = Math.min(scale, MAX_CANVAS_DIM / Math.max(1, rawW), MAX_CANVAS_DIM / Math.max(1, rawH));
    canvas.width = Math.max(1, Math.floor(rawW * safeScale));
    canvas.height = Math.max(1, Math.floor(rawH * safeScale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    context.fillStyle = palette.bg;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
