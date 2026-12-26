// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGraphLayout, type GraphLayout, type LayoutCommit } from '../../src/graphLayout';
import { buildSvg, exportPng } from '../../webview/export';

const commit = (overrides: Partial<LayoutCommit> = {}): LayoutCommit => ({
  sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parents: [],
  authorKey: 'author-1',
  authorName: 'Kerem Acar',
  authorColor: '#58a6ff',
  authorColorLight: '#0b5cad',
  date: 1_700_000_000_000,
  subject: 'commit',
  refs: [],
  ...overrides,
});

const layout = (commits: LayoutCommit[]): GraphLayout => buildGraphLayout(commits);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('buildSvg', () => {
  it('renders lanes, escaped labels, refs, merge rings and arrow markers', () => {
    const parent = commit({
      sha: '1111111111111111111111111111111111111111',
      authorName: 'A & B <C>',
      authorKey: 'lane-1',
      date: 1_699_999_000_000,
      refs: ['feature/one', 'release/2', 'hotfix/3', 'extra/4'],
    });
    const child = commit({
      sha: '2222222222222222222222222222222222222222',
      parents: [parent.sha],
      authorName: 'Tuncay Çelikkanat',
      authorKey: 'lane-2',
      authorColor: '#ff7b72',
      authorColorLight: '#b3261e',
      date: 1_700_000_000_000,
      isMerge: true,
      refs: ['main'],
    });

    const svg = buildSvg(layout([child, parent]));

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('width="');
    expect(svg).toContain('viewBox="0 0 ');
    expect(svg).toContain('A &amp; B &lt;C&gt;');
    expect(svg).toContain('feature/one');
    expect(svg).toContain('marker-end="url(#arrow-0)"');
    expect(svg).toContain('r="10"');
    expect(svg).toContain('rotate(90,');
    expect(svg).toContain('#0d1117');
    expect(svg).toContain('#30363d');
    expect(svg).toContain('fill="#f0f6fc"');
  });

  it('supports a light theme and truncates very long lane names', () => {
    const lane = commit({
      sha: '3333333333333333333333333333333333333333',
      authorName: 'This Is A Very Long Author Name Indeed',
      authorKey: 'lane-long',
      date: 1_700_000_000_000,
      refs: ['main'],
    });

    const svg = buildSvg(layout([lane]), { dark: false });
    const longName = 'This Is A Very Long Author Name Indeed';

    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('fill="#eaeef2"');
    expect(svg).toContain('fill="#24292f"');
    expect(svg).toContain(longName.slice(0, 21) + '…');
    expect(svg).not.toContain(longName);
  });

  it('uses lane offsets and does not emit NaN geometry', () => {
    const first = commit({ sha: '4444444444444444444444444444444444444444', date: 0 });
    const second = commit({
      sha: '5555555555555555555555555555555555555555',
      parents: [first.sha],
      date: 10_000,
      authorKey: 'lane-2',
      authorName: 'Tuncay',
      authorColor: '#3fb950',
      authorColorLight: '#1b6e2c',
    });

    const svg = buildSvg(layout([second, first]));

    expect(svg).not.toContain('NaN');
    expect(svg).toContain('translate(190 0)');
    expect(svg).toContain('L ');
    expect(svg).toContain('Q ');
  });
});

describe('exportPng', () => {
  const installCanvas = (options: { context?: any; blob?: Blob | null } = {}) => {
    const blob = options.blob === undefined ? new Blob(['png'], { type: 'image/png' }) : options.blob;
    const context =
      options.context === undefined
        ? {
            fillStyle: '',
            fillRect: vi.fn(),
            drawImage: vi.fn(),
          }
        : options.context;
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((callback: (value: Blob | null) => void) => callback(blob)),
    };
    const original = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : original(tag),
    );
    return { canvas, context, blob };
  };

  const installImage = (width: number, height: number, fail = false) => {
    class FakeImage {
      width = width;
      height = height;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => (fail ? this.onerror?.() : this.onload?.()));
      }
    }
    vi.stubGlobal('Image', FakeImage);
  };

  it('rasterises the SVG at the requested scale and revokes the source URL', async () => {
    const createObjectURL = vi.fn(() => 'blob:svg');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    installImage(100, 50);
    const { canvas, context } = installCanvas();

    const blob = await exportPng(layout([commit({ sha: '6666666666666666666666666666666666666666' })]), 2, false);

    expect(blob.type).toBe('image/png');
    expect(canvas.width).toBe(200);
    expect(canvas.height).toBe(100);
    expect(context.fillStyle).toBe('#ffffff');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:svg');
  });

  it('rejects when the image fails to load and still revokes the URL', async () => {
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:svg' });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    installImage(10, 10, true);
    installCanvas();

    await expect(exportPng(layout([commit()]), 2, true)).rejects.toThrow('SVG rasterisation failed.');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:svg');
  });

  it('rejects when Canvas 2D is unavailable', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:svg' });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    installImage(10, 10);
    installCanvas({ context: null });

    await expect(exportPng(layout([commit()]), 2, true)).rejects.toThrow('Canvas 2D is unavailable.');
  });

  it('rejects when PNG encoding produces no blob', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:svg' });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    installImage(10, 10);
    installCanvas({ blob: null });

    await expect(exportPng(layout([commit()]), 2, true)).rejects.toThrow('PNG encoding failed.');
  });
});
