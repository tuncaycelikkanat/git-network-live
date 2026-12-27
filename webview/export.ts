import type { GraphLayout } from '../src/graphLayout';
import type { LabelMode } from './components/Toolbar';
import {
  estimateBadgeLength,
  EXPORT_LANE_MARGIN,
  getGraphPalette,
  GRAPH_FONT_FAMILY,
  type GraphPalette,
} from './theme';
import { initials } from './utils';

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

function safeColor(value: string, fallback: string): string {
  const trimmed = (value ?? '').trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed) ? trimmed : fallback;
}

export interface ExportOptions {
  dark?: boolean;
  palette?: GraphPalette;
  showTags?: boolean;
  labelMode?: LabelMode;
}

export function buildSvg(layout: GraphLayout, options: ExportOptions = {}): string {
  const dark = options.dark !== false;
  const palette = options.palette ?? getGraphPalette(dark);
  const showTags = options.showTags !== false;
  const labelMode = options.labelMode ?? 'on';
  const fallbackColor = palette.accent;
  const laneMargin = EXPORT_LANE_MARGIN;
  const graphOffsetX = laneMargin + 24;
  const width = Math.ceil(layout.width + graphOffsetX + 12);
  const sidebarHeight = layout.mode === 'branch' ? layout.lanes.length * 28 + 40 : 160;
  const height = Math.max(Math.ceil(layout.height), sidebarHeight);

  const colors = Array.from(
    new Set(layout.edges.map((edge) => safeColor(dark ? edge.color : edge.colorLight, fallbackColor))),
  );
  const markerIds = new Map(colors.map((color, index) => [color, `arrow-${index}`]));
  const markersMarkup = colors
    .map((color) => {
      const id = markerIds.get(color) as string;
      return `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M 0 1 L 7 4 L 0 7 z" fill="${escapeXml(color)}"/></marker>`;
    })
    .join('');

  const guidesMarkup =
    layout.mode === 'author'
      ? layout.lanes
          .map((lane) => {
            const yStart = lane.yStart ?? lane.index * layout.laneHeight;
            const bandH = lane.height ?? layout.laneHeight;
            const band =
              lane.index % 2 === 1
                ? `<rect x="-24" y="${yStart}" width="${layout.width + 36}" height="${bandH}" fill="${palette.bandEven}"/>`
                : '';
            return `${band}<line x1="-24" y1="${yStart + bandH}" x2="${layout.width + 12}" y2="${yStart + bandH}" stroke="${palette.railGuide}" stroke-width="1"/>`;
          })
          .join('')
      : layout.rails
          .map(
            (rail) =>
              `<line x1="-24" y1="${rail.y}" x2="${layout.width + 12}" y2="${rail.y}" stroke="${palette.railGuide}" stroke-width="1" stroke-dasharray="2 6"/>`,
          )
          .join('');

  const edgesMarkup = layout.edges
    .map((edge) => {
      const color = safeColor(dark ? edge.color : edge.colorLight, fallbackColor);
      const marker = markerIds.get(color) ?? 'arrow-0';
      return `<path d="${escapeXml(edge.path)}" fill="none" stroke="${escapeXml(color)}" stroke-width="${edge.kind === 'straight' ? 2 : 1.75}" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" marker-end="url(#${marker})"/>`;
    })
    .join('');

  const nodeMarkup = Array.from(layout.nodes.values())
    .map((node) => {
      const x = node.x;
      const y = node.y;
      const authorColor = safeColor(dark ? node.color : node.colorLight, fallbackColor);
      const railColor = safeColor(dark ? node.railColor : node.railColorLight, fallbackColor);
      const radius = 10;
      const initialsText = initials(node.authorName);

      const displayRefs = showTags ? node.refs : node.refs.filter((ref) => node.refKinds?.[ref] !== 'tag');
      const hangUp = layout.mode === 'branch' && node.railIndex === 0;
      let badges = '';
      if (labelMode !== 'off' && displayRefs.length > 0) {
        badges = displayRefs
          .slice(0, 2)
          .map((ref, index) => {
            const isTag = node.refKinds?.[ref] === 'tag';
            const { display, pillLength } = estimateBadgeLength(ref);
            const ox = displayRefs.length > 1 ? (index === 0 ? -11 : 11) : 0;
            const fill = isTag ? palette.tagBg : palette.badgeBg;
            const stroke = isTag ? palette.tagStroke : palette.badgeStroke;
            const fg = isTag ? palette.tagFg : palette.badgeFg;
            if (hangUp) {
              const anchorY = -(radius + 6);
              const midY = -(pillLength / 2);
              return `<g transform="translate(${x + ox} ${y + anchorY})"><line x1="0" y1="6" x2="0" y2="0" stroke="${isTag ? stroke : railColor}" stroke-width="1"/><rect x="-8" y="${-pillLength}" width="16" height="${pillLength}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1"/><text x="0" y="${midY}" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="500" fill="${fg}" transform="rotate(90, 0, ${midY})">${escapeXml(display)}</text></g>`;
            }
            const topY = radius + 6;
            const midY = pillLength / 2;
            return `<g transform="translate(${x + ox} ${y + topY})"><line x1="0" y1="-6" x2="0" y2="0" stroke="${isTag ? stroke : railColor}" stroke-width="1"/><rect x="-8" y="0" width="16" height="${pillLength}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1"/><text x="0" y="${midY}" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="500" fill="${fg}" transform="rotate(90, 0, ${midY})">${escapeXml(display)}</text></g>`;
          })
          .join('');
        if (displayRefs.length > 2) {
          const maxPill = Math.max(...displayRefs.slice(0, 2).map((r) => estimateBadgeLength(r).pillLength));
          const extraY = hangUp ? -(radius + 6 + maxPill + 18) : radius + 6 + maxPill + 4;
          badges += `<g transform="translate(${x} ${y + extraY})"><rect x="-10" y="0" width="20" height="14" rx="4" fill="${palette.badgeBg}" stroke="${palette.badgeStroke}"/><text x="0" y="7" text-anchor="middle" dominant-baseline="central" font-size="8.5" font-weight="500" fill="${palette.badgeFg}">+${displayRefs.length - 2}</text></g>`;
        }
      }

      return `<g>
        <circle cx="${x}" cy="${y}" r="${radius}" fill="${palette.bg}" stroke="${authorColor}" stroke-width="${node.isMerge ? 2.5 : 1.75}"/>
        ${node.isMerge ? `<circle cx="${x}" cy="${y}" r="${radius - 2.6}" fill="none" stroke="${authorColor}" stroke-width="0.9" opacity="0.55"/>` : ''}
        <text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="8" font-weight="600" fill="${palette.fgStrong}">${escapeXml(initialsText)}</text>
        ${badges}
      </g>`;
    })
    .join('');

  const laneStep = 28;
  const laneMarkup = layout.lanes
    .map((lane, index) => {
      const label = truncate(lane.name, 22);
      const yBase =
        layout.mode === 'author'
          ? (lane.yStart ?? index * layout.laneHeight) + (lane.height ?? layout.laneHeight) / 2
          : 28 + index * laneStep;
      const authorColor = safeColor(dark ? lane.color : lane.colorLight, fallbackColor);
      const unit = lane.commitCount === 1 ? 'commit' : 'commits';
      return `<circle cx="16" cy="${yBase}" r="4" fill="${escapeXml(authorColor)}"/>
        <text x="28" y="${yBase - 1}" font-size="11" font-weight="500" fill="${palette.fgStrong}">${escapeXml(label)}</text>
        <text x="28" y="${yBase + 11}" font-size="9" fill="${palette.muted}">${lane.commitCount} ${unit}</text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escapeXml(GRAPH_FONT_FAMILY)}">
  <rect width="100%" height="100%" fill="${palette.bg}"/>
  <defs>${markersMarkup}</defs>
  <line x1="${laneMargin - 12}" y1="0" x2="${laneMargin - 12}" y2="${height}" stroke="${palette.border}"/>
  ${laneMarkup}
  <g transform="translate(${graphOffsetX} 0)">
    ${guidesMarkup}
    ${edgesMarkup}
    ${nodeMarkup}
  </g>
</svg>`;
}

export async function exportPng(
  layout: GraphLayout,
  scale = 2,
  dark = true,
  options: Omit<ExportOptions, 'dark'> = {},
): Promise<Blob> {
  const palette = options.palette ?? getGraphPalette(dark);
  const svg = buildSvg(layout, { ...options, dark, palette });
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
    const MAX_CANVAS_DIM = 8192;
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
