/**
 * Author identity resolution.
 *
 * Identities are merged in this order of confidence:
 *  1. exact email (case-insensitive),
 *  2. a loose name key (Turkish folding, digits/punctuation removed),
 *  3. a GitHub noreply username when it matches a known loose name.
 *
 * `authorAliases` maps an email or folded name to a canonical display name.
 * `authorColors` maps an email or folded name to a hex color.
 */

export const AUTHOR_COLORS = ['#58a6ff', '#3fb950', '#bc8cff', '#d29922', '#f778ba', '#ff7b72', '#39c5cf', '#e3b341'];

export const AUTHOR_COLORS_LIGHT = [
  '#0b5cad',
  '#1b6e2c',
  '#6b3fa0',
  '#8a5a00',
  '#a13468',
  '#b3261e',
  '#0f6b72',
  '#8a6400',
];

const DARK_TO_LIGHT: Record<string, string> = {
  '#58a6ff': AUTHOR_COLORS_LIGHT[0],
  '#3fb950': AUTHOR_COLORS_LIGHT[1],
  '#bc8cff': AUTHOR_COLORS_LIGHT[2],
  '#d29922': AUTHOR_COLORS_LIGHT[3],
  '#f778ba': AUTHOR_COLORS_LIGHT[4],
  '#ff7b72': AUTHOR_COLORS_LIGHT[5],
  '#39c5cf': AUTHOR_COLORS_LIGHT[6],
  '#e3b341': AUTHOR_COLORS_LIGHT[7],
};

const TURKISH_MAP: Record<string, string> = {
  ç: 'c',
  Ç: 'C',
  ş: 's',
  Ş: 'S',
  ğ: 'g',
  Ğ: 'G',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  Ö: 'O',
  ü: 'u',
  Ü: 'U',
};

/** Fold Turkish characters and other accents to ASCII, lowercase, collapse spaces. */
export function foldTurkish(value: string): string {
  let folded = (value ?? '').replace(/[çÇşŞğĞıİöÖüÜ]/g, (ch) => TURKISH_MAP[ch] ?? ch);
  folded = folded.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return folded.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Normalized display key: folded, single-spaced, lowercase. */
export function normalizeName(value: string): string {
  return foldTurkish(value);
}

/**
 * Aggressive matching key used only to detect the same person spelled with
 * extra digits/punctuation (`Kerem0Acar` vs `Kerem Acar`). Digits are removed
 * deliberately so GitHub usernames and display names stay joinable.
 */
export function looseName(value: string): string {
  return normalizeName(value)
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/\d+/g, '');
}

/** Extract the username from a GitHub noreply email. */
export function parseGithubNoreply(email: string): string | null {
  const match = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i.exec((email ?? '').trim());
  return match ? match[1] : null;
}

