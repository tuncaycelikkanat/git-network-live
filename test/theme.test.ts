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
  it('defines the built-in themes plus auto with valid palettes and swatches', () => {
    expect(THEME_CHOICES).toHaveLength(BUILTIN_THEME_IDS.length + 1);
    expect(THEME_CHOICES[0].id).toBe('auto');

    for (const id of BUILTIN_THEME_IDS) {
      const def = THEMES[id];
      expect(def).toBeDefined();
      expect(def.label.length).toBeGreaterThan(2);
      expect(def.swatches).toHaveLength(3);
      for (const swatch of def.swatches) {
        expect(swatch).toMatch(/^#[0-9a-f]{6}$/i);
      }
      expect(def.palette.bg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(def.palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(def.palette.minimapViewportFill).toContain('rgba(');
    }
  });

  it('normalizes legacy and unknown theme values cleanly', () => {
    expect(normalizeThemePreference(undefined)).toBe('auto');
    expect(normalizeThemePreference('dark')).toBe('github-dark');
    expect(normalizeThemePreference('light')).toBe('github-light');
    expect(normalizeThemePreference('tokyo-night')).toBe('tokyo-night');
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

  it('applies inline CSS tokens for built-in themes and clears them for auto', () => {
    applyThemeToDocument('dracula');
    expect(document.body.dataset.theme).toBe('dracula');
    expect(document.body.style.getPropertyValue('--bg')).toBe('#282a36');
    expect(document.body.style.getPropertyValue('--accent')).toBe('#bd93f9');
    expect(document.body.classList.contains('theme-light')).toBe(false);

    applyThemeToDocument('solarized-light');
    expect(document.body.dataset.theme).toBe('solarized-light');
    expect(document.body.style.getPropertyValue('--bg')).toBe('#fdf6e3');
    expect(document.body.classList.contains('theme-light')).toBe(true);

    applyThemeToDocument('auto', 'dark');
    expect(document.body.dataset.theme).toBe('auto');
    expect(document.body.style.getPropertyValue('--bg')).toBe('');
    expect(document.body.style.getPropertyValue('--accent')).toBe('');
  });
});
