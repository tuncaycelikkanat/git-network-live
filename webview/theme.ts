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
  swatches: [string, string, string];
  palette: GraphPalette;
}

export const THEMES: Record<BuiltinThemeId, ThemeDefinition> = {
  'github-dark': {
    id: 'github-dark',
    label: 'GitHub Dark',
    isDark: true,
    swatches: ['#0d1117', '#58a6ff', '#3fb950'],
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
    swatches: ['#ffffff', '#0b5cad', '#1b6e2c'],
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
  'tokyo-night': {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    isDark: true,
    swatches: ['#1a1b26', '#7aa2f7', '#bb9af7'],
    palette: {
      bg: '#1a1b26',
      panel: '#16161e',
      panel2: '#24283b',
      border: '#292e42',
      muted: '#787c99',
      fg: '#c0caf5',
      fgStrong: '#e9ecff',
      accent: '#7aa2f7',
      accentFg: '#16161e',
      green: '#9ece6a',
      red: '#f7768e',
      yellow: '#e0af68',
      purple: '#bb9af7',
      railGuide: 'rgba(192, 202, 245, 0.07)',
      bandEven: 'rgba(192, 202, 245, 0.03)',
      badgeBg: '#24283b',
      badgeStroke: '#414868',
      badgeFg: '#c0caf5',
      tagBg: '#2e271c',
      tagStroke: '#e0af68',
      tagFg: '#f5d08a',
      nodeFg: '#1a1b26',
      selectedRing: '#7aa2f7',
      compareRing: '#e0af68',
      minimapViewportFill: 'rgba(122, 162, 247, 0.16)',
    },
  },
  'catppuccin-mocha': {
    id: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    isDark: true,
    swatches: ['#1e1e2e', '#89b4fa', '#cba6f7'],
    palette: {
      bg: '#1e1e2e',
      panel: '#181825',
      panel2: '#262637',
      border: '#313244',
      muted: '#9399b2',
      fg: '#cdd6f4',
      fgStrong: '#f5f7ff',
      accent: '#89b4fa',
      accentFg: '#181825',
      green: '#a6e3a1',
      red: '#f38ba8',
      yellow: '#f9e2af',
      purple: '#cba6f7',
      railGuide: 'rgba(205, 214, 244, 0.07)',
      bandEven: 'rgba(205, 214, 244, 0.03)',
      badgeBg: '#262637',
      badgeStroke: '#45475a',
      badgeFg: '#cdd6f4',
      tagBg: '#322d22',
      tagStroke: '#fab387',
      tagFg: '#f9e2af',
      nodeFg: '#1e1e2e',
      selectedRing: '#89b4fa',
      compareRing: '#fab387',
      minimapViewportFill: 'rgba(137, 180, 250, 0.16)',
    },
  },
  nord: {
    id: 'nord',
    label: 'Nord',
    isDark: true,
    swatches: ['#2e3440', '#88c0d0', '#a3be8c'],
    palette: {
      bg: '#2e3440',
      panel: '#272c36',
      panel2: '#3b4252',
      border: '#434c5e',
      muted: '#9aa5b8',
      fg: '#d8dee9',
      fgStrong: '#eceff4',
      accent: '#88c0d0',
      accentFg: '#242933',
      green: '#a3be8c',
      red: '#bf616a',
      yellow: '#ebcb8b',
      purple: '#b48ead',
      railGuide: 'rgba(236, 239, 244, 0.07)',
      bandEven: 'rgba(236, 239, 244, 0.03)',
      badgeBg: '#3b4252',
      badgeStroke: '#4c566a',
      badgeFg: '#eceff4',
      tagBg: '#3d372b',
      tagStroke: '#d08770',
      tagFg: '#ebcb8b',
      nodeFg: '#2e3440',
      selectedRing: '#88c0d0',
      compareRing: '#ebcb8b',
      minimapViewportFill: 'rgba(136, 192, 208, 0.16)',
    },
  },
  dracula: {
    id: 'dracula',
    label: 'Dracula',
    isDark: true,
    swatches: ['#282a36', '#bd93f9', '#50fa7b'],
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
  'gruvbox-dark': {
    id: 'gruvbox-dark',
    label: 'Gruvbox Dark',
    isDark: true,
    swatches: ['#282828', '#83a598', '#fabd2f'],
    palette: {
      bg: '#282828',
      panel: '#1d2021',
      panel2: '#3c3836',
      border: '#504945',
      muted: '#a89984',
      fg: '#ebdbb2',
      fgStrong: '#fbf1c7',
      accent: '#83a598',
      accentFg: '#1d2021',
      green: '#b8bb26',
      red: '#fb4934',
      yellow: '#fabd2f',
      purple: '#d3869b',
      railGuide: 'rgba(235, 219, 178, 0.07)',
      bandEven: 'rgba(235, 219, 178, 0.03)',
      badgeBg: '#3c3836',
      badgeStroke: '#665c54',
      badgeFg: '#fbf1c7',
      tagBg: '#3f321b',
      tagStroke: '#d79921',
      tagFg: '#fabd2f',
      nodeFg: '#282828',
      selectedRing: '#83a598',
      compareRing: '#fabd2f',
      minimapViewportFill: 'rgba(131, 165, 152, 0.16)',
    },
  },
  'solarized-light': {
    id: 'solarized-light',
    label: 'Solarized Light',
    isDark: false,
    swatches: ['#fdf6e3', '#268bd2', '#859900'],
    palette: {
      bg: '#fdf6e3',
      panel: '#eee8d5',
      panel2: '#e4ddc8',
      border: '#d3cbb7',
      muted: '#586e75',
      fg: '#073642',
      fgStrong: '#002b36',
      accent: '#268bd2',
      accentFg: '#fdf6e3',
      green: '#5f7300',
      red: '#cb332b',
      yellow: '#9c7300',
      purple: '#6c71c4',
      railGuide: 'rgba(7, 54, 66, 0.08)',
      bandEven: 'rgba(7, 54, 66, 0.03)',
      badgeBg: '#eee8d5',
      badgeStroke: '#c5bda8',
      badgeFg: '#002b36',
      tagBg: '#f6ecc4',
      tagStroke: '#b58900',
      tagFg: '#7c5c00',
      nodeFg: '#fdf6e3',
      selectedRing: '#268bd2',
      compareRing: '#b58900',
      minimapViewportFill: 'rgba(38, 139, 210, 0.14)',
    },
  },
  'strawberry-milk': {
    id: 'strawberry-milk',
    label: 'Strawberry Milk',
    isDark: false,
    swatches: ['#fff5f8', '#c2185b', '#8a5cc9'],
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
    swatches: ['#1f1119', '#ff7eb6', '#c9a6ff'],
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
    swatches: ['#000000', '#6fc3df', '#ffff00'],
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
  swatches: [string, string, string];
}

export const THEME_CHOICES: ThemeChoice[] = [
  { id: 'auto', label: 'Auto (VS Code)', swatches: ['#1e1e1e', '#58a6ff', '#ffffff'] },
  ...Object.values(THEMES).map((t) => ({ id: t.id, label: t.label, swatches: t.swatches })),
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
