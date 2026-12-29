// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_TREE,
  blobToBase64,
  clamp,
  formatDate,
  initials,
  plural,
  relativeDate,
  shortSha,
  statusLabel,
} from '../../webview/utils';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('utils', () => {
  it('builds initials from first and last names, single names and empty input', () => {
    expect(initials('Tuncay Çelikkanat')).toBe('TÇ');
    expect(initials('Kerem Acar')).toBe('KA');
    expect(initials('  Kerem   Acar  ')).toBe('KA');
    expect(initials('Kerem')).toBe('KE');
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
  });

  it('shortens SHAs and returns the full value when shorter than the limit', () => {
    expect(shortSha('abcdef1234567890')).toBe('abcdef12');
    expect(shortSha('abcdef1234567890', 12)).toBe('abcdef123456');
    expect(shortSha('abc')).toBe('abc');
    expect(shortSha('')).toBe('');
  });

  it('formats dates with the environment locale and falls back safely', () => {
    const timestamp = Date.UTC(2026, 0, 15, 12, 30, 45);
    const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(timestamp),
    );
    expect(formatDate(timestamp)).toBe(expected);
    expect(formatDate(Number.NaN)).toEqual(expect.any(String));
  });

  it('renders relative dates for seconds, minutes, hours, days, months, years and future dates', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T12:00:00.000Z'));
    const at = (iso: string) => new Date(iso).getTime();

    expect(relativeDate(at('2026-03-01T11:59:59.000Z'))).toBe('just now');
    expect(relativeDate(at('2026-03-01T11:55:00.000Z'))).toBe('5m ago');
    expect(relativeDate(at('2026-03-01T10:00:00.000Z'))).toBe('2h ago');
    expect(relativeDate(at('2026-02-26T12:00:00.000Z'))).toBe('3d ago');
    expect(relativeDate(at('2025-12-15T12:00:00.000Z'))).toBe('2mo ago');
    expect(relativeDate(at('2024-03-01T12:00:00.000Z'))).toBe('2y ago');
    expect(relativeDate(at('2026-03-01T12:00:01.000Z'))).toBe('just now');
    expect(relativeDate(at('2026-03-01T12:05:00.000Z'))).toBe('in 5m');
  });

  it('clamps values inside, below and above a range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(clamp(0, 0, 0)).toBe(0);
  });

  it('maps every file status and falls back for unknown values', () => {
    expect(statusLabel('A')).toBe('Added');
    expect(statusLabel('M')).toBe('Modified');
    expect(statusLabel('D')).toBe('Deleted');
    expect(statusLabel('R')).toBe('Renamed');
    expect(statusLabel('C')).toBe('Copied');
    expect(statusLabel('X' as FileChangeStatus)).toBe('X');
  });

  it('exports the well-known empty tree constant', () => {
    expect(EMPTY_TREE).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  });

  it('never rounds a commit that is almost a year old down to zero years', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T12:00:00.000Z'));
    const daysAgo = (days: number) => relativeDate(Date.now() - days * 86_400_000);
    expect(daysAgo(359)).toBe('11mo ago');
    expect(daysAgo(360)).toBe('11mo ago');
    expect(daysAgo(364)).toBe('11mo ago');
    expect(daysAgo(365)).toBe('1y ago');
  });

  it('picks the singular or plural form', () => {
    expect(plural(1, 'commit')).toBe('1 commit');
    expect(plural(0, 'commit')).toBe('0 commits');
    expect(plural(2, 'match', 'matches')).toBe('2 matches');
  });
});

type FileChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'X';
describe('blobToBase64', () => {
  it('returns the payload without the data URL prefix', async () => {
    const result = await blobToBase64(new Blob(['hello'], { type: 'text/plain' }));
    expect(result).toBe('aGVsbG8=');
  });
});
