// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BUILTIN_THEME_IDS } from '../src/types';
import {
  applyThemeToDocument,
  normalizeThemePreference,
  resolveEffectiveTheme,
  THEME_CHOICES,
  THEMES,
} from '../webview/theme';

describe('theme system', () => {
  it('defines the built-in themes plus auto with valid palettes', () => {
    expect(THEME_CHOICES).toHaveLength(BUILTIN_THEME_IDS.length + 1);
    expect(THEME_CHOICES[0].id).toBe('auto');

    for (const id of BUILTIN_THEME_IDS) {
      const def = THEMES[id];
      expect(def).toBeDefined();
      expect(def.label.length).toBeGreaterThan(2);
      expect(def.palette.bg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(def.palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(def.palette.minimapViewportFill).toContain('rgba(');
    }
  });

  it('normalizes legacy and unknown theme values cleanly', () => {
    expect(normalizeThemePreference(undefined)).toBe('auto');
    expect(normalizeThemePreference('dark')).toBe('github-dark');
    expect(normalizeThemePreference('light')).toBe('github-light');
    expect(normalizeThemePreference('dracula')).toBe('dracula');
    // Themes that were offered once
    expect(normalizeThemePreference('nord' as never)).toBe('auto');
    expect(normalizeThemePreference('unknown-theme' as never)).toBe('auto');
  });

  it('resolves auto mode across hostThemeKind and VS Code body classes', () => {
    document.body.className = '';
    expect(resolveEffectiveTheme('auto', 'light').builtinId).toBe('github-light');
    expect(resolveEffectiveTheme('auto', 'high-contrast-light').isDark).toBe(false);
    expect(resolveEffectiveTheme('auto', 'high-contrast').builtinId).toBe('high-contrast');
    expect(resolveEffectiveTheme('auto', 'dark').builtinId).toBe('github-dark');

    document.body.classList.add('vscode-high-contrast');
    expect(resolveEffectiveTheme('auto').builtinId).toBe('high-contrast');
    document.body.className = 'vscode-light';
    expect(resolveEffectiveTheme('auto').builtinId).toBe('github-light');
    document.body.className = '';
  });

  it('keeps every text color readable on both backgrounds of every theme', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const value = parseInt(hex.slice(at, at + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const hard: string[] = [];
    for (const { id, palette } of Object.values(THEMES)) {
      for (const text of ['fg', 'fgStrong', 'muted', 'accent', 'green', 'red', 'yellow'] as const) {
        for (const back of ['bg', 'panel'] as const) {
          const [light, dark] = [luminance(palette[text]), luminance(palette[back])].sort((a, b) => b - a);
          const ratio = (light + 0.05) / (dark + 0.05);
          if (ratio < 4.5) hard.push(`${id}: ${text} on ${back} ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(hard).toEqual([]);
  });

  it('applies inline CSS tokens for built-in themes and clears them for auto', () => {
    applyThemeToDocument('dracula');
    expect(document.body.dataset.theme).toBe('dracula');
    expect(document.body.style.getPropertyValue('--bg')).toBe('#282a36');
    expect(document.body.style.getPropertyValue('--accent')).toBe('#bd93f9');
    expect(document.body.classList.contains('theme-light')).toBe(false);

    applyThemeToDocument('strawberry-milk');
    expect(document.body.dataset.theme).toBe('strawberry-milk');
    expect(document.body.style.getPropertyValue('--bg')).toBe(THEMES['strawberry-milk'].palette.bg);
    expect(document.body.classList.contains('theme-light')).toBe(true);

    applyThemeToDocument('auto', 'dark');
    expect(document.body.dataset.theme).toBe('auto');
    expect(document.body.style.getPropertyValue('--bg')).toBe('');
    expect(document.body.style.getPropertyValue('--accent')).toBe('');
  });
});
