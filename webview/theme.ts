import type { BuiltinThemeId, ExtensionSettings, HostThemeKind, ThemePreference } from '../src/types';

export interface GraphPalette {
  bg: string;
  panel: string;
  panel2: string;
  border: string;
  muted: string;
  fg: string;
  fgStrong: string;
  accent: string;
  accentFg: string;
  green: string;
  red: string;
  yellow: string;
  purple: string;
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
  minimapViewportFill: string;
}

export interface ThemeDefinition {
  id: BuiltinThemeId;
  label: string;
  isDark: boolean;
  palette: GraphPalette;
}

export const THEMES: Record<BuiltinThemeId, ThemeDefinition> = {
  'github-dark': {
    id: 'github-dark',
    label: 'GitHub Dark',
    isDark: true,
    palette: {
      bg: '#0d1117',
      panel: '#161b22',
      panel2: '#1c2129',
      border: '#30363d',
      muted: '#8b949e',
      fg: '#c9d1d9',
      fgStrong: '#f0f6fc',
      accent: '#58a6ff',
      accentFg: '#0d1117',
      green: '#3fb950',
      red: '#ff7b72',
      yellow: '#d29922',
      purple: '#bc8cff',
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
      minimapViewportFill: 'rgba(88, 166, 255, 0.14)',
    },
  },
  'github-light': {
    id: 'github-light',
    label: 'GitHub Light',
    isDark: false,
    palette: {
      bg: '#ffffff',
      panel: '#f6f8fa',
      panel2: '#eaeef2',
      border: '#d0d7de',
      muted: '#57606a',
      fg: '#24292f',
      fgStrong: '#1f2328',
      accent: '#0b5cad',
      accentFg: '#ffffff',
      green: '#1b6e2c',
      red: '#b3261e',
      yellow: '#8a5a00',
      purple: '#6b3fa0',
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
      minimapViewportFill: 'rgba(11, 92, 173, 0.12)',
    },
  },
  dracula: {
    id: 'dracula',
    label: 'Dracula',
    isDark: true,
    palette: {
      bg: '#282a36',
      panel: '#21222c',
      panel2: '#343746',
      border: '#44475a',
      muted: '#8f98c4',
      fg: '#f8f8f2',
      fgStrong: '#ffffff',
      accent: '#bd93f9',
      accentFg: '#21222c',
      green: '#50fa7b',
      red: '#ff5555',
      yellow: '#f1fa8c',
      purple: '#ff79c6',
      railGuide: 'rgba(248, 248, 242, 0.07)',
      bandEven: 'rgba(248, 248, 242, 0.03)',
      badgeBg: '#343746',
      badgeStroke: '#6272a4',
      badgeFg: '#f8f8f2',
      tagBg: '#3a3423',
      tagStroke: '#ffb86c',
      tagFg: '#f1fa8c',
      nodeFg: '#282a36',
      selectedRing: '#bd93f9',
      compareRing: '#ffb86c',
      minimapViewportFill: 'rgba(189, 147, 249, 0.16)',
    },
  },
  'strawberry-milk': {
    id: 'strawberry-milk',
    label: 'Strawberry Milk',
    isDark: false,
    palette: {
      bg: '#fff5f8',
      panel: '#ffe8f0',
      panel2: '#ffdbe7',
      border: '#f0b8cd',
      muted: '#8a5468',
      fg: '#5a2a3d',
      fgStrong: '#3d1526',
      accent: '#c2185b',
      accentFg: '#ffffff',
      green: '#2a7a4b',
      red: '#c62828',
      yellow: '#8f5b00',
      purple: '#7b3fb5',
      railGuide: 'rgba(90, 42, 61, 0.08)',
      bandEven: 'rgba(194, 24, 91, 0.035)',
      badgeBg: '#ffe8f0',
      badgeStroke: '#eba9c2',
      badgeFg: '#3d1526',
      tagBg: '#fff0cf',
      tagStroke: '#b7791f',
      tagFg: '#7a4d00',
      nodeFg: '#fff5f8',
      selectedRing: '#c2185b',
      compareRing: '#b7791f',
      minimapViewportFill: 'rgba(194, 24, 91, 0.14)',
    },
  },
  'cherry-night': {
    id: 'cherry-night',
    label: 'Cherry Night',
    isDark: true,
    palette: {
      bg: '#1f1119',
      panel: '#2a1722',
      panel2: '#36202d',
      border: '#5a3448',
      muted: '#c39aae',
      fg: '#f3d9e4',
      fgStrong: '#fff0f6',
      accent: '#ff7eb6',
      accentFg: '#2a0f1c',
      green: '#8ee0a8',
      red: '#ff8a8a',
      yellow: '#ffcf70',
      purple: '#c9a6ff',
      railGuide: 'rgba(255, 240, 246, 0.07)',
      bandEven: 'rgba(255, 126, 182, 0.035)',
      badgeBg: '#2a1722',
      badgeStroke: '#6e4058',
      badgeFg: '#ffe3ee',
      tagBg: '#3a2a17',
      tagStroke: '#c08a30',
      tagFg: '#ffd48a',
      nodeFg: '#1f1119',
      selectedRing: '#ff7eb6',
      compareRing: '#ffcf70',
      minimapViewportFill: 'rgba(255, 126, 182, 0.16)',
    },
  },
  'high-contrast': {
    id: 'high-contrast',
    label: 'High Contrast',
    isDark: true,
    palette: {
      bg: '#000000',
      panel: '#0a0a0a',
      panel2: '#1a1a1a',
      border: '#6fc3df',
      muted: '#d4d4d4',
      fg: '#ffffff',
      fgStrong: '#ffffff',
      accent: '#6fc3df',
      accentFg: '#000000',
      green: '#89d185',
      red: '#f48771',
      yellow: '#ffd700',
      purple: '#e0b0ff',
      railGuide: 'rgba(255, 255, 255, 0.22)',
      bandEven: 'rgba(255, 255, 255, 0.05)',
      badgeBg: '#000000',
      badgeStroke: '#ffffff',
      badgeFg: '#ffffff',
      tagBg: '#1c1800',
      tagStroke: '#ffd700',
      tagFg: '#ffd700',
      nodeFg: '#000000',
      selectedRing: '#ffffff',
      compareRing: '#ffd700',
      minimapViewportFill: 'rgba(111, 195, 223, 0.24)',
    },
  },
};

