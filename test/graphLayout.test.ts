import { describe, expect, it } from 'vitest';
import { AUTHOR_COLORS } from '../src/authorNormalizer';
import {
  BRANCH_COLORS_DARK,
  branchNameFromMerge,
  buildGraphLayout,
  buildTimeAxis,
  estimateTextWidth,
  fitText,
  formatGap,
  labelHeight,
  nodeRadius,
  placeRailNames,
  placeRefLabels,
  type GraphLayout,
  type LayoutCommit,
} from '../src/graphLayout';

const base = (overrides: Partial<LayoutCommit>): LayoutCommit => ({
  sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parents: [],
  authorKey: 'author-1',
  authorName: 'Kerem Acar',
  authorColor: AUTHOR_COLORS[0],
  authorColorLight: '#0b5cad',
  date: 1_700_000_000_000,
  subject: 'commit',
  refs: [],
  ...overrides,
});

describe('graphLayout', () => {
  it('creates one swimlane per author and places newer commits to the right', () => {
    const old = base({
      sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      authorKey: 'author-2',
      authorName: 'Tuncay Çelikkanat',
      authorColor: AUTHOR_COLORS[1],
      authorColorLight: '#1b6e2c',
      date: 1_699_999_000_000,
      subject: 'older',
    });
    const recent = base({
      sha: 'cccccccccccccccccccccccccccccccccccccccc',
      parents: [old.sha],
      date: 1_700_000_000_000,
      subject: 'newer',
    });

    const layout = buildGraphLayout([recent, old]);

    expect(layout.lanes).toHaveLength(2);
    expect(layout.lanes[0].name).toBe('Kerem Acar');
    expect(layout.lanes[1].name).toBe('Tuncay Çelikkanat');
    expect(layout.nodes.get(recent.sha)?.laneIndex).toBe(0);
    expect(layout.nodes.get(old.sha)?.laneIndex).toBe(1);
    expect(layout.nodes.get(recent.sha)?.x).toBeGreaterThan(layout.nodes.get(old.sha)?.x ?? 0);
    expect(layout.nodes.get(old.sha)?.y).toBeGreaterThan(layout.nodes.get(recent.sha)?.y ?? 0);
  });

  it('emits forward orthogonal edges with rounded corners (parent -> child)', () => {
    const parent = base({
      sha: 'dddddddddddddddddddddddddddddddddddddddd',
      date: 1_699_999_000_000,
    });
    const child = base({
      sha: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      parents: [parent.sha],
      date: 1_700_000_000_000,
    });

    const layout = buildGraphLayout([child, parent]);
    const edge = layout.edges.find((item) => item.from === parent.sha && item.to === child.sha);
    const parentNode = layout.nodes.get(parent.sha);
    const childNode = layout.nodes.get(child.sha);
    expect(parentNode).toBeDefined();
    expect(childNode).toBeDefined();
    expect(edge).toBeDefined();
    expect(edge?.path.startsWith('M')).toBe(true);
    expect(edge?.path).toContain('L');
  });

  it('compresses gaps longer than one hour on the compact time axis', () => {
    const minute = base({ sha: '1111111111111111111111111111111111111111', date: 1_700_000_000_000 });
    const hour = base({
      sha: '2222222222222222222222222222222222222222',
      parents: [minute.sha],
      date: 1_700_000_600_000,
    });
    const day = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [hour.sha],
      date: 1_700_086_400_000,
    });
    const year = base({
      sha: '4444444444444444444444444444444444444444',
      parents: [day.sha],
      date: 1_731_676_800_000,
    });

    const layout = buildGraphLayout([year, day, hour, minute]);

    expect(layout.compressedGapCount).toBe(2);
    const linearSeconds = ((year.date - minute.date) / 1000) * 0.011 + 3 * 24;
    expect(layout.maxX).toBeLessThan(linearSeconds);
  });

  it('deduplicates tracking refs and can show all refs when requested', () => {
    const commit = base({
      sha: 'ffffffffffffffffffffffffffffffffffffffff',
      refs: ['main', 'origin/main', 'v1.0.0'],
      refKinds: { main: 'local', 'origin/main': 'remote', 'v1.0.0': 'tag' },
    });

    const deduped = buildGraphLayout([commit]);
    expect(deduped.nodes.get(commit.sha)?.refs).toEqual(['main', 'v1.0.0']);

    const withRemotes = buildGraphLayout([commit], { dedupeTrackingRefs: false });
    expect(withRemotes.nodes.get(commit.sha)?.refs).toEqual(['main', 'origin/main', 'v1.0.0']);

    const noRemotes = buildGraphLayout([commit], { showRemoteRefs: false });
    expect(noRemotes.nodes.get(commit.sha)?.refs).toEqual(['main', 'v1.0.0']);
  });

  it('handles missing refs/kinds, multi-parent routing and unloaded parents', () => {
    const parent = base({
      sha: 'dddddddddddddddddddddddddddddddddddddddd',
      date: 1_699_999_000_000,
    });
    const olderParent = base({
      sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      date: 1_699_998_000_000,
    });
    const merge = base({
      sha: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      parents: [parent.sha, olderParent.sha],
      isMerge: undefined as unknown as boolean,
      refs: undefined as unknown as string[],
      refKinds: undefined as unknown as Record<string, 'local' | 'remote' | 'tag'>,
      date: 1_700_000_000_000,
    });
    const missingParent = base({
      sha: '9999999999999999999999999999999999999999',
      parents: ['ffffffffffffffffffffffffffffffffffffffff'],
      date: 1_700_001_000_000,
    });

    const layout = buildGraphLayout([merge, missingParent, parent, olderParent]);

    expect(layout.nodes.get(merge.sha)?.refs).toEqual([]);
    expect(layout.nodes.get(merge.sha)?.isMerge).toBe(true);
    expect(layout.edges.some((edge) => edge.from === 'ffffffffffffffffffffffffffffffffffffffff')).toBe(false);
    const routed = layout.edges.find((edge) => edge.from === olderParent.sha && edge.to === merge.sha);
    expect(routed?.path.startsWith('M')).toBe(true);

    const explicitNonMerge = buildGraphLayout([
      base({ sha: '7777777777777777777777777777777777777777', parents: [parent.sha], isMerge: false }),
    ]);
    expect(explicitNonMerge.nodes.get('7777777777777777777777777777777777777777')?.isMerge).toBe(false);
  });

  it('returns an empty graph with stable minimum dimensions', () => {
    const layout = buildGraphLayout([]);

    expect(layout.lanes).toHaveLength(0);
    expect(layout.nodes.size).toBe(0);
    expect(layout.edges).toHaveLength(0);
    expect(layout.width).toBe(320);
    expect(layout.height).toBe(160);
    expect(layout.maxX).toBe(0);
    expect(layout.minX).toBe(0);
    expect(layout.timeMin).toBe(0);
    expect(layout.timeMax).toBe(0);
    expect(layout.compressedGapCount).toBe(0);
  });

  it('places a single commit at the origin with minimum lane height', () => {
    const commit = base({ sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    const layout = buildGraphLayout([commit]);

    expect(layout.width).toBe(320);
    expect(layout.height).toBe(160);
    expect(layout.maxX).toBe(0);
    expect(layout.lanes).toHaveLength(1);
    expect(layout.lanes[0].commitCount).toBe(1);
    expect(layout.nodes.get(commit.sha)).toMatchObject({
      x: 0,
      y: 32,
      laneIndex: 0,
      laneKey: 'author-1',
      isMerge: false,
    });
    expect(layout.edges).toHaveLength(0);
  });

  it('separates commits that share a timestamp without collapsing the graph', () => {
    const sameDay = 1_700_000_000_000;
    const parent = base({ sha: '1111111111111111111111111111111111111111', date: sameDay });
    const child = base({ sha: '2222222222222222222222222222222222222222', parents: [parent.sha], date: sameDay });
    const merge = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [parent.sha, child.sha],
      date: sameDay,
      isMerge: true,
    });

    const layout = buildGraphLayout([merge, child, parent]);
    const parentX = layout.nodes.get(parent.sha)!.x;
    const childX = layout.nodes.get(child.sha)!.x;
    const mergeX = layout.nodes.get(merge.sha)!.x;

    expect(new Set([parentX, childX, mergeX]).size).toBe(3);
    expect(parentX).toBeLessThan(childX);
    expect(childX).toBeLessThan(mergeX);
  });

  it('applies compact time options and counts compressed gaps', () => {
    const first = base({ sha: '1111111111111111111111111111111111111111', date: 0 });
    const close = base({
      sha: '2222222222222222222222222222222222222222',
      parents: [first.sha],
      date: 10_000,
    });
    const far = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [close.sha],
      date: 1_000_000,
    });

    const layout = buildGraphLayout([far, close, first], {
      minSlotPx: 10,
      pxPerSecond: 0.1,
      maxGapSeconds: 60,
      laneHeight: 40,
    });

    expect(layout.compressedGapCount).toBe(1);
    expect(layout.nodes.get(first.sha)?.x).toBe(0);
    expect(layout.nodes.get(close.sha)?.x).toBe(10);
    expect(layout.nodes.get(far.sha)?.x).toBe(20);
    expect(layout.width).toBe(320);
    expect(layout.height).toBe(160);
    expect(layout.laneHeight).toBe(40);
    expect(layout.nodes.get(first.sha)?.y).toBe(32);
  });

  it('keeps a gap at the compression boundary and compresses just past it', () => {
    const first = base({ sha: '1111111111111111111111111111111111111111', date: 0 });
    const boundary = base({
      sha: '2222222222222222222222222222222222222222',
      parents: [first.sha],
      date: 100_000,
    });
    const over = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [boundary.sha],
      date: 200_001,
    });

    const layout = buildGraphLayout([over, boundary, first], {
      minSlotPx: 10,
      pxPerSecond: 1,
      maxGapSeconds: 100,
    });

    expect(layout.compressedGapCount).toBe(1);
    expect(layout.nodes.get(first.sha)?.x).toBe(0);
    expect(layout.nodes.get(boundary.sha)?.x).toBe(100);
    expect(layout.nodes.get(over.sha)?.x).toBe(200);
  });

  it('routes same-timestamp edges with a lane jog and no NaN coordinates', () => {
    const parent = base({
      sha: 'dddddddddddddddddddddddddddddddddddddddd',
      authorKey: 'author-2',
      authorName: 'Tuncay Çelikkanat',
      date: 1_700_000_000_000,
    });
    const child = base({
      sha: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      parents: [parent.sha],
      date: 1_700_000_000_000,
    });

    const layout = buildGraphLayout([child, parent]);
    const edge = layout.edges.find((item) => item.from === parent.sha && item.to === child.sha)!;

    expect(layout.nodes.get(child.sha)!.x).toBeGreaterThan(layout.nodes.get(parent.sha)!.x);
    expect(edge.path.startsWith('M')).toBe(true);
    expect(edge.path).toContain('Q');
    expect(edge.path).not.toContain('NaN');
  });

  it('draws one edge per parent in order and skips unloaded parents', () => {
    const firstParent = base({
      sha: '1111111111111111111111111111111111111111',
      authorKey: 'author-2',
      authorName: 'Tuncay Çelikkanat',
      date: 1_699_999_000_000,
    });
    const secondParent = base({
      sha: '2222222222222222222222222222222222222222',
      authorKey: 'author-3',
      authorName: 'Mehmet Emin AYDIN',
      date: 1_699_998_000_000,
    });
    const merge = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [secondParent.sha, firstParent.sha, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'],
      isMerge: true,
      date: 1_700_000_000_000,
    });

    const layout = buildGraphLayout([merge, secondParent, firstParent]);
    const incoming = layout.edges.filter((edge) => edge.to === merge.sha);

    expect(incoming).toHaveLength(2);
    expect(incoming.map((edge) => edge.from)).toEqual([secondParent.sha, firstParent.sha]);
    expect(incoming.every((edge) => edge.color === merge.authorColor)).toBe(true);
    expect(layout.nodes.get(merge.sha)?.isMerge).toBe(true);
  });

  it('honours explicit isMerge=false but still draws both parent edges', () => {
    const first = base({ sha: '1111111111111111111111111111111111111111', date: 1_699_999_000_000 });
    const second = base({ sha: '2222222222222222222222222222222222222222', date: 1_699_998_000_000 });
    const pseudo = base({
      sha: '3333333333333333333333333333333333333333',
      parents: [first.sha, second.sha],
      isMerge: false,
      date: 1_700_000_000_000,
    });

    const layout = buildGraphLayout([pseudo, first, second]);

    expect(layout.nodes.get(pseudo.sha)?.isMerge).toBe(false);
    expect(layout.edges.filter((edge) => edge.to === pseudo.sha)).toHaveLength(2);
  });

  it('keeps remote refs when there is no local ref and respects unknown kinds', () => {
    const commit = base({
      sha: 'ffffffffffffffffffffffffffffffffffffffff',
      refs: ['origin/main', 'v1.0.0', 'weird/ref'],
      refKinds: { 'origin/main': 'remote', 'v1.0.0': 'tag' },
    });

    expect(buildGraphLayout([commit]).nodes.get(commit.sha)?.refs).toEqual(['origin/main', 'v1.0.0', 'weird/ref']);
    expect(buildGraphLayout([commit], { showRemoteRefs: false }).nodes.get(commit.sha)?.refs).toEqual([
      'v1.0.0',
      'weird/ref',
    ]);
    expect(buildGraphLayout([commit], { dedupeTrackingRefs: false }).nodes.get(commit.sha)?.refs).toEqual([
      'origin/main',
      'v1.0.0',
      'weird/ref',
    ]);
  });

  it('orders lanes by first appearance and counts commits per lane', () => {
    const first = base({
      sha: '1111111111111111111111111111111111111111',
      authorKey: 'a',
      authorName: 'Kerem',
      date: 1_700_000_000_000,
    });
    const second = base({
      sha: '2222222222222222222222222222222222222222',
      authorKey: 'b',
      authorName: 'Tuncay',
      date: 1_700_000_600_000,
    });
    const third = base({
      sha: '3333333333333333333333333333333333333333',
      authorKey: 'a',
      authorName: 'Kerem',
      date: 1_700_001_200_000,
    });

    const layout = buildGraphLayout([third, first, second]);

    expect(layout.lanes.map((lane) => lane.key)).toEqual(['a', 'b']);
    expect(layout.lanes.map((lane) => lane.commitCount)).toEqual([2, 1]);
    expect(layout.nodes.get(third.sha)?.laneIndex).toBe(0);
    expect(layout.nodes.get(second.sha)?.laneIndex).toBe(1);
    expect(layout.nodes.get(first.sha)?.y).toBe(layout.nodes.get(third.sha)?.y);
    expect(layout.nodes.get(second.sha)?.y).toBeGreaterThan(layout.nodes.get(first.sha)?.y ?? 0);
    expect(layout.nodes.get(third.sha)?.x).toBeGreaterThan(layout.nodes.get(first.sha)?.x ?? 0);
  });

  it('uses custom lane height and width for sparse long timelines', () => {
    const first = base({ sha: '1111111111111111111111111111111111111111', date: 0 });
    const second = base({
      sha: '2222222222222222222222222222222222222222',
      parents: [first.sha],
      authorKey: 'author-2',
      authorName: 'Tuncay Çelikkanat',
      authorColor: '#ff7b72',
      authorColorLight: '#b3261e',
      date: 1_000_000,
    });

    const layout = buildGraphLayout([first, second], {
      laneHeight: 100,
      minSlotPx: 10,
      pxPerSecond: 1,
      maxGapSeconds: 100_000,
    });

    expect(layout.laneHeight).toBe(100);
    expect(layout.height).toBe(240);
    expect(layout.nodes.get(first.sha)?.y).toBe(50);
    expect(layout.nodes.get(second.sha)?.y).toBe(150);
    expect(layout.maxX).toBe(1000);
    expect(layout.width).toBe(1080);
  });

  it('separates parallel branches onto distinct horizontal rails in branch mode', () => {
    const baseCommit = base({ sha: '1000000000000000000000000000000000000001', date: 1_700_000_000_000 });
    const mainTip = base({
      sha: '1000000000000000000000000000000000000002',
      parents: [baseCommit.sha],
      date: 1_700_003_600_000,
      refs: ['main'],
    });
    const featureCommit = base({
      sha: '1000000000000000000000000000000000000003',
      parents: [baseCommit.sha],
      date: 1_700_001_800_000,
      refs: ['feature/auth'],
    });

    const branchLayout = buildGraphLayout([mainTip, featureCommit, baseCommit], { layoutMode: 'branch' });
    expect(branchLayout.mode).toBe('branch');
    expect(branchLayout.rails.length).toBeGreaterThanOrEqual(2);
    expect(branchLayout.nodes.get(mainTip.sha)?.y).not.toBe(branchLayout.nodes.get(featureCommit.sha)?.y);
    // Nodes keep author color while edges use branch rail color
    expect(branchLayout.nodes.get(featureCommit.sha)?.color).toBe(AUTHOR_COLORS[0]);

    // Author mode also fans out parallel branches into sub-lanes inside one author band
    const authorLayout = buildGraphLayout([mainTip, featureCommit, baseCommit], { layoutMode: 'author' });
    expect(authorLayout.nodes.get(mainTip.sha)?.y).not.toBe(authorLayout.nodes.get(featureCommit.sha)?.y);
  });

  it('offsets vertical ports when a node has both an incoming merge and outgoing fork on the same side', () => {
    const c1 = base({ sha: '2000000000000000000000000000000000000001', date: 1_700_000_000_000 });
    const feat1 = base({
      sha: '2000000000000000000000000000000000000002',
      parents: [c1.sha],
      date: 1_700_001_000_000,
      refs: ['feat/one'],
    });
    const merge1 = base({
      sha: '2000000000000000000000000000000000000003',
      parents: [c1.sha, feat1.sha],
      date: 1_700_002_000_000,
      refs: ['develop'],
    });
    const feat2 = base({
      sha: '2000000000000000000000000000000000000004',
      parents: [merge1.sha],
      date: 1_700_003_000_000,
      refs: ['feat/two'],
    });

    const layout = buildGraphLayout([feat2, merge1, feat1, c1], { layoutMode: 'branch' });
    const mergeIn = layout.edges.find((e) => e.from === feat1.sha && e.to === merge1.sha)!;
    const forkOut = layout.edges.find((e) => e.from === merge1.sha && e.to === feat2.sha)!;

    expect(mergeIn.kind).toBe('merge');
    expect(forkOut.kind).toBe('fork');

    const mergeNode = layout.nodes.get(merge1.sha)!;
    // Incoming merge ends slightly left of center, outgoing fork starts slightly right of center.
    expect(mergeIn.path).toContain(`L ${mergeNode.x - 5.5} `);
    expect(forkOut.path.startsWith(`M ${mergeNode.x + 5.5} `)).toBe(true);
  });

  it('keeps newer same-second commit bursts strictly to the right of older bursts', () => {
    const t1 = 1_798_284_543_000;
    const t2 = 1_798_286_344_000;
    const a1 = base({ sha: '3000000000000000000000000000000000000001', date: t1 });
    const a2 = base({ sha: '3000000000000000000000000000000000000002', parents: [a1.sha], date: t1 });
    const a3 = base({ sha: '3000000000000000000000000000000000000003', parents: [a2.sha], date: t1 });
    const a4 = base({
      sha: '3000000000000000000000000000000000000004',
      parents: [a3.sha],
      date: t1,
      refs: ['v1.0.21'],
      refKinds: { 'v1.0.21': 'tag' },
    });

    const b1 = base({ sha: '3000000000000000000000000000000000000005', parents: [a4.sha], date: t2 });
    const b2 = base({
      sha: '3000000000000000000000000000000000000006',
      parents: [b1.sha],
      date: t2,
      refs: ['main', 'v1.0.23'],
      refKinds: { main: 'local', 'v1.0.23': 'tag' },
    });

    const layout = buildGraphLayout([b2, b1, a4, a3, a2, a1], { layoutMode: 'branch' });
    expect(layout.nodes.get(b1.sha)!.x).toBeGreaterThan(layout.nodes.get(a4.sha)!.x);
    expect(layout.nodes.get(b2.sha)!.x).toBeGreaterThan(layout.nodes.get(b1.sha)!.x);
  });

  it('keeps children strictly to the right of parents even with clock-skewed timestamps', () => {
    const parent = base({
      sha: '4000000000000000000000000000000000000001',
      date: 1_700_100_000_000,
    });
    const child = base({
      sha: '4000000000000000000000000000000000000002',
      parents: [parent.sha],
      date: 1_700_000_000_000, // Earlier than parent!
    });

    const branchLayout = buildGraphLayout([child, parent], { layoutMode: 'branch' });
    expect(branchLayout.nodes.get(child.sha)!.x).toBeGreaterThan(branchLayout.nodes.get(parent.sha)!.x);

    const authorLayout = buildGraphLayout([child, parent], { layoutMode: 'author' });
    expect(authorLayout.nodes.get(child.sha)!.x).toBeGreaterThan(authorLayout.nodes.get(parent.sha)!.x);
  });

  it('separates feature branches onto different rails when a merge-out corridor overlaps the next branch', () => {
    const devBase = base({
      sha: '5000000000000000000000000000000000000001',
      date: 1_700_000_000_000,
    });
    const a1 = base({
      sha: '5000000000000000000000000000000000000002',
      parents: [devBase.sha],
      date: 1_700_001_000_000,
    });
    const a2 = base({
      sha: '5000000000000000000000000000000000000003',
      parents: [a1.sha],
      date: 1_700_002_000_000,
      refs: ['origin/fix/branch-a'],
    });
    const b1 = base({
      sha: '5000000000000000000000000000000000000004',
      parents: [devBase.sha],
      date: 1_700_003_000_000,
    });
    const b2 = base({
      sha: '5000000000000000000000000000000000000005',
      parents: [b1.sha],
      date: 1_700_004_000_000,
      refs: ['origin/fix/branch-b'],
    });
    const mergeA = base({
      sha: '5000000000000000000000000000000000000006',
      parents: [devBase.sha, a2.sha],
      date: 1_700_005_000_000,
    });
    const mergeB = base({
      sha: '5000000000000000000000000000000000000007',
      parents: [mergeA.sha, b2.sha],
      date: 1_700_006_000_000,
      refs: ['develop'],
    });

    const layout = buildGraphLayout([mergeB, mergeA, b2, b1, a2, a1, devBase], { layoutMode: 'branch' });
    expect(layout.nodes.get(a2.sha)!.railIndex).not.toBe(layout.nodes.get(b2.sha)!.railIndex);
  });

  it('fans out multiple outgoing forks on the same side with distinct starting X coordinates', () => {
    const devBase = base({
      sha: '6000000000000000000000000000000000000001',
      date: 1_700_000_000_000,
    });
    const devTip = base({
      sha: '6000000000000000000000000000000000000002',
      parents: [devBase.sha],
      date: 1_700_005_000_000,
      refs: ['develop'],
    });
    const feat1 = base({
      sha: '6000000000000000000000000000000000000003',
      parents: [devBase.sha],
      date: 1_700_001_000_000,
      refs: ['feat/one'],
    });
    const feat2 = base({
      sha: '6000000000000000000000000000000000000004',
      parents: [devBase.sha],
      date: 1_700_002_000_000,
      refs: ['feat/two'],
    });

    const layout = buildGraphLayout([devTip, feat2, feat1, devBase], { layoutMode: 'branch' });
    const node1 = layout.nodes.get(feat1.sha)!;
    const node2 = layout.nodes.get(feat2.sha)!;
    expect(node1.y).not.toBe(node2.y);

    const fork1 = layout.edges.find((e) => e.from === devBase.sha && e.to === feat1.sha)!;
    const fork2 = layout.edges.find((e) => e.from === devBase.sha && e.to === feat2.sha)!;
    expect(fork1.kind).toBe('fork');
    expect(fork2.kind).toBe('fork');

    const startX = (path: string) => Number(/^M (-?\d+(?:\.\d+)?) /.exec(path)?.[1]);
    const x1 = startX(fork1.path);
    const x2 = startX(fork2.path);
    expect(x1).not.toBe(x2);

    const parentY = layout.nodes.get(devBase.sha)!.y;
    const deeperX = Math.abs(node1.y - parentY) > Math.abs(node2.y - parentY) ? x1 : x2;
    const shallowerX = Math.abs(node1.y - parentY) > Math.abs(node2.y - parentY) ? x2 : x1;
    expect(shallowerX).toBeGreaterThan(deeperX);
  });

  it('keeps sequential feature PRs on the same rail without zig-zagging', () => {
    const dev0 = base({ sha: '7000000000000000000000000000000000000001', date: 1_700_000_000_000 });
    const f1 = base({
      sha: '7000000000000000000000000000000000000002',
      parents: [dev0.sha],
      date: 1_700_001_000_000,
    });
    const dev1 = base({
      sha: '7000000000000000000000000000000000000003',
      parents: [dev0.sha, f1.sha],
      date: 1_700_002_000_000,
    });
    const f2 = base({
      sha: '7000000000000000000000000000000000000004',
      parents: [dev1.sha],
      date: 1_700_003_000_000,
    });
    const dev2 = base({
      sha: '7000000000000000000000000000000000000005',
      parents: [dev1.sha, f2.sha],
      date: 1_700_004_000_000,
    });
    const f3 = base({
      sha: '7000000000000000000000000000000000000006',
      parents: [dev2.sha],
      date: 1_700_005_000_000,
    });
    const dev3 = base({
      sha: '7000000000000000000000000000000000000007',
      parents: [dev2.sha, f3.sha],
      date: 1_700_006_000_000,
      refs: ['develop'],
    });

    const layout = buildGraphLayout([dev3, f3, dev2, f2, dev1, f1, dev0], { layoutMode: 'branch' });
    const r1 = layout.nodes.get(f1.sha)!.railIndex;
    const r2 = layout.nodes.get(f2.sha)!.railIndex;
    const r3 = layout.nodes.get(f3.sha)!.railIndex;
    expect(r1).toBe(r2);
    expect(r2).toBe(r3);
  });

  it('nests shorter parallel branches closer to develop than longer ones', () => {
    const dev0 = base({ sha: '8000000000000000000000000000000000000001', date: 1_700_000_000_000 });
    const shortFeat = base({
      sha: '8000000000000000000000000000000000000002',
      parents: [dev0.sha],
      date: 1_700_001_000_000,
    });
    const dev1 = base({
      sha: '8000000000000000000000000000000000000003',
      parents: [dev0.sha, shortFeat.sha],
      date: 1_700_002_000_000,
    });
    const longFeat = base({
      sha: '8000000000000000000000000000000000000004',
      parents: [dev0.sha],
      date: 1_700_003_000_000,
    });
    const dev2 = base({
      sha: '8000000000000000000000000000000000000005',
      parents: [dev1.sha, longFeat.sha],
      date: 1_700_004_000_000,
      refs: ['develop'],
    });

    const layout = buildGraphLayout([dev2, longFeat, dev1, shortFeat, dev0], { layoutMode: 'branch' });
    expect(layout.nodes.get(shortFeat.sha)!.railIndex).toBeLessThan(layout.nodes.get(longFeat.sha)!.railIndex);
  });

  it('avoids develop green for feature branches and gives adjacent features distinct colors', () => {
    const dev0 = base({ sha: '9000000000000000000000000000000000000001', date: 1_700_000_000_000 });
    const f1 = base({
      sha: '9000000000000000000000000000000000000002',
      parents: [dev0.sha],
      date: 1_700_001_000_000,
    });
    const dev1 = base({
      sha: '9000000000000000000000000000000000000003',
      parents: [dev0.sha, f1.sha],
      date: 1_700_002_000_000,
    });
    const f2 = base({
      sha: '9000000000000000000000000000000000000004',
      parents: [dev1.sha],
      date: 1_700_003_000_000,
    });
    const dev2 = base({
      sha: '9000000000000000000000000000000000000005',
      parents: [dev1.sha, f2.sha],
      date: 1_700_004_000_000,
    });
    const f3 = base({
      sha: '9000000000000000000000000000000000000006',
      parents: [dev2.sha],
      date: 1_700_005_000_000,
    });
    const dev3 = base({
      sha: '9000000000000000000000000000000000000007',
      parents: [dev2.sha, f3.sha],
      date: 1_700_006_000_000,
      refs: ['develop'],
    });

    const layout = buildGraphLayout([dev3, f3, dev2, f2, dev1, f1, dev0], { layoutMode: 'branch' });
    const c1 = layout.nodes.get(f1.sha)!.railColor;
    const c2 = layout.nodes.get(f2.sha)!.railColor;
    const c3 = layout.nodes.get(f3.sha)!.railColor;

    expect(c1).not.toBe(BRANCH_COLORS_DARK[2]);
    expect(c2).not.toBe(BRANCH_COLORS_DARK[2]);
    expect(c3).not.toBe(BRANCH_COLORS_DARK[2]);
    expect(c1).not.toBe(c2);
    expect(c2).not.toBe(c3);
  });
});

