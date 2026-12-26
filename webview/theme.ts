export interface GraphPalette {
  bg: string;
  panel: string;
  border: string;
  muted: string;
  fg: string;
  fgStrong: string;
  railGuide: string;
  bandEven: string;
  badgeBg: string;
  badgeStroke: string;
  badgeFg: string;
  tagBg: string;
  tagStroke: string;
  tagFg: string;
  nodeFg: string;
  selectedRing: string;
  compareRing: string;
  accent: string;
}

export const DARK_PALETTE: GraphPalette = {
  bg: '#0d1117',
  panel: '#161b22',
  border: '#30363d',
  muted: '#8b949e',
  fg: '#c9d1d9',
  fgStrong: '#f0f6fc',
  railGuide: 'rgba(240, 246, 252, 0.06)',
  bandEven: 'rgba(255, 255, 255, 0.025)',
  badgeBg: '#161b22',
  badgeStroke: '#3d444d',
  badgeFg: '#e6edf3',
  tagBg: '#272115',
  tagStroke: '#9e6a03',
  tagFg: '#e3b341',
  nodeFg: '#0d1117',
  selectedRing: '#58a6ff',
  compareRing: '#d29922',
  accent: '#58a6ff',
};

export const LIGHT_PALETTE: GraphPalette = {
  bg: '#ffffff',
  panel: '#f6f8fa',
  border: '#d0d7de',
  muted: '#57606a',
  fg: '#24292f',
  fgStrong: '#1f2328',
  railGuide: 'rgba(31, 35, 40, 0.065)',
  bandEven: 'rgba(31, 35, 40, 0.025)',
  badgeBg: '#f6f8fa',
  badgeStroke: '#c8d1da',
  badgeFg: '#1f2328',
  tagBg: '#fff8c5',
  tagStroke: '#9a6700',
  tagFg: '#6f4b00',
  nodeFg: '#ffffff',
  selectedRing: '#0b5cad',
  compareRing: '#9a6700',
  accent: '#0b5cad',
};

export function getGraphPalette(dark: boolean): GraphPalette {
  return dark ? DARK_PALETTE : LIGHT_PALETTE;
}

export const GRAPH_FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const GRAPH_MONO_FAMILY = "ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";
export const EXPORT_LANE_MARGIN = 190;

export function estimateBadgeLength(label: string, maxChars = 28): { display: string; pillLength: number } {
  const display = label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
  const pillLength = Math.max(36, Math.round(display.length * 5.7 + 16));
  return { display, pillLength };
}