export interface ThemeChoice {
  id: ThemePreference;
  label: string;
}

export const THEME_CHOICES: ThemeChoice[] = [
  { id: 'auto', label: 'Auto (VS Code)' },
  ...Object.values(THEMES).map((t) => ({ id: t.id, label: t.label })),
];

export const DARK_PALETTE: GraphPalette = THEMES['github-dark'].palette;
export const LIGHT_PALETTE: GraphPalette = THEMES['github-light'].palette;

export function normalizeThemePreference(value: ExtensionSettings['theme'] | undefined): ThemePreference {
  if (!value || value === 'auto') return 'auto';
  if (value === 'dark') return 'github-dark';
  if (value === 'light') return 'github-light';
  return value in THEMES ? (value as BuiltinThemeId) : 'auto';
}

export function resolveEffectiveTheme(
  preference: ThemePreference,
  hostThemeKind?: HostThemeKind,
): { builtinId: BuiltinThemeId; isDark: boolean; palette: GraphPalette } {
  if (preference !== 'auto') {
    const def = THEMES[preference];
    return { builtinId: def.id, isDark: def.isDark, palette: def.palette };
  }
  if (hostThemeKind === 'light' || hostThemeKind === 'high-contrast-light') {
    const def = THEMES['github-light'];
    return { builtinId: def.id, isDark: false, palette: def.palette };
  }
  if (hostThemeKind === 'high-contrast') {
    const def = THEMES['high-contrast'];
    return { builtinId: def.id, isDark: true, palette: def.palette };
  }
  if (typeof document !== 'undefined') {
    const cls = document.body.classList;
    if (cls.contains('vscode-light') || cls.contains('vscode-high-contrast-light')) {
      const def = THEMES['github-light'];
      return { builtinId: def.id, isDark: false, palette: def.palette };
    }
    if (cls.contains('vscode-high-contrast')) {
      const def = THEMES['high-contrast'];
      return { builtinId: def.id, isDark: true, palette: def.palette };
    }
  }
  const def = THEMES['github-dark'];
  return { builtinId: def.id, isDark: true, palette: def.palette };
}

const THEME_CSS_PROPS = [
  '--bg',
  '--panel',
  '--panel-2',
  '--fg',
  '--fg-strong',
  '--muted',
  '--border',
  '--accent',
  '--accent-fg',
  '--green',
  '--red',
  '--yellow',
  '--purple',
] as const;

export function applyThemeToDocument(preference: ThemePreference, hostThemeKind?: HostThemeKind): void {
  if (typeof document === 'undefined') return;
  const resolved = resolveEffectiveTheme(preference, hostThemeKind);
  const body = document.body;
  body.dataset.theme = preference === 'auto' ? 'auto' : resolved.builtinId;
  body.classList.toggle('theme-light', !resolved.isDark);
  body.style.colorScheme = resolved.isDark ? 'dark' : 'light';

  if (preference === 'auto') {
    for (const prop of THEME_CSS_PROPS) {
      body.style.removeProperty(prop);
    }
    return;
  }

  const p = resolved.palette;
  body.style.setProperty('--bg', p.bg);
  body.style.setProperty('--panel', p.panel);
  body.style.setProperty('--panel-2', p.panel2);
  body.style.setProperty('--fg', p.fg);
  body.style.setProperty('--fg-strong', p.fgStrong);
  body.style.setProperty('--muted', p.muted);
  body.style.setProperty('--border', p.border);
  body.style.setProperty('--accent', p.accent);
  body.style.setProperty('--accent-fg', p.accentFg);
  body.style.setProperty('--green', p.green);
  body.style.setProperty('--red', p.red);
  body.style.setProperty('--yellow', p.yellow);
  body.style.setProperty('--purple', p.purple);
}

export function getGraphPalette(dark: boolean): GraphPalette {
  return dark ? DARK_PALETTE : LIGHT_PALETTE;
}

export const GRAPH_FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const EXPORT_LANE_MARGIN = 190;
