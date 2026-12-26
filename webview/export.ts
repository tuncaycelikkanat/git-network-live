import type { GraphLayout } from '../src/graphLayout';
import { initials } from './utils';

function stripXmlControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f)) {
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

export function buildSvg(layout: GraphLayout, options: { dark?: boolean } = {}): string {
  const dark = options.dark !== false;
  const fallbackColor = dark ? '#58a6ff' : '#0969da';
  const background = dark ? '#0d1117' : '#ffffff';
  const badgeBg = dark ? '#30363d' : '#eaeef2';
  const badgeStroke = dark ? '#484f58' : '#d0d7de';
  const text = dark ? '#e6edf3' : '#24292f';
  const muted = dark ? '#8b949e' : '#57606a';
  const laneMargin = 190;
  const width = Math.ceil(layout.width + laneMargin);
  const height = Math.ceil(layout.height);

  const colors = Array.from(
    new Set(layout.edges.map((edge) => safeColor(dark ? edge.color : edge.colorLight, fallbackColor))),
  );
  const markerIds = new Map(colors.map((color, index) => [color, `arrow-${index}`]));
  const markersMarkup = colors
    .map((color) => {
      const id = markerIds.get(color) as string;
      return `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M 0 0.8 L 7.2 4 L 0 7.2 z" fill="${escapeXml(color)}"/></marker>`;
    })
    .join('');

  const edgesMarkup = layout.edges
    .map((edge) => {
      const color = safeColor(dark ? edge.color : edge.colorLight, fallbackColor);
      const marker = markerIds.get(color) ?? 'arrow-0';
      return `<path d="${escapeXml(edge.path)}" fill="none" stroke="${escapeXml(color)}" stroke-width="${edge.kind === 'straight' ? 2 : 1.75}" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" marker-end="url(#${marker})"/>`;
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

      const hangUp = layout.mode === 'branch' && node.railIndex === 0;
      const badges = node.refs
        .slice(0, 2)
        .map((ref, index) => {
          const isTag = node.refKinds?.[ref] === 'tag';
          const display = isTag ? `◆ ${ref}` : ref;
          const label = truncate(display, 28);
          const badgeLen = Math.max(40, label.length * 5.8 + 14);
          const ox = node.refs.length > 1 ? (index === 0 ? -15 : 15) : 0;
          const fill = isTag ? (dark ? '#2d2412' : '#fff8c5') : badgeBg;
          const stroke = isTag ? (dark ? '#d29922' : '#9a6700') : badgeStroke;
          const fg = isTag ? (dark ? '#e3b341' : '#7a5200') : text;
          if (hangUp) {
            const anchorY = -(radius + 6);
            const midY = -(3.5 + badgeLen / 2);
            return `<g transform="translate(${x + ox} ${y + anchorY})"><path d="M -3.5 -4 L 0 0 L 3.5 -4 Z" fill="${fill}" stroke="${isTag ? stroke : railColor}" stroke-width="0.9"/><rect x="-8.5" y="${-(3.5 + badgeLen)}" width="17" height="${badgeLen}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="0.95"/><text x="0" y="${midY}" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="600" fill="${fg}" transform="rotate(90, 0, ${midY})">${escapeXml(label)}</text></g>`;
          }
          const topY = radius + 6;
          const midY = 3.5 + badgeLen / 2;
          return `<g transform="translate(${x + ox} ${y + topY})"><path d="M -3.5 4 L 0 0 L 3.5 4 Z" fill="${fill}" stroke="${isTag ? stroke : railColor}" stroke-width="0.9"/><rect x="-8.5" y="3.5" width="17" height="${badgeLen}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="0.95"/><text x="0" y="${midY}" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="600" fill="${fg}" transform="rotate(90, 0, ${midY})">${escapeXml(label)}</text></g>`;
        })
        .join('');

      return `<g>
        ${node.isMerge ? `<circle cx="${x}" cy="${y}" r="${radius + 3.2}" fill="none" stroke="${authorColor}" stroke-width="1.35" opacity="0.85"/>` : ''}
        <circle cx="${x}" cy="${y}" r="${radius}" fill="${background}" stroke="${authorColor}" stroke-width="${node.isMerge ? 2.4 : 2}"/>
        <text x="${x}" y="${y + 0.5}" text-anchor="middle" dominant-baseline="central" font-size="8.5" font-weight="700" fill="${dark ? '#f0f6fc' : '#1f2328'}">${escapeXml(initialsText)}</text>
        ${badges}
      </g>`;
    })
    .join('');

  const laneMarkup = layout.lanes
    .map((lane, index) => {
      const label = truncate(lane.name, 22);
      const yBase =
        layout.mode === 'author'
          ? (lane.yStart ?? index * layout.laneHeight) + (lane.height ?? layout.laneHeight) / 2
          : 34 + index * 32;
      const authorColor = dark ? lane.color : lane.colorLight;
      return `<circle cx="18" cy="${yBase}" r="4.5" fill="${authorColor}"/>
        <text x="30" y="${yBase + 3.5}" font-size="11" font-weight="600" fill="${text}">${escapeXml(label)}</text>
        <text x="30" y="${yBase + 15}" font-size="9" fill="${muted}">${lane.commitCount} commits</text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, Inter, system-ui, sans-serif">
  <rect width="100%" height="100%" fill="${background}"/>
  <defs>${markersMarkup}</defs>
  <line x1="${laneMargin - 12}" y1="0" x2="${laneMargin - 12}" y2="${height}" stroke="${dark ? '#30363d' : '#d0d7de'}"/>
  ${laneMarkup}
  <g transform="translate(${laneMargin} 0)">
    ${edgesMarkup}
    ${nodeMarkup}
  </g>
</svg>`;
}

export async function exportPng(layout: GraphLayout, scale = 2, dark = true): Promise<Blob> {
  const svg = buildSvg(layout, { dark });
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('SVG rasterisation failed.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    const rawW = image.width || layout.width + 190;
    const rawH = image.height || layout.height;
    const MAX_CANVAS_DIM = 8192;
    const safeScale = Math.min(scale, MAX_CANVAS_DIM / Math.max(1, rawW), MAX_CANVAS_DIM / Math.max(1, rawH));
    canvas.width = Math.max(1, Math.floor(rawW * safeScale));
    canvas.height = Math.max(1, Math.floor(rawH * safeScale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable.');
    context.fillStyle = dark ? '#0d1117' : '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed.'))), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
