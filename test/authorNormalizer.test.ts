import { describe, expect, it } from 'vitest';
import {
  AuthorRegistry,
  AUTHOR_COLORS,
  foldTurkish,
  looseName,
  normalizeAuthor,
  normalizeName,
  parseGithubNoreply,
} from '../src/authorNormalizer';

describe('authorNormalizer', () => {
  it('folds Turkish characters and lowercases', () => {
    expect(foldTurkish('Tuncay Çelikkanat')).toBe('tuncay celikkanat');
    expect(foldTurkish('Şükrü Önal Ğökçe')).toBe('sukru onal gokce');
    expect(foldTurkish('İlker')).toBe('ilker');
    expect(normalizeName('  Kerem   ACAR ')).toBe('kerem acar');
  });

  it('creates a loose key without digits or punctuation', () => {
    expect(looseName('Kerem0Acar')).toBe('keremacar');
    expect(looseName('Kerem Acar')).toBe('keremacar');
    expect(looseName('Çelik 01 Kanat')).toBe('celikkanat');
  });

  it('parses GitHub noreply addresses (new and legacy format)', () => {
    expect(parseGithubNoreply('123325967+Kerem0Acar@users.noreply.github.com')).toBe('Kerem0Acar');
    expect(parseGithubNoreply('tuncaycelikkanat@users.noreply.github.com')).toBe('tuncaycelikkanat');
    expect(parseGithubNoreply('someone@example.com')).toBeNull();
  });

  it('merges Kerem Acar and Kerem0Acar into one identity', () => {
    const registry = new AuthorRegistry();
    const first = registry.resolve('Kerem Acar', 'kemracr@gmail.com');
    const second = registry.resolve('Kerem0Acar', '123325967+Kerem0Acar@users.noreply.github.com');

    expect(second.key).toBe(first.key);
    expect(second.commitCount).toBe(2);
    expect(second.name).toBe('Kerem Acar');
  });

  it('merges Turkish folding variants with different addresses', () => {
    const registry = new AuthorRegistry();
    const first = registry.resolve('Tuncay Çelikkanat', 'tuncayclkknt@gmail.com');
    const second = registry.resolve('tuncaycelikkanat', '123+TUNCAYCELIKKANAT@users.noreply.github.com');

    expect(second.key).toBe(first.key);
    expect(second.commitCount).toBe(2);
  });

  it('gives deterministic colors from the palette', () => {
    const registry = new AuthorRegistry();
    const a = registry.resolve('Kerem Acar', 'kemracr@gmail.com');
    const b = registry.resolve('Kerem0Acar', '123325967+Kerem0Acar@users.noreply.github.com');
    expect(a.color).toBe(b.color);
    expect(a.colorLight).toBe(b.colorLight);
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('handles non-Turkish fallback, missing values, new noreply identities and unmatched aliases', () => {
    expect(foldTurkish('Straße & Æ')).toBe('straße & æ');
    expect(foldTurkish(null as unknown as string)).toBe('');
    expect(parseGithubNoreply(null as unknown as string)).toBeNull();

    const registry = new AuthorRegistry({
      authorAliases: { 'nobody@nowhere.test': 'Nobody At All' },
    });
    const unknown = registry.resolve(undefined as unknown as string, undefined as unknown as string);
    expect(unknown).toMatchObject({ name: 'Unknown', email: '', key: 'name:unknown' });

    const normal = registry.resolve('Grace Hopper', 'grace@example.com');
    const legacy = registry.resolve('Grace Hopper Three', '12345+grace3@users.noreply.github.com');
    expect(legacy.key).toBe(`name:${looseName('Grace Hopper Three')}`);
    expect(legacy.commitCount).toBe(1);
    expect(normal.key).not.toBe(legacy.key);

    const alice = registry.resolve('Alice Smith', 'alice@example.com');
    const aliceNoreply = registry.resolve('Alice Smith', '123+alicesmith@users.noreply.github.com');
    expect(aliceNoreply.key).toBe(alice.key);
    expect(aliceNoreply.commitCount).toBe(2);

    const unmatched = registry.resolve('Nobody', 'nobody@example.com');
    expect(unmatched.name).toBe('Nobody');

    const aliased = new AuthorRegistry({ authorAliases: { alias: 'Kerem Acar' } });
    const canonical = aliased.resolve('Kerem Acar', 'kerem@example.com');
    expect(aliased.resolve('alias', 'other@example.com').key).toBe(canonical.key);
  });

  it('applies aliases with highest priority', () => {
    const registry = new AuthorRegistry({
      authorAliases: {
        kerem0acar: 'Kerem Acar (canonical)',
      },
    });
    const identity = registry.resolve('Kerem0Acar', '123325967+Kerem0Acar@users.noreply.github.com');
    expect(identity.name).toBe('Kerem Acar (canonical)');
  });

  it('folds decomposed accents, repeated whitespace and empty input', () => {
    expect(foldTurkish('Cafe\u0301')).toBe('cafe');
    expect(foldTurkish('  Kerem\t\n  Acar  ')).toBe('kerem acar');
    expect(foldTurkish('')).toBe('');
    expect(normalizeName('  KErem   ACAR ')).toBe('kerem acar');
  });

  it('builds loose keys from letters only and handles digit/punctuation-only names', () => {
    expect(looseName('Kerem0Acar')).toBe('keremacar');
    expect(looseName('Kerem 0 Acar!!')).toBe('keremacar');
    expect(looseName('Çelik 01 Kanat')).toBe('celikkanat');
    expect(looseName('123---')).toBe('');
    expect(looseName('')).toBe('');
  });

  it('parses new, legacy, upper-case and whitespace-padded noreply addresses', () => {
    expect(parseGithubNoreply('123325967+Kerem0Acar@users.noreply.github.com')).toBe('Kerem0Acar');
    expect(parseGithubNoreply('tuncaycelikkanat@users.noreply.github.com')).toBe('tuncaycelikkanat');
    expect(parseGithubNoreply('  123+TUNCAYCELIKKANAT@USERS.NOREPLY.GITHUB.COM  ')).toBe('TUNCAYCELIKKANAT');
    expect(parseGithubNoreply('123+foo+bar@users.noreply.github.com')).toBe('foo+bar');
    expect(parseGithubNoreply('someone@example.com')).toBeNull();
    expect(parseGithubNoreply('')).toBeNull();
  });

  it('merges by case-insensitive email and by loose name with Turkish folding', () => {
    const registry = new AuthorRegistry();
    const first = registry.resolve('Kerem Acar', 'Kerem@Example.COM');
    const second = registry.resolve('Kerem0 Acar', 'other@example.com');

    expect(second.key).toBe(first.key);
    expect(second.commitCount).toBe(2);
    expect(second.name).toBe('Kerem Acar');

    const tuncay = registry.resolve('Tuncay Çelikkanat', 'tuncay@example.com');
    const legacy = registry.resolve('tuncaycelikkanat', '123+TUNCAYCELIKKANAT@USERS.NOREPLY.GITHUB.COM');
    expect(legacy.key).toBe(tuncay.key);
    expect(legacy.commitCount).toBe(2);
  });

  it('resolves an alias by display name after the canonical identity exists', () => {
    const registry = new AuthorRegistry({
      authorAliases: {
        'kerem acar': 'Kerem Acar (canonical)',
      },
    });

    const first = registry.resolve('Kerem0Acar', '123325967+Kerem0Acar@users.noreply.github.com');
    const second = registry.resolve('Kerem Acar', 'kerem@example.com');

    expect(second.key).toBe(first.key);
    expect(second.name).toBe('Kerem Acar (canonical)');
    expect(second.commitCount).toBe(2);
  });

  it('looks up aliases keyed by a non-folded display name', () => {
    const registry = new AuthorRegistry({
      authorAliases: {
        'Kerem Acar': 'Kerem Acar (canonical)',
      },
    });

    const identity = registry.resolve('KEREM ACAR', '');

    expect(identity.name).toBe('Kerem Acar (canonical)');
    expect(identity.key).toBe('name:keremacar');
  });

  it('resolves an alias by email and lets a later custom color win', () => {
    const registry = new AuthorRegistry({
      authorAliases: {
        'kerem@example.com': 'Kerem Acar (canonical)',
      },
      authorColors: {
        'kerem@example.com': '#58a6ff',
      },
    });

    const first = registry.resolve('Kerem0Acar', 'kerem@example.com');
    const second = registry.resolve('Someone Else', 'kerem@example.com');

    expect(second.key).toBe(first.key);
    expect(second.name).toBe('Kerem Acar (canonical)');
    expect(second.color).toBe('#58a6ff');
    expect(second.colorLight).toBe('#0b5cad');
    expect(second.commitCount).toBe(2);
  });

  it('applies custom colors by folded name and keeps deterministic palette colors', () => {
    const registry = new AuthorRegistry({
      authorColors: {
        'tuncay celikkanat': '#ff00aa',
      },
    });

    const custom = registry.resolve('Tuncay Çelikkanat', 'tuncay@example.com');
    expect(custom.color).toBe('#ff00aa');
    expect(custom.colorLight).toMatch(/^#[0-9a-f]{6}$/);

    const fresh = registry.resolve('Kerem Acar', 'kerem@example.com');
    const again = registry.resolve('Kerem Acar', 'kerem@example.com');
    expect(fresh.color).toBe(again.color);
    expect(AUTHOR_COLORS).toContain(fresh.color);
    expect(fresh.colorLight).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('returns all identities with counts and keeps registries isolated', () => {
    const registry = new AuthorRegistry();
    registry.resolve('Kerem Acar', 'kerem@example.com');
    registry.resolve('Kerem0Acar', '123+Kerem0Acar@users.noreply.github.com');
    registry.resolve('Tuncay Çelikkanat', 'tuncay@example.com');

    expect(registry.all()).toHaveLength(2);
    expect(registry.all().find((author) => author.name === 'Kerem Acar')?.commitCount).toBe(2);

    const other = new AuthorRegistry();
    expect(other.all()).toHaveLength(0);
    expect(other.resolve('Kerem Acar', 'kerem@example.com').commitCount).toBe(1);
  });

  it('falls back to Unknown and a stable palette key for empty identity data', () => {
    const registry = new AuthorRegistry();
    const empty = registry.resolve('   ', '');
    const again = registry.resolve('', '');

    expect(empty.name).toBe('Unknown');
    expect(empty.key).toBe('name:unknown');
    expect(empty.commitCount).toBe(2);
    expect(again.key).toBe(empty.key);
    expect(again.commitCount).toBe(2);
    expect(empty.color).toBe(AUTHOR_COLORS[hashKey('name:unknown') % AUTHOR_COLORS.length]);
  });

  it('one-shot normalization does not share state between calls', () => {
    const first = normalizeAuthor('Kerem Acar', 'kerem@example.com');
    const second = normalizeAuthor('Kerem Acar', 'kerem@example.com');

    expect(first.commitCount).toBe(1);
    expect(second.commitCount).toBe(1);
    expect(first).not.toBe(second);
  });

  it('prefers full descriptive names over usernames or short aliases when merging identities', () => {
    const registry = new AuthorRegistry();
    registry.resolve('eeelifsu', 'elif@example.com');
    const elif = registry.resolve('Elifsu Dallı', 'elif@example.com');
    expect(elif.name).toBe('Elifsu Dallı');
    expect(elif.commitCount).toBe(2);

    registry.resolve('Kerem0Acar', '123+Kerem0Acar@users.noreply.github.com');
    const kerem = registry.resolve('Kerem Acar', 'kerem@example.com');
    expect(kerem.name).toBe('Kerem Acar');
    expect(kerem.commitCount).toBe(2);
  });

  it('ignores invalid authorColors (prevents SVG attribute injection) and prototype property names', () => {
    const registry = new AuthorRegistry({
      authorColors: { 'evil@example.com': '#fff" onload="alert(1)' },
    });
    const evil = registry.resolve('Evil', 'evil@example.com');
    expect(evil.color).toMatch(/^#[0-9a-f]{6}$/i);

    const proto1 = registry.resolve('constructor', 'constructor@example.com');
    const proto2 = registry.resolve('toString', 'tostring@example.com');
    expect(proto1.name).toBe('constructor');
    expect(proto1.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(proto2.name).toBe('toString');
    expect(proto2.color).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

function hashKey(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