function hashString(value: string): number {
  // FNV-1a, stable across runs and platforms.
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface AuthorIdentity {
  key: string;
  name: string;
  email: string;
  color: string;
  colorLight: string;
  commitCount: number;
}

export interface AuthorRegistryOptions {
  authorAliases?: Record<string, string>;
  authorColors?: Record<string, string>;
}

function nameQualityScore(value: string): number {
  let score = 0;
  if (value.includes(' ')) score += 100; // Real full name ("Elifsu Dallı", "Kerem Acar")
  if (/[A-ZÇŞĞİÖÜ]/.test(value) && /[a-zçşğıöü]/.test(value)) score += 30; // Mixed case
  if (!/\d/.test(value)) score += 20; // No digits (avoids "Kerem0Acar")
  if (!/[-_]/.test(value)) score += 10; // No username punctuation
  score += Math.min(value.length, 40);
  return score;
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isValidHexColor(value: string): boolean {
  return HEX_COLOR_RE.test(value.trim());
}

export class AuthorRegistry {
  private readonly identities = new Map<string, AuthorIdentity>();
  private readonly byEmail = new Map<string, string>();
  private readonly byLoose = new Map<string, string>();
  private readonly aliases = new Map<string, string>();
  private readonly colors = new Map<string, string>();

  constructor(options: AuthorRegistryOptions = {}) {
    for (const [k, v] of Object.entries(options.authorAliases ?? {})) {
      if (typeof v === 'string' && v.trim()) {
        this.aliases.set(k.trim().toLowerCase(), v.trim());
        this.aliases.set(normalizeName(k), v.trim());
      }
    }
    for (const [k, v] of Object.entries(options.authorColors ?? {})) {
      if (typeof v === 'string' && isValidHexColor(v)) {
        const clean = v.trim();
        this.colors.set(k.trim().toLowerCase(), clean);
        this.colors.set(normalizeName(k), clean);
      }
    }
  }

  resolve(rawName: string, rawEmail: string): AuthorIdentity {
    const trimmedRawName = (rawName ?? '').trim();
    const hasRealName = trimmedRawName.length > 0;
    const name = trimmedRawName || 'Unknown';
    const email = (rawEmail ?? '').trim();
    const foldedEmail = email.toLowerCase();
    const foldedName = hasRealName ? normalizeName(name) : '';
    const loose = hasRealName ? looseName(name) : '';
    const aliasCanonical = this.lookupAlias(foldedEmail, foldedName);
    const aliasLoose = aliasCanonical ? looseName(aliasCanonical) : '';

    let identity: AuthorIdentity | undefined;

    if (aliasCanonical) {
      const aliasId = aliasLoose ? this.byLoose.get(aliasLoose) : undefined;
      if (aliasId) identity = this.identities.get(aliasId);
      if (!identity && foldedEmail) {
        const canonicalEmail = this.byEmail.get(foldedEmail);
        if (canonicalEmail) identity = this.identities.get(canonicalEmail);
      }
    }

    if (!identity && !hasRealName && !foldedEmail) {
      identity = this.identities.get('name:unknown');
    }

    if (!identity && foldedEmail) {
      const existingId = this.byEmail.get(foldedEmail);
      if (existingId) identity = this.identities.get(existingId);
    }

    if (!identity && loose) {
      const existingId = this.byLoose.get(loose);
      if (existingId) identity = this.identities.get(existingId);
    }

    if (!identity && foldedEmail) {
      const noreplyUser = parseGithubNoreply(foldedEmail);
      if (noreplyUser) {
        const existingId = this.byLoose.get(looseName(noreplyUser));
        if (existingId) identity = this.identities.get(existingId);
      }
    }

    if (identity) {
      if (aliasCanonical && identity.name !== aliasCanonical) {
        identity.name = aliasCanonical;
      } else if (!aliasCanonical && name !== 'Unknown' && nameQualityScore(name) > nameQualityScore(identity.name)) {
        identity.name = name;
      }
      if (foldedEmail) this.byEmail.set(foldedEmail, identity.key);
      if (loose) this.byLoose.set(loose, identity.key);
      if (aliasLoose) this.byLoose.set(aliasLoose, identity.key);
      const noreplyUser = foldedEmail ? parseGithubNoreply(foldedEmail) : null;
      if (noreplyUser) {
        const userLoose = looseName(noreplyUser);
        if (userLoose && !this.byLoose.has(userLoose)) this.byLoose.set(userLoose, identity.key);
      }
      identity.commitCount += 1;
      // A later explicit alias/color still wins when supplied.
      const colors = this.colorsFor(identity.key, foldedEmail, foldedName);
      if (colors) {
        identity.color = colors.color;
        identity.colorLight = colors.colorLight;
      }
      return identity;
    }

    const id =
      foldedEmail && !parseGithubNoreply(foldedEmail)
        ? foldedEmail
        : `name:${loose || aliasLoose || foldedEmail || foldedName || 'unknown'}`;
    const colors = this.colorsFor(id, foldedEmail, foldedName);
    const paletteIndex = hashString(id) % AUTHOR_COLORS.length;
    const created: AuthorIdentity = {
      key: id,
      name: aliasCanonical ?? name,
      email: foldedEmail,
      color: colors?.color ?? AUTHOR_COLORS[paletteIndex],
      colorLight: colors?.colorLight ?? AUTHOR_COLORS_LIGHT[paletteIndex],
      commitCount: 1,
    };
    this.identities.set(id, created);
    if (foldedEmail) this.byEmail.set(foldedEmail, id);
    if (loose) this.byLoose.set(loose, id);
    if (aliasLoose) this.byLoose.set(aliasLoose, id);
    const noreplyUser = foldedEmail ? parseGithubNoreply(foldedEmail) : null;
    if (noreplyUser) {
      const userLoose = looseName(noreplyUser);
      if (userLoose && !this.byLoose.has(userLoose)) this.byLoose.set(userLoose, id);
    }
    return created;
  }

  private lookupAlias(foldedEmail: string, foldedName: string): string | null {
    return this.aliases.get(foldedEmail) ?? this.aliases.get(foldedName) ?? null;
  }

  private colorsFor(id: string, email: string, foldedName: string) {
    const override =
      this.colors.get(email.toLowerCase()) ??
      this.colors.get(foldedName) ??
      this.colors.get(foldTurkish(foldedName)) ??
      '';
    if (!override || !isValidHexColor(override)) return null;
    const light =
      DARK_TO_LIGHT[override.toLowerCase()] ?? AUTHOR_COLORS_LIGHT[hashString(id) % AUTHOR_COLORS_LIGHT.length];
    return { color: override, colorLight: light };
  }

  all(): AuthorIdentity[] {
    return [...this.identities.values()];
  }
}

/** Convenience helper for one-shot normalization (does not merge across calls). */
export function normalizeAuthor(name: string, email: string, options: AuthorRegistryOptions = {}): AuthorIdentity {
  return new AuthorRegistry(options).resolve(name, email);
}