describe('graph shapes', () => {
  const HOUR = 3_600_000;
  const id = (name: string) => name.padEnd(40, '0');
  const make = (name: string, parents: string[], hours: number, refs: string[] = [], subject = name) =>
    base({
      sha: id(name),
      parents: parents.map(id),
      date: 1_700_000_000_000 + hours * HOUR,
      refs,
      refKinds: Object.fromEntries(refs.map((ref) => [ref, ref.startsWith('v') ? 'tag' : 'local'])),
      subject,
    });

  /** Many long-lived branches, merges in both directions, an octopus, a skewed clock and missing parents. */
  const busy = (): LayoutCommit[] => {
    const commits: LayoutCommit[] = [make('root', ['gone'], 0)];
    let trunk = 'root';
    const tips = Array.from({ length: 24 }, (_, i) => {
      commits.push(make(`b${i}x0`, ['root'], 1 + i));
      return `b${i}x0`;
    });
    for (let step = 1; step < 40; step += 1) {
      const i = (step * 7) % tips.length;
      const next = `b${i}x${step}`;
      const parents = step % 5 === 0 ? [tips[i], trunk] : [tips[i]];
      commits.push(make(next, parents, step === 11 ? -500 : 30 + step * 3));
      tips[i] = next;
      const merged = step % 9 === 0 ? [trunk, tips[1], tips[2], tips[3]] : [trunk];
      commits.push(make(`m${step}x`, merged, 31 + step * 3));
      trunk = `m${step}x`;
    }
    commits.push(make('late', [trunk], 24 * 60, ['main', 'v1.0']));
    tips.forEach((tip, i) => {
      const commit = commits.find((item) => item.sha === id(tip))!;
      commit.refs = [`feature/some-long-branch-name-${i}`];
      commit.refKinds = { [commit.refs[0]]: 'local' };
    });
    return commits.reverse();
  };

  /** Commits that a line touches without being one of its two ends. */
  const strangers = (layout: GraphLayout) => {
    const nodes = Array.from(layout.nodes.values());
    return layout.edges.flatMap(({ from, to, points }) =>
      nodes.filter((node) => {
        if (node.sha === from || node.sha === to) return false;
        for (let i = 0; i + 3 < points.length; i += 2) {
          const [x0, y0, x1, y1] = points.slice(i, i + 4);
          const insideX = node.x > Math.min(x0, x1) - 8 && node.x < Math.max(x0, x1) + 8;
          const insideY = node.y > Math.min(y0, y1) - 8 && node.y < Math.max(y0, y1) + 8;
          if (insideX && insideY) return true;
        }
        return false;
      }),
    );
  };

  it.each(['branch', 'author'] as const)('never draws a line through an unrelated commit (%s)', (layoutMode) => {
    const layout = buildGraphLayout(busy(), { layoutMode });
    expect(strangers(layout)).toEqual([]);
    expect(new Set(Array.from(layout.nodes.values(), (node) => node.x)).size).toBe(layout.nodes.size);
    for (const edge of layout.edges) {
      expect(layout.nodes.get(edge.from)!.x).toBeLessThan(layout.nodes.get(edge.to)!.x);
      expect(edge.path).not.toContain('NaN');
    }
  });

  it('connects every parent of an octopus merge and reads the names of the merged branches', () => {
    const layout = buildGraphLayout(
      [
        make('m', ['a', 'x', 'y', 'z'], 5, ['main'], "Merge branches 'one', 'two' and 'three'"),
        make('z', ['a'], 4),
        make('y', ['a'], 3),
        make('x', ['a'], 2),
        make('a', [], 1),
      ],
      { layoutMode: 'branch' },
    );
    expect(layout.edges.filter((edge) => edge.to === id('m'))).toHaveLength(4);
    const names = Object.fromEntries(layout.segments.map((segment) => [segment.sha, segment.label]));
    expect(names).toMatchObject({ [id('x')]: 'one', [id('y')]: 'two', [id('z')]: 'three' });
    expect(layout.segments.find((segment) => segment.label === 'one')?.inferred).toBe(true);
    expect(layout.segments.find((segment) => segment.label === 'main')?.inferred).toBe(false);
  });

  it('marks commits whose parents are not loaded', () => {
    const layout = buildGraphLayout([make('b', ['a'], 2), make('a', ['gone'], 1)], { layoutMode: 'branch' });
    expect(layout.stubs.map((stub) => stub.sha)).toEqual([id('a')]);
  });

  it('puts the longest line first when there is no main or develop', () => {
    const layout = buildGraphLayout(
      [make('t3', ['t2'], 5, ['trunk']), make('t2', ['t1'], 4), make('f', ['t1'], 3, ['feature/x']), make('t1', [], 1)],
      { layoutMode: 'branch' },
    );
    expect(layout.nodes.get(id('t3'))!.railIndex).toBe(0);
    expect(layout.nodes.get(id('f'))!.railIndex).toBe(1);
  });

  it('gives neighbouring rails different colors', () => {
    const layout = buildGraphLayout(busy(), { layoutMode: 'branch' });
    for (const a of layout.segments) {
      for (const b of layout.segments) {
        if (b.rail === a.rail + 1 && a.minX < b.maxX && b.minX < a.maxX) expect(a.color).not.toBe(b.color);
      }
    }
  });

  it('survives a cycle in malformed input', () => {
    const layout = buildGraphLayout([make('a', ['b'], 1), make('b', ['a'], 2), make('c', ['c'], 3)]);
    expect(layout.nodes.size).toBe(3);
  });

  it('reads branch names from merge subjects', () => {
    expect(branchNameFromMerge("Merge branch 'fix/a' into develop", 1)).toBe('fix/a');
    expect(branchNameFromMerge('merge: be/v2-routes into develop', 1)).toBe('be/v2-routes');
    expect(branchNameFromMerge('merge: fix flaky refused-port test in executor', 1)).toBeUndefined();
    expect(branchNameFromMerge('Merge CI test determinism fix into main', 1)).toBeUndefined();
    expect(branchNameFromMerge("Merge remote-tracking branch 'origin/fix/a'", 1)).toBe('fix/a');
    expect(branchNameFromMerge('Merge pull request #12 from someone/fix/a', 1)).toBe('fix/a');
    expect(branchNameFromMerge('Merged in fix/a (pull request #3)', 1)).toBe('fix/a');
    expect(branchNameFromMerge("Merge branch 'main' of github.com:a/b", 1)).toBeUndefined();
    expect(branchNameFromMerge('Ship it', 1)).toBeUndefined();
  });

  it.each([2.5, 1.3, 1, 0.8, 0.5, 0.36, 0.2, 0.05])('keeps labels off commits and off each other at zoom %d', (k) => {
    const layout = buildGraphLayout(busy(), { layoutMode: 'branch' });
    const labels = placeRefLabels(layout, { k, headSha: id('late'), currentBranch: 'main' });
    expect(labels.find((label) => label.sha === id('late'))?.chips[0]).toMatchObject({ name: 'main', current: true });
    // Branches keep their names until their rails are closer together than the names are tall. The few that are merged on have no free rail beside the tip.
    if (k < 1 && k > 0.35) expect(labels.length).toBeGreaterThanOrEqual(21);
    const radius = nodeRadius(k);
    const half = labelHeight(k) / 2 - 0.5;
    for (const [i, a] of labels.entries()) {
      for (const node of layout.nodes.values()) {
        const apart =
          Math.abs(node.y * k - a.y) >= radius + half ||
          node.x * k + radius <= a.x ||
          node.x * k - radius >= a.x + a.width;
        if (a.sha !== id('late')) expect(apart, `${a.chips[0].name} over ${node.sha}`).toBe(true);
      }
      for (const b of labels.slice(i + 1)) {
        expect(Math.abs(a.y - b.y) >= half * 2 || a.x + a.width <= b.x || b.x + b.width <= a.x).toBe(true);
      }
    }
  });

  it('keeps a branch in one piece when its commits were made in the same second', () => {
    for (const [older, newer] of [
      ['1', '9'],
      ['9', '1'],
    ]) {
      const layout = buildGraphLayout(
        [
          make('m', ['a', newer], 3, ['develop'], 'merge: fix/a into develop'),
          make(newer, [older], 2),
          make(older, ['a'], 2),
          make('a', [], 1),
        ],
        { layoutMode: 'branch' },
      );
      expect(layout.segments).toHaveLength(2);
      expect(layout.nodes.get(id(older))!.y).toBe(layout.nodes.get(id(newer))!.y);
      expect(layout.segments.find((segment) => segment.inferred)?.label).toBe('fix/a');
    }
  });

  it('holds branch names at the left edge until the branch ends', () => {
    const layout = buildGraphLayout(busy(), { layoutMode: 'branch' });
    const main = layout.nodes.get(id('late'))!;
    const at = (left: number) =>
      placeRailNames(layout, [], { k: 1, left, right: left + 500 }).find((name) => name.segment.sha === main.sha);
    expect(at(600)?.x).toBe(606);
    expect(at(900)?.x).toBe(906);
    expect(at(main.x - 20)).toBeUndefined();
  });

  it('shortens text to the room there is', () => {
    expect(fitText('short', 100)).toBe('short');
    const cut = fitText('feature/billing-token-refresh-60', 100, estimateTextWidth, true);
    expect(cut).toMatch(/^feat.*….*-60$/);
    expect(estimateTextWidth(cut)).toBeLessThanOrEqual(100);
    expect(fitText('anything', 1)).toBe('');
  });

  it('writes dates and pauses on the axis without overlaps', () => {
    const commits = busy();
    const layout = buildGraphLayout(commits, { layoutMode: 'branch' });
    expect(layout.gaps.length).toBeGreaterThan(0);
    const ticks = buildTimeAxis(layout, 1);
    expect(ticks.some((tick) => tick.kind === 'gap')).toBe(true);
    const dates = ticks.filter((tick) => tick.kind === 'date');
    dates.slice(1).forEach((tick, i) => expect(tick.x - dates[i].x).toBeGreaterThan(50));
    expect(buildTimeAxis(layout, 0.05).length).toBeLessThan(ticks.length);
    expect([2, 14, 90, 800].map((days) => formatGap(days * 86_400))).toEqual([
      '2 days',
      '2 weeks',
      '3 months',
      '2 years',
    ]);
  });
});
