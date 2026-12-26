// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_TREE,
  blobToBase64,
  clamp,
  downloadBlob,
  formatDate,
  initials,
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
    expect(relativeDate(at('2026-03-01T11:55:00.000Z'))).toBe('5 m ago');
    expect(relativeDate(at('2026-03-01T10:00:00.000Z'))).toBe('2 h ago');
    expect(relativeDate(at('2026-02-26T12:00:00.000Z'))).toBe('3 d ago');
    expect(relativeDate(at('2025-12-15T12:00:00.000Z'))).toBe('2 mo ago');
    expect(relativeDate(at('2024-03-01T12:00:00.000Z'))).toBe('2 y ago');
    expect(relativeDate(at('2026-03-01T12:00:01.000Z'))).toBe('scheduled just now');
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

  it('downloads a blob with a filename and revokes the object URL later', () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => 'blob:test');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const anchor = document.createElement('a');
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {});
    const remove = vi.spyOn(anchor, 'remove').mockImplementation(() => {});
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'a' ? anchor : createElement(tag),
    );

    downloadBlob(new Blob(['x'], { type: 'text/plain' }), 'graph.svg');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(anchor.href).toBe('blob:test');
    expect(anchor.download).toBe('graph.svg');
    expect(remove).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });

  it('exports the well-known empty tree constant', () => {
    expect(EMPTY_TREE).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  });
});

type FileChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'X';
describe('blobToBase64', () => {
  it('returns the payload without the data URL prefix', async () => {
    const result = await blobToBase64(new Blob(['hello'], { type: 'text/plain' }));
    expect(result).toBe('aGVsbG8=');
  });
});
