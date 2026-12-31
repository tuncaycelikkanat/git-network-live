export type LayoutMode = 'branch' | 'author';

export interface LayoutCommit {
  sha: string;
  parents: string[];
  authorKey: string;
  authorName: string;
  authorColor: string;
  authorColorLight: string;
  date: number;
  subject: string;
  refs: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
  isMerge?: boolean;
}

export interface LayoutOptions {
  layoutMode?: LayoutMode;
  showRemoteRefs?: boolean;
  dedupeTrackingRefs?: boolean;
  minSlotPx?: number;
  pxPerSecond?: number;
  maxGapSeconds?: number;
  laneHeight?: number;
  railHeight?: number;
}

export interface LayoutLane {
  key: string;
  name: string;
  color: string;
  colorLight: string;
  index: number;
  commitCount: number;
  /** Y center of this lane (useful when author lanes vary in height due to sub-lanes). */
  yStart?: number;
  height?: number;
}

export interface LayoutRail {
  index: number;
  color: string;
  colorLight: string;
  y: number;
  label?: string;
}

export interface LayoutNode {
  sha: string;
  x: number;
  y: number;
  laneIndex: number;
  laneKey: string;
  railIndex: number;
  authorName: string;
  refs: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
  isMerge: boolean;
  /** Author deterministic color (dark mode). */
  color: string;
  /** Author deterministic color (light mode). */
  colorLight: string;
  /** Branch rail color (dark mode). */
  railColor: string;
  /** Branch rail color (light mode). */
  railColorLight: string;
  date: number;
  subject: string;
}

export interface LayoutEdge {
  /** Source commit SHA (parent, older, left). */
  from: string;
  /** Target commit SHA (child, newer, right). */
  to: string;
  path: string;
  /** Branch rail color (dark mode). */
  color: string;
  /** Branch rail color (light mode). */
  colorLight: string;
  kind: 'straight' | 'fork' | 'merge';
  /** Corners of the route as x, y pairs. `path` is the same route with rounded corners. */
  points: number[];
}

/** One branch on a rail. A rail is reused by several branches over time. */
export interface LayoutSegment {
  rail: number;
  y: number;
  /** Newest commit of the branch. */
  sha: string;
  /** Branch name, or undefined when no ref or merge message names it. */
  label?: string;
  /** The name comes from a merge message; the branch itself no longer exists here. */
  inferred: boolean;
  color: string;
  colorLight: string;
  /** From the fork point to the newest commit or merge. */
  minX: number;
  maxX: number;
}

/** A pause in the history that is drawn shorter than it was. */
export interface LayoutGap {
  minX: number;
  maxX: number;
  seconds: number;
}

/** A commit whose parents are not loaded. */
export interface LayoutStub {
  sha: string;
  x: number;
  y: number;
  color: string;
  colorLight: string;
}

export interface GraphLayout {
  mode: LayoutMode;
  lanes: LayoutLane[];
  rails: LayoutRail[];
  nodes: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  width: number;
  height: number;
  laneHeight: number;
  minX: number;
  maxX: number;
  timeMin: number;
  timeMax: number;
  compressedGapCount: number;
  segments: LayoutSegment[];
  gaps: LayoutGap[];
  stubs: LayoutStub[];
}

const DEFAULT_MIN_SLOT = 40;
const DEFAULT_PX_PER_SECOND = 0.011;
const DEFAULT_MAX_GAP_SECONDS = 3600;
const DEFAULT_LANE_HEIGHT = 64;
const DEFAULT_RAIL_HEIGHT = 40;
/** Pauses shorter than this are not worth pointing out on the time axis. */
const NOTABLE_GAP_SECONDS = 2 * 86_400;

export const BRANCH_COLORS_DARK = [
  '#e6edf3', // main / master (crisp GitHub white)
  '#58a6ff', // blue
  '#3fb950', // develop / green
  '#bc8cff', // purple
  '#d29922', // yellow / amber
  '#f778ba', // pink
  '#39c5cf', // cyan
  '#ff7b72', // coral
];

export const BRANCH_COLORS_LIGHT = [
  '#24292f', // main / master (dark charcoal)
  '#0969da', // blue
  '#1a7f37', // develop / green
  '#8250df', // purple
  '#9a6700', // amber
  '#bf3989', // pink
  '#096c74', // cyan
  '#cf222e', // red
];

function filterRefs(commit: LayoutCommit, options: LayoutOptions): string[] {
  const showRemote = options.showRemoteRefs !== false;
  const dedupe = options.dedupeTrackingRefs !== false;
  const refs = commit.refs ?? [];
  if (showRemote && !dedupe) return Array.from(new Set(refs));
  const localRefs = new Set(refs.filter((name) => commit.refKinds?.[name] === 'local'));
  return Array.from(
    new Set(
      refs.filter((name) => {
        const kind = commit.refKinds?.[name];
        if (!showRemote && kind === 'remote') return false;
        if (dedupe && kind === 'remote' && localRefs.size > 0) {
          const slash = name.indexOf('/');
          const shortName = slash === -1 ? name : name.slice(slash + 1);
          if (localRefs.has(shortName)) return false;
        }
        return true;
      }),
    ),
  );
}

type RefKinds = LayoutCommit['refKinds'];

/** `origin/main` ranks with `main`, but a local `feature/main` does not. */
function shortBranchName(ref: string, kinds: RefKinds): string {
  const remote = kinds?.[ref] === 'remote' || (kinds?.[ref] === undefined && ref.startsWith('origin/'));
  return (remote ? ref.slice(ref.indexOf('/') + 1) : ref).toLowerCase();
}

function branchRefs(refs: string[] | undefined, kinds: RefKinds): string[] {
  return (refs ?? []).filter((ref) => kinds?.[ref] !== 'tag');
}

function refPriority(refs: string[] | undefined, kinds: RefKinds): number {
  if (!refs || refs.length === 0) return 3;
  const names = branchRefs(refs, kinds).map((ref) => shortBranchName(ref, kinds));
  if (names.some((name) => name === 'main' || name === 'master')) return 0;
  if (names.some((name) => name === 'develop' || name === 'dev')) return 1;
  return 2;
}

function primaryRefLabel(refs: string[] | undefined, kinds: RefKinds): string | undefined {
  const names = branchRefs(refs, kinds);
  return (
    names.find((r) => /^(main|master)$/i.test(r)) ??
    names.find((r) => /^(develop|dev)$/i.test(r)) ??
    names.find((r) => kinds?.[r] === 'local') ??
    names[0]
  );
}

/** Name of a merged branch, read from the subject of the commit that merged it. */
export function branchNameFromMerge(subject: string, parentIndex: number): string | undefined {
  const pull = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject) ?? /^Merged in (\S+) \(/.exec(subject);
  if (pull) return pull[1];
  // A subject that people write by hand: "merge: fix/login into develop".
  const written = parentIndex === 1 ? /^merge:? (\S*[^\s'",:]) into \S+$/i.exec(subject) : null;
  if (written && !/^(branch|it|this|changes)$/i.test(written[1])) return written[1].replace(/^origin\//, '');
  const branches = /^Merge (?:remote-tracking )?branch(?:es)? ('.*)$/.exec(subject);
  // "Merge branch 'main' of host:repo" is a pull: the side branch is not a branch of its own.
  if (!branches || /^'[^']+' of /.test(branches[1])) return undefined;
  const names = Array.from(branches[1].replace(/ into .*$/, '').matchAll(/'([^']+)'/g), (match) => match[1]);
  return names[parentIndex - 1]?.replace(/^origin\//, '');
}

interface BranchAssignment {
  railBySha: Map<string, number>;
  chainBySha: Map<string, number>;
  railColorBySha: Map<string, { dark: string; light: string }>;
  railLabels: Map<number, string>;
  railCount: number;
  segments: Array<Omit<LayoutSegment, 'y'>>;
}

/**
 * Assigns commits to compact horizontal branch rails (GitHub Network Graph style).
 * Priority tips (`main`/`master`, `develop`, other refs) walk their first-parent
 * chain first so primary branches stay flat and straight.
 */
const NODE_PAD = 28;

function assignBranchRails(
  commits: LayoutCommit[],
  xBySha: Map<string, number>,
  promoteTrunk: boolean,
): BranchAssignment {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const hasChild = new Set<string>();
  const childrenByParent = new Map<string, LayoutCommit[]>();
  for (const commit of commits) {
    for (const p of commit.parents) {
      if (bySha.has(p)) {
        hasChild.add(p);
        const list = childrenByParent.get(p);
        if (list) list.push(commit);
        else childrenByParent.set(p, [commit]);
      }
    }
  }

  // Candidate starting nodes: priority refs first, then unreferenced tips, newest first.
  const starts = [...commits].sort((a, b) => {
    const pa = refPriority(a.refs, a.refKinds);
    const pb = refPriority(b.refs, b.refKinds);
    if (pa !== pb) return pa - pb;
    const tipA = hasChild.has(a.sha) ? 1 : 0;
    const tipB = hasChild.has(b.sha) ? 1 : 0;
    if (tipA !== tipB) return tipA - tipB;
    // By column, not by date: commits made in the same second would otherwise cut a branch in two.
    return (xBySha.get(b.sha) ?? 0) - (xBySha.get(a.sha) ?? 0);
  });

  const chainBySha = new Map<string, number>();
  const chains: Array<{
    id: number;
    shas: string[];
    minX: number;
    maxX: number;
    spanMinX: number;
    spanMaxX: number;
    priority: number;
    label?: string;
    inferred?: string;
    /** Free space kept to the right of the newest commit so that its label fits beside it. */
    labelRoom: number;
  }> = [];

  for (const start of starts) {
    if (chainBySha.has(start.sha)) continue;
    const id = chains.length;
    const shas: string[] = [];
    let current: LayoutCommit | undefined = start;
    while (current && !chainBySha.has(current.sha)) {
      chainBySha.set(current.sha, id);
      shas.push(current.sha);
      const firstParentSha: string | undefined = current.parents[0];
      current = firstParentSha ? bySha.get(firstParentSha) : undefined;
    }
    const xs = shas.map((sha) => xBySha.get(sha) ?? 0);
    let minX = xs[0] ?? 0;
    let maxX = xs[0] ?? 0;
    for (let i = 1; i < xs.length; i += 1) {
      if (xs[i] < minX) minX = xs[i];
      if (xs[i] > maxX) maxX = xs[i];
    }
    chains.push({
      id,
      shas,
      minX,
      maxX,
      spanMinX: minX,
      spanMaxX: maxX,
      priority: refPriority(start.refs, start.refKinds),
      label: primaryRefLabel(start.refs, start.refKinds),
      labelRoom: NODE_PAD,
    });
  }

  // Without main or develop, the longest line of history is the trunk.
  if (promoteTrunk && chains.length > 1 && !chains.some((chain) => chain.priority <= 1)) {
    chains.reduce((best, chain) => (chain.shas.length > best.shas.length ? chain : best)).priority = 0;
  }

  for (const chain of chains) {
    const tip = bySha.get(chain.shas[0]);
    const shown = chain.label ?? tip?.refs?.[0];
    if (shown) chain.labelRoom = Math.min(200, 44 + shown.length * 6.2);
    if (chain.label) continue;
    for (const child of childrenByParent.get(chain.shas[0]) ?? []) {
      const parentIndex = child.parents.indexOf(chain.shas[0]);
      if (parentIndex > 0) chain.inferred ??= branchNameFromMerge(child.subject, parentIndex);
    }
  }

  // Extend each chain's reserved horizontal span to include cross-chain fork-in
  // and merge-out segments so horizontal edges never run through another branch's nodes.
  for (const chain of chains) {
    let spanMinX = chain.minX;
    let spanMaxX = chain.maxX;

    // Fork-in extension (left): oldest commit's first parent on another chain.
    const tail = bySha.get(chain.shas[chain.shas.length - 1]);
    const forkParentSha = tail?.parents[0];
    if (forkParentSha && bySha.has(forkParentSha) && chainBySha.get(forkParentSha) !== chain.id) {
      spanMinX = Math.min(spanMinX, xBySha.get(forkParentSha) ?? spanMinX);
    }

    // Merge-out extension (right): second+ parent merged into a child on another chain.
    for (const sha of chain.shas) {
      const children = childrenByParent.get(sha);
      if (!children) continue;
      for (const child of children) {
        if (chainBySha.get(child.sha) !== chain.id && child.parents[0] !== sha) {
          spanMaxX = Math.max(spanMaxX, xBySha.get(child.sha) ?? spanMaxX);
        }
      }
    }

    chain.spanMinX = spanMinX;
    chain.spanMaxX = spanMaxX;
  }

  // Pack chains onto horizontal rails without corridor or node overlap.
  const railSpans: Array<Array<(typeof chains)[number]>> = [];
  const railByChain = new Map<number, number>();
  const railLabels = new Map<number, string>();

  // Reserve rail 0 for local main/master; if origin/main diverges from local main,
  // place it on an adjacent rail above develop so local main never drops onto develop's rail (B9).
  const hasLocalMain = chains.some(
    (c) =>
      c.priority === 0 &&
      c.shas.some((sha) =>
        /^(main|master)$/i.test(primaryRefLabel(bySha.get(sha)?.refs, bySha.get(sha)?.refKinds) ?? ''),
      ),
  );
  const hasMainRail = chains.some((c) => c.priority === 0);
  const hasDevelopRail = chains.some((c) => c.priority === 1);
  const featureStartRail = (hasMainRail ? 1 : 0) + (hasDevelopRail ? 1 : 0);

  // Pack primary chains first, then feature chains in left-to-right interval order
  // (earliest-starting, shortest/earliest-finishing first) for clean nested rails.
  const primaryChains = chains.filter((c) => c.priority <= 1);
  const sortedFeatureChains = chains
    .filter((c) => c.priority >= 2)
    .sort((a, b) => a.spanMinX - b.spanMinX || a.spanMaxX - b.spanMaxX || a.minX - b.minX || a.id - b.id);
  const packOrder = [...primaryChains, ...sortedFeatureChains];

  for (const chain of packOrder) {
    const isLocalMainChain =
      chain.priority === 0 &&
      chain.shas.some((sha) =>
        /^(main|master)$/i.test(primaryRefLabel(bySha.get(sha)?.refs, bySha.get(sha)?.refKinds) ?? ''),
      );
    const startRail =
      chain.priority === 0
        ? isLocalMainChain || !hasLocalMain
          ? 0
          : 1
        : chain.priority === 1
          ? hasMainRail
            ? 1
            : 0
          : featureStartRail;
    while (railSpans.length <= startRail) {
      railSpans.push([]);
    }
    let chosen = -1;
    for (let r = startRail; r < railSpans.length; r += 1) {
      const overlaps = railSpans[r].some((span) => {
        const corridorOverlaps = chain.spanMinX < span.spanMaxX - 1 && span.spanMinX < chain.spanMaxX - 1;
        const nodesTooClose =
          chain.spanMinX <= span.maxX + span.labelRoom && span.spanMinX <= chain.maxX + chain.labelRoom;
        return corridorOverlaps || nodesTooClose;
      });
      if (!overlaps) {
        chosen = r;
        break;
      }
    }
    if (chosen === -1) {
      chosen = railSpans.length;
      railSpans.push([]);
    }
    railSpans[chosen].push(chain);
    railByChain.set(chain.id, chosen);
    if (chain.label && !railLabels.has(chosen)) {
      railLabels.set(chosen, chain.label);
    }
  }

  const railBySha = new Map<string, number>();
  const railColorBySha = new Map<string, { dark: string; light: string }>();
  const featureColorIndices = hasDevelopRail ? [1, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7];
  const colorByChain = new Map<number, number>();
  let featureIdx = 0;

  /** Color of a neighbouring branch at the same time, on the same rail or up to two rails away. */
  const nearbyColors = (chain: (typeof chains)[number], rail: number, reach: number): Set<number> => {
    const used = new Set<number>();
    for (let r = Math.max(0, rail - reach); r <= rail + reach && r < railSpans.length; r += 1) {
      for (const other of railSpans[r]) {
        const color = colorByChain.get(other.id);
        if (color === undefined) continue;
        if (r === rail || (other.spanMinX <= chain.spanMaxX && chain.spanMinX <= other.spanMaxX)) used.add(color);
      }
    }
    return used;
  };

  const segments: BranchAssignment['segments'] = [];
  for (const chain of packOrder) {
    const rail = railByChain.get(chain.id) ?? 0;
    let colorIdx: number;
    if (chain.priority === 0) {
      colorIdx = 0;
    } else if (chain.priority === 1) {
      colorIdx = 2;
    } else {
      const rotated = featureColorIndices.map(
        (_, index) => featureColorIndices[(featureIdx + index) % featureColorIndices.length],
      );
      const previous = colorByChain.get(railSpans[rail][railSpans[rail].indexOf(chain) - 1]?.id ?? -1);
      const wide = nearbyColors(chain, rail, 2);
      const near = nearbyColors(chain, rail, 1);
      colorIdx =
        rotated.find((color) => !wide.has(color)) ??
        rotated.find((color) => !near.has(color)) ??
        rotated.find((color) => color !== previous) ??
        rotated[0];
      featureIdx += 1;
    }
    colorByChain.set(chain.id, colorIdx);
    const colors = {
      dark: BRANCH_COLORS_DARK[colorIdx],
      light: BRANCH_COLORS_LIGHT[colorIdx],
    };
    for (const sha of chain.shas) {
      railBySha.set(sha, rail);
      railColorBySha.set(sha, colors);
    }
    segments.push({
      rail,
      sha: chain.shas[0],
      label: chain.label ?? chain.inferred,
      inferred: chain.label === undefined,
      color: colors.dark,
      colorLight: colors.light,
      minX: chain.spanMinX,
      maxX: chain.spanMaxX,
    });
  }

  return {
    railBySha,
    chainBySha,
    railColorBySha,
    railLabels,
    railCount: Math.max(1, railSpans.length),
    segments,
  };
}

export function buildGraphLayout(commits: LayoutCommit[], options: LayoutOptions = {}): GraphLayout {
  const mode: LayoutMode = options.layoutMode ?? 'author';
  const minSlot = options.minSlotPx ?? DEFAULT_MIN_SLOT;
  const pxPerSecond = options.pxPerSecond ?? DEFAULT_PX_PER_SECOND;
  const maxGapSeconds = options.maxGapSeconds ?? DEFAULT_MAX_GAP_SECONDS;
  const laneHeight = options.laneHeight ?? DEFAULT_LANE_HEIGHT;
  const railHeight = options.railHeight ?? DEFAULT_RAIL_HEIGHT;

  // Build author lanes summary (always used by the Owners panel in both modes).
  const lanes: LayoutLane[] = [];
  const laneIndex = new Map<string, number>();
  for (const commit of commits) {
    let index = laneIndex.get(commit.authorKey);
    if (index === undefined) {
      index = lanes.length;
      laneIndex.set(commit.authorKey, index);
      lanes.push({
        key: commit.authorKey,
        name: commit.authorName,
        color: commit.authorColor,
        colorLight: commit.authorColorLight,
        index,
        commitCount: 0,
      });
    }
    lanes[index].commitCount += 1;
  }

  if (commits.length === 0) {
    return {
      mode,
      lanes: [],
      rails: [],
      nodes: new Map(),
      edges: [],
      width: 320,
      height: 160,
      laneHeight,
      minX: 0,
      maxX: 0,
      timeMin: 0,
      timeMax: 0,
      compressedGapCount: 0,
      segments: [],
      gaps: [],
      stubs: [],
    };
  }

  // Every commit gets its own column, oldest first, and never before its parents. Columns are
  // shared by no two commits, so a vertical connector can never run through an unrelated node.
  const ordered = orderByTime(commits);
  const xBySha = new Map<string, number>();
  const gaps: LayoutGap[] = [];
  let cursorX = 0;
  let latest = ordered[0].date;
  let compressedGapCount = 0;
  ordered.forEach((commit, index) => {
    if (index > 0) {
      const gapSeconds = Math.max(0, (commit.date - latest) / 1000);
      const previousX = cursorX;
      cursorX += Math.max(minSlot, Math.min(gapSeconds, maxGapSeconds) * pxPerSecond);
      if (gapSeconds > maxGapSeconds) {
        compressedGapCount += 1;
        if (gapSeconds >= NOTABLE_GAP_SECONDS) gaps.push({ minX: previousX, maxX: cursorX, seconds: gapSeconds });
      }
      latest = Math.max(latest, commit.date);
    }
    xBySha.set(commit.sha, cursorX);
  });

  const branchInfo = mode === 'branch' ? assignBranchRails(commits, xBySha, true) : null;

  // Compute Y coordinates & rails metadata based on layoutMode.
  const yBySha = new Map<string, number>();
  const authorSubRailBySha = new Map<string, number>();
  const rails: LayoutRail[] = [];
  let totalHeight = 160;
  const topPad = 12;

  let segments: LayoutSegment[] = [];

  if (mode === 'branch' && branchInfo) {
    const sampleByRail = new Map<number, LayoutCommit>();
    for (const commit of commits) {
      const r = branchInfo.railBySha.get(commit.sha) ?? 0;
      if (!sampleByRail.has(r)) sampleByRail.set(r, commit);
    }
    for (let r = 0; r < branchInfo.railCount; r += 1) {
      const y = topPad + r * railHeight + railHeight / 2;
      const sampleCommit = sampleByRail.get(r);
      const rc = sampleCommit ? branchInfo.railColorBySha.get(sampleCommit.sha) : undefined;
      rails.push({
        index: r,
        color: rc?.dark ?? BRANCH_COLORS_DARK[r % BRANCH_COLORS_DARK.length],
        colorLight: rc?.light ?? BRANCH_COLORS_LIGHT[r % BRANCH_COLORS_LIGHT.length],
        y,
        label: branchInfo.railLabels.get(r),
      });
    }
    for (const commit of commits) {
      yBySha.set(commit.sha, rails[branchInfo.railBySha.get(commit.sha) ?? 0].y);
    }
    segments = branchInfo.segments.map((segment) => ({ ...segment, y: rails[segment.rail].y }));
    totalHeight = Math.max(topPad + branchInfo.railCount * railHeight + 12, 160);
  } else {
    // Author swimlane mode WITH sub-lanes per parallel branch inside each author (O(V) pre-grouped).
    const commitsByAuthor = new Map<string, LayoutCommit[]>();
    for (const commit of commits) {
      const list = commitsByAuthor.get(commit.authorKey);
      if (list) list.push(commit);
      else commitsByAuthor.set(commit.authorKey, [commit]);
    }
    const subLaneHeight = 36;
    let cursorY = 0;
    for (const lane of lanes) {
      const laneCommits = commitsByAuthor.get(lane.key) ?? [];
      const subInfo = assignBranchRails(laneCommits, xBySha, false);
      const bandHeight = Math.max(laneHeight, subInfo.railCount * subLaneHeight + 28);
      lane.yStart = cursorY;
      lane.height = bandHeight;

      const innerTop = cursorY + (bandHeight - (subInfo.railCount - 1) * subLaneHeight) / 2;
      for (const commit of laneCommits) {
        const sub = subInfo.railBySha.get(commit.sha) ?? 0;
        authorSubRailBySha.set(commit.sha, sub);
        const y = innerTop + sub * subLaneHeight;
        yBySha.set(commit.sha, y);
      }
      rails.push({
        index: lane.index,
        color: lane.color,
        colorLight: lane.colorLight,
        y: cursorY + bandHeight / 2,
        label: lane.name,
      });
      cursorY += bandHeight;
    }
    totalHeight = Math.max(cursorY + 40, 160);
  }

  const nodes = new Map<string, LayoutNode>();
  for (const commit of commits) {
    const lane = lanes[laneIndex.get(commit.authorKey) ?? 0];
    const railIndex =
      mode === 'branch' && branchInfo
        ? (branchInfo.railBySha.get(commit.sha) ?? 0)
        : (authorSubRailBySha.get(commit.sha) ?? 0);
    const rc = branchInfo?.railColorBySha.get(commit.sha) ?? {
      dark: commit.authorColor,
      light: commit.authorColorLight,
    };
    nodes.set(commit.sha, {
      sha: commit.sha,
      x: xBySha.get(commit.sha) ?? 0,
      y: yBySha.get(commit.sha) ?? lane.index * laneHeight + laneHeight / 2,
      laneIndex: lane.index,
      laneKey: commit.authorKey,
      railIndex,
      authorName: commit.authorName,
      refs: filterRefs(commit, options),
      refKinds: commit.refKinds,
      isMerge: commit.isMerge ?? commit.parents.length > 1,
      color: commit.authorColor,
      colorLight: commit.authorColorLight,
      railColor: mode === 'branch' ? rc.dark : commit.authorColor,
      railColorLight: mode === 'branch' ? rc.light : commit.authorColorLight,
      date: commit.date,
      subject: commit.subject,
    });
  }

  // Build edges flowing LEFT -> RIGHT (parent -> child), matching GitHub Network Graph.
  // Collect port usage per node side so an incoming merge and outgoing fork on the same
  // node never draw their vertical lines directly on top of each other.
  interface PendingEdge {
    parentSha: string;
    childSha: string;
    parent: LayoutNode;
    child: LayoutNode;
    kind: LayoutEdge['kind'];
    color: string;
    colorLight: string;
    parentSide: 'above' | 'below' | 'same';
    childSide: 'above' | 'below' | 'same';
  }
  const pendingEdges: PendingEdge[] = [];
  const ports = new Map<string, { merges: number[]; forks: number[] }>();
  const getPortBucket = (sha: string, side: 'above' | 'below') => {
    const key = `${sha}:${side}`;
    let bucket = ports.get(key);
    if (!bucket) {
      bucket = { merges: [], forks: [] };
      ports.set(key, bucket);
    }
    return bucket;
  };

  for (const commit of commits) {
    const child = nodes.get(commit.sha);
    if (!child) continue;
    commit.parents.forEach((parentSha, parentIdx) => {
      const parent = nodes.get(parentSha);
      if (!parent) return;
      const isSecondParent = parentIdx > 0;
      const dy = child.y - parent.y;
      const kind: LayoutEdge['kind'] = Math.abs(dy) < 1 ? 'straight' : isSecondParent ? 'merge' : 'fork';
      const colorSource = isSecondParent ? parent : child;
      const parentSide = Math.abs(dy) < 1 ? 'same' : dy > 0 ? 'below' : 'above';
      const childSide = Math.abs(dy) < 1 ? 'same' : dy > 0 ? 'above' : 'below';

      const idx = pendingEdges.length;
      if (kind === 'merge' && childSide !== 'same') {
        getPortBucket(commit.sha, childSide).merges.push(idx);
      } else if (kind === 'fork' && parentSide !== 'same') {
        getPortBucket(parentSha, parentSide).forks.push(idx);
      }

      pendingEdges.push({
        parentSha,
        childSha: commit.sha,
        parent,
        child,
        kind,
        color: mode === 'branch' ? colorSource.railColor : child.color,
        colorLight: mode === 'branch' ? colorSource.railColorLight : child.colorLight,
        parentSide,
        childSide,
      });
    });
  }

  const portOffsetByEdge = new Array<number>(pendingEdges.length).fill(0);
  for (const bucket of ports.values()) {
    const n = bucket.merges.length + bucket.forks.length;
    if (n <= 1) continue;
    bucket.merges.sort(
      (a, b) =>
        Math.abs(pendingEdges[a].child.y - pendingEdges[a].parent.y) -
        Math.abs(pendingEdges[b].child.y - pendingEdges[b].parent.y),
    );
    bucket.forks.sort(
      (a, b) =>
        Math.abs(pendingEdges[b].child.y - pendingEdges[b].parent.y) -
        Math.abs(pendingEdges[a].child.y - pendingEdges[a].parent.y),
    );
    const ordered = [...bucket.merges, ...bucket.forks];
    const step =
      ordered.length === 2
        ? bucket.merges.length === 1 && bucket.forks.length === 1
          ? 11
          : 4
        : Math.min(4, 11 / (ordered.length - 1));
    ordered.forEach((edgeIdx, slotIdx) => {
      portOffsetByEdge[edgeIdx] = Math.max(-5.5, Math.min(5.5, (slotIdx - (ordered.length - 1) / 2) * step));
    });
  }

  const rowXs = new Map<number, number[]>();
  for (const node of nodes.values()) {
    const row = rowXs.get(node.y);
    if (row) row.push(node.x);
    else rowXs.set(node.y, [node.x]);
  }
  for (const row of rowXs.values()) row.sort((a, b) => a - b);
  const passesNode = (y: number, x1: number, x2: number) => {
    const row = rowXs.get(y) ?? [];
    return (row[upperBound(row, x1 + 1)] ?? Infinity) < x2 - 1;
  };
  const gutter = (mode === 'branch' ? railHeight : 36) / 2;

  const edges: LayoutEdge[] = pendingEdges.map((item, idx) => {
    const { parent, child, kind } = item;
    const row = kind === 'fork' ? child.y : parent.y;
    const points = routeEdge(
      parent,
      child,
      kind,
      portOffsetByEdge[idx],
      passesNode(row, parent.x, child.x) ? gutter + ((idx % 3) - 1) * 4 : 0,
    );
    return {
      from: item.parentSha,
      to: item.childSha,
      path: roundedPath(points),
      color: item.color,
      colorLight: item.colorLight,
      kind,
      points,
    };
  });

  const stubs: LayoutStub[] = [];
  for (const commit of commits) {
    if (!commit.parents.some((parentSha) => !nodes.has(parentSha))) continue;
    const node = nodes.get(commit.sha)!;
    stubs.push({ sha: node.sha, x: node.x, y: node.y, color: node.railColor, colorLight: node.railColorLight });
  }

  let maxX = 0;
  for (const node of nodes.values()) maxX = Math.max(maxX, node.x);
  const width = Math.max(maxX + 80, 320);

  return {
    mode,
    lanes,
    rails,
    nodes,
    edges,
    width,
    height: totalHeight,
    laneHeight: mode === 'branch' ? railHeight : laneHeight,
    minX: 0,
    maxX,
    timeMin: commits.reduce((min, commit) => Math.min(min, commit.date), Infinity),
    timeMax: latest,
    compressedGapCount,
    segments,
    gaps,
    stubs,
  };
}

/** Oldest first and parents before children, even when commit dates run backwards. */
function orderByTime(commits: LayoutCommit[]): LayoutCommit[] {
  const indexBySha = new Map(commits.map((commit, index) => [commit.sha, index]));
  const children: number[][] = commits.map(() => []);
  const waiting = commits.map((commit, index) => {
    const parents = new Set(commit.parents.map((sha) => indexBySha.get(sha)));
    let count = 0;
    for (const parent of parents) {
      if (parent === undefined || parent === index) continue;
      children[parent].push(index);
      count += 1;
    }
    return count;
  });

  // Binary heap of commits whose parents are all placed. Input is newest first, so ties go to the later index.
  const heap: number[] = [];
  const before = (a: number, b: number) => commits[a].date - commits[b].date || b - a;
  const push = (item: number) => {
    let at = heap.push(item) - 1;
    while (at > 0) {
      const up = (at - 1) >> 1;
      if (before(heap[at], heap[up]) >= 0) break;
      [heap[at], heap[up]] = [heap[up], heap[at]];
      at = up;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let at = 0;
      for (;;) {
        const left = at * 2 + 1;
        const right = left + 1;
        let next = at;
        if (left < heap.length && before(heap[left], heap[next]) < 0) next = left;
        if (right < heap.length && before(heap[right], heap[next]) < 0) next = right;
        if (next === at) break;
        [heap[at], heap[next]] = [heap[next], heap[at]];
        at = next;
      }
    }
    return top;
  };

  waiting.forEach((count, index) => count === 0 && push(index));
  const ordered: LayoutCommit[] = [];
  while (heap.length > 0) {
    const index = pop();
    ordered.push(commits[index]);
    for (const child of children[index]) {
      waiting[child] -= 1;
      if (waiting[child] === 0) push(child);
    }
  }
  // Only malformed input (a cycle) leaves commits behind; still draw them.
  if (ordered.length < commits.length) {
    commits.forEach((commit, index) => waiting[index] > 0 && ordered.push(commit));
  }
  return ordered;
}

/** Index of the first value greater than `target` in an ascending array. */
function upperBound(values: ArrayLike<number>, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Right-angled route from parent (left) to child (right), between node centers.
 * A fork leaves its parent vertically; a merge arrives at its child vertically.
 * `detour` moves the horizontal part into the space between rails when it would
 * otherwise run through other commits and look like it belonged to them.
 */
function routeEdge(
  parent: LayoutNode,
  child: LayoutNode,
  kind: LayoutEdge['kind'],
  port: number,
  detour: number,
): number[] {
  const { x: x1, y: y1 } = parent;
  const { x: x2, y: y2 } = child;
  if (kind === 'straight') {
    if (detour === 0) return [x1, y1, x2, y2];
    const y = y1 - detour;
    return [x1 + 4, y1, x1 + 4, y, x2 - 4, y, x2 - 4, y2];
  }
  const direction = y2 > y1 ? 1 : -1;
  if (kind === 'fork') {
    const x = x1 + port;
    if (detour === 0) return [x, y1, x, y2, x2, y2];
    const y = y2 - direction * detour;
    return [x, y1, x, y, x2 - 4, y, x2 - 4, y2];
  }
  const x = x2 + port;
  if (detour === 0) return [x1, y1, x, y1, x, y2];
  const y = y1 + direction * detour;
  return [x1 + 4, y1, x1 + 4, y, x, y, x, y2];
}

export function roundedPath(points: number[], radius = 6): string {
  const parts = [`M ${points[0]} ${points[1]}`];
  for (let i = 2; i < points.length - 2; i += 2) {
    const [ax, ay, bx, by, cx, cy] = points.slice(i - 2, i + 4);
    const before = Math.hypot(bx - ax, by - ay);
    const after = Math.hypot(cx - bx, cy - by);
    const r = Math.min(radius, before / 2, after / 2);
    if (r === 0) continue;
    parts.push(
      `L ${bx - ((bx - ax) / before) * r} ${by - ((by - ay) / before) * r}`,
      `Q ${bx} ${by} ${bx + ((cx - bx) / after) * r} ${by + ((cy - by) / after) * r}`,
    );
  }
  parts.push(`L ${points[points.length - 2]} ${points[points.length - 1]}`);
  return parts.join(' ');
}

/* ---------- drawing helpers shared by the canvas, the minimap and the export ---------- */

/** Below this zoom commits are dots, and rails stop moving closer together. */
export const OVERVIEW_ZOOM = 0.35;
const MAX_ZOOM = 2.5;
const LEFT_ROOM = 48;

export interface GraphViewport {
  x: number;
  y: number;
  k: number;
}

export interface GraphSize {
  width: number;
  height: number;
}

/** In proportion to the graph while zoomed out, and growing slower than it when zooming in. */
export function nodeRadius(k: number): number {
  return k < 0.75 ? Math.max(2, 11.55 * k) : Math.min(14, 10 * k ** 0.5);
}

/** How much of their full width lines keep at a zoom level. */
export function lineWeight(k: number): number {
  return Math.min(1, Math.max(0.5, k));
}

/** Space kept to the right of the newest commit for its label and subject. */
function rightRoom(size: GraphSize): number {
  return Math.max(80, Math.min(320, size.width * 0.32));
}

function fitZoom(layout: GraphLayout, size: GraphSize): number {
  const horizontal = (size.width - LEFT_ROOM - rightRoom(size)) / Math.max(1, layout.maxX);
  const vertical = (size.height - 24) / Math.max(1, layout.height);
  return Math.max(0.002, Math.min(horizontal, vertical, 1.5));
}

export function minZoom(layout: GraphLayout, size: GraphSize): number {
  return Math.min(0.2, fitZoom(layout, size));
}

export function clampViewport(next: GraphViewport, layout: GraphLayout, size: GraphSize): GraphViewport {
  const k = Math.min(MAX_ZOOM, Math.max(minZoom(layout, size), next.k));
  const width = Math.max(1, layout.width) * k;
  const height = Math.max(1, layout.height) * k;
  const within = (value: number, low: number, high: number) => Math.min(high, Math.max(Math.min(low, high), value));
  return {
    x:
      width + LEFT_ROOM * 2 <= size.width
        ? Math.max(LEFT_ROOM, Math.min((size.width - width) / 2, size.width - layout.maxX * k - rightRoom(size)))
        : within(next.x, size.width - layout.maxX * k - rightRoom(size), LEFT_ROOM),
    y: height <= size.height ? (size.height - height) / 2 : within(next.y, size.height - height - 44, 24),
    k,
  };
}

export function fitViewport(layout: GraphLayout, size: GraphSize): GraphViewport {
  return clampViewport({ x: LEFT_ROOM, y: 24, k: fitZoom(layout, size) }, layout, size);
}

/** Newest commits at a readable zoom, together with HEAD when it is close to them. */
export function latestViewport(layout: GraphLayout, size: GraphSize, headSha: string | null): GraphViewport {
  let newest: LayoutNode | undefined;
  for (const node of layout.nodes.values()) if (!newest || node.x > newest.x) newest = node;
  if (!newest) return { x: 0, y: 0, k: 1 };
  const head = headSha ? layout.nodes.get(headSha) : undefined;
  const room = rightRoom(size);
  const near = head && newest.x - head.x < size.width - room - LEFT_ROOM ? head : newest;
  const top = Math.min(newest.y, near.y);
  const spread = Math.abs(newest.y - near.y);
  const margin = 56;
  const k = Math.min(1, Math.max(0.75, (size.height - margin) / Math.max(1, spread)));
  const bothFit = spread * k + margin <= size.height;
  // The outermost names keep a small margin of their own, which may be cut when that shows the whole graph.
  const overflow = Math.max(1, layout.height) * k - size.height;
  const start = overflow > 0 && overflow <= 12 ? -overflow / 2 : 0;
  return clampViewport(
    {
      x: size.width - room - newest.x * k,
      // Older history usually sits on the upper rails, so keep as much of it as fits above the pair.
      y: bothFit ? Math.min(start, size.height - margin / 2 - (top + spread) * k) : size.height / 2 - newest.y * k,
      k,
    },
    layout,
    size,
  );
}

interface GraphIndex {
  rows: Array<{
    y: number;
    xs: number[];
    nodes: LayoutNode[];
    lines: Array<[number, number]>;
    starts: number[];
    reach: number[];
  }>;
  rowByY: Map<number, GraphIndex['rows'][number]>;
  verticals: Array<{ x: number; y0: number; y1: number }>;
  verticalXs: number[];
  columns: LayoutNode[];
  columnXs: number[];
}

const indexes = new WeakMap<GraphLayout, GraphIndex>();

function graphIndex(layout: GraphLayout): GraphIndex {
  const cached = indexes.get(layout);
  if (cached) return cached;
  const columns = Array.from(layout.nodes.values()).sort((a, b) => a.x - b.x);
  const rowByY: GraphIndex['rowByY'] = new Map();
  for (const node of columns) {
    let row = rowByY.get(node.y);
    if (!row) {
      row = { y: node.y, xs: [], nodes: [], lines: [], starts: [], reach: [] };
      rowByY.set(node.y, row);
    }
    row.xs.push(node.x);
    row.nodes.push(node);
  }
  const verticals: GraphIndex['verticals'] = [];
  for (const { points } of layout.edges) {
    for (let i = 0; i + 3 < points.length; i += 2) {
      const [x0, y0, x1, y1] = [points[i], points[i + 1], points[i + 2], points[i + 3]];
      if (y0 === y1) rowByY.get(y0)?.lines.push([Math.min(x0, x1), Math.max(x0, x1)]);
      else verticals.push({ x: x0, y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
    }
  }
  verticals.sort((a, b) => a.x - b.x);
  for (const row of rowByY.values()) {
    row.lines.sort((a, b) => a[0] - b[0]);
    row.starts = row.lines.map(([start]) => start);
    let reach = -Infinity;
    row.reach = row.lines.map(([, end]) => (reach = Math.max(reach, end)));
  }
  const index: GraphIndex = {
    rows: Array.from(rowByY.values()).sort((a, b) => a.y - b.y),
    rowByY,
    verticals,
    verticalXs: verticals.map((line) => line.x),
    columns,
    columnXs: columns.map((node) => node.x),
  };
  indexes.set(layout, index);
  return index;
}

/** Commits left to right. */
export function commitsByColumn(layout: GraphLayout): LayoutNode[] {
  return graphIndex(layout).columns;
}

/** Commits with minX <= x <= maxX, left to right. */
export function commitsBetween(layout: GraphLayout, minX: number, maxX: number): LayoutNode[] {
  const { columns, columnXs } = graphIndex(layout);
  return columns.slice(upperBound(columnXs, minX - 0.001), upperBound(columnXs, maxX));
}

/** The commit closest to a point given in unpanned screen pixels, within `reach` pixels. */
export function commitAt(layout: GraphLayout, k: number, x: number, y: number, reach: number): LayoutNode | null {
  let best: LayoutNode | null = null;
  let bestDistance = reach;
  for (const row of graphIndex(layout).rows) {
    if (Math.abs(row.y * k - y) > reach) continue;
    const at = upperBound(row.xs, x / k);
    for (const node of [row.nodes[at - 1], row.nodes[at]]) {
      if (!node) continue;
      const distance = Math.hypot(node.x * k - x, node.y * k - y);
      if (distance <= bestDistance) {
        best = node;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** The commit nearest in time on the closest rail above (-1) or below (1). */
export function commitOnNextRail(layout: GraphLayout, from: LayoutNode, direction: 1 | -1): LayoutNode | null {
  const { rows } = graphIndex(layout);
  const row = rows[rows.findIndex((item) => item.y === from.y) + direction];
  if (!row) return null;
  const at = upperBound(row.xs, from.x);
  const left = row.nodes[at - 1];
  const right = row.nodes[at];
  if (!left || !right) return left ?? right ?? null;
  return from.x - left.x <= right.x - from.x ? left : right;
}

/** Position of the first connector after minX that crosses the given band, or Infinity. */
function firstVertical(index: GraphIndex, minX: number, maxX: number, minY: number, maxY: number): number {
  for (let i = upperBound(index.verticalXs, minX); i < index.verticals.length; i += 1) {
    const line = index.verticals[i];
    if (line.x > maxX) break;
    if (line.y0 < maxY && line.y1 > minY) return line.x;
  }
  return Infinity;
}

/** Labels shrink a little once the rails are closer together than a full label. */
export function labelHeight(k: number): number {
  return k < 0.42 ? 14 : 16;
}

export interface RefChip {
  name: string;
  kind: 'local' | 'remote' | 'tag' | 'head';
  text: string;
  width: number;
  /** Checked out: the current branch, or HEAD when detached. */
  current: boolean;
  conflictFiles: string[] | null;
}

/** Refs of one commit. Coordinates are unpanned screen pixels. */
export interface RefLabel {
  sha: string;
  x: number;
  y: number;
  width: number;
  chips: RefChip[];
  /** Refs that did not fit. */
  hidden: string[];
  /** Beside the names, or below them when it has a height of its own. */
  subject: { x: number; text: string; y?: number } | null;
  /** Names a branch that no longer exists. */
  inferred?: boolean;
}

export interface LabelOptions {
  k: number;
  headSha?: string | null;
  currentBranch?: string | null;
  showTags?: boolean;
  forecasts?: Record<string, { status: string; files: string[] }>;
  /** Text width in pixels at the 11px label size. */
  measure?: (text: string) => number;
  /** Half the height of a commit, when the style draws it taller than a dot. */
  halfHeight?: number;
  /** Never put labels beside a commit, because the style draws something there. */
  above?: boolean;
}

/** Slightly generous, so that text never spills out of its label. */
export function estimateTextWidth(text: string): number {
  let units = 0;
  for (const char of text) {
    if (/[iljtfr.,:;|!'()[\]/ -]/.test(char)) units += 0.4;
    else if (/[mwMW@%…]/.test(char)) units += 0.95;
    else if (/[A-Z0-9_]/.test(char)) units += 0.68;
    else units += char.charCodeAt(0) > 0x2e80 ? 1.05 : 0.6;
  }
  return units * 11;
}

export function fitText(text: string, room: number, measure = estimateTextWidth, middle = false): string {
  if (measure(text) <= room) return text;
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  const cut = (keep: number) => {
    // The end of a branch name usually tells it apart from its siblings.
    const tail = middle ? Math.floor(keep / 2) : 0;
    return `${chars.slice(0, keep - tail).join('')}…${tail ? chars.slice(-tail).join('') : ''}`;
  };
  while (low < high) {
    const keep = (low + high + 1) >> 1;
    if (measure(cut(keep)) <= room) low = keep;
    else high = keep - 1;
  }
  return low > 0 ? cut(low) : '';
}

const CHIP_GAP = 4;
const MAX_CHIP_TEXT = 190;

export function chipsFor(node: LayoutNode, options: LabelOptions, measure: (text: string) => number): RefChip[] {
  const isHead = node.sha === options.headSha;
  const chips = node.refs
    .filter((ref) => options.showTags !== false || node.refKinds?.[ref] !== 'tag')
    .map((name): RefChip => {
      const kind = node.refKinds?.[name] ?? 'local';
      const forecast = kind === 'local' ? options.forecasts?.[name] : undefined;
      const text = fitText(name, MAX_CHIP_TEXT, measure, true);
      const conflictFiles = forecast?.status === 'conflict' ? forecast.files : null;
      const current = isHead && kind === 'local' && name === options.currentBranch;
      return {
        name,
        kind,
        text,
        // The current branch is set in bold, which is a little wider.
        width: chipWidth(text, kind, conflictFiles !== null, measure) + (current ? Math.ceil(measure(text) * 0.08) : 0),
        current,
        conflictFiles,
      };
    });
  if (isHead && !chips.some((chip) => chip.current)) {
    chips.unshift({
      name: 'HEAD',
      kind: 'head',
      text: 'HEAD',
      width: chipWidth('HEAD', 'head', false, measure),
      current: true,
      conflictFiles: null,
    });
  }
  const rank = { head: 0, local: 1, remote: 2, tag: 3 };
  return chips.sort((a, b) => Number(b.current) - Number(a.current) || rank[a.kind] - rank[b.kind]);
}

function chipWidth(text: string, kind: RefChip['kind'], conflict: boolean, measure: (text: string) => number): number {
  return Math.ceil(measure(text) + 14 + (kind === 'tag' ? 11 : 0) + (conflict ? 14 : 0));
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * Chooses a place for every ref label at one zoom level: beside a branch tip when the
 * rail is free there, otherwise above the commit. Labels never cover commits or each other.
 */
export function placeRefLabels(layout: GraphLayout, options: LabelOptions): RefLabel[] {
  const { k } = options;
  const overview = k < OVERVIEW_ZOOM;
  const measure = options.measure ?? estimateTextWidth;
  const index = graphIndex(layout);
  const radius = nodeRadius(k);
  const buckets = new Map<number, Box[]>();
  const bucketsOf = (box: Box) => {
    const keys: number[] = [];
    for (let key = Math.floor(box.y0 / 32); key <= Math.floor(box.y1 / 32); key += 1) keys.push(key);
    return keys;
  };

  const free = (box: Box) => {
    const hit = bucketsOf(box).some((key) =>
      buckets
        .get(key)
        ?.some((o) => o.x0 < box.x1 + CHIP_GAP && box.x0 < o.x1 + CHIP_GAP && o.y0 < box.y1 && box.y0 < o.y1),
    );
    if (hit) return false;
    for (const row of index.rows) {
      const y = row.y * k;
      if (y + radius <= box.y0 || y - radius >= box.y1) continue;
      if ((row.xs[upperBound(row.xs, (box.x0 - radius) / k)] ?? Infinity) * k < box.x1 + radius) return false;
    }
    return true;
  };

  /** Pixels of empty rail to the right of a commit. */
  const roomBeside = (node: LayoutNode): number => {
    const row = index.rowByY.get(node.y);
    if (!row) return 0;
    const at = upperBound(row.starts, node.x + 0.5);
    if (at > 0 && row.reach[at - 1] > node.x + 7) return 0;
    const nextLine = row.lines[at]?.[0] ?? Infinity;
    const nextNode = row.xs[upperBound(row.xs, node.x)] ?? Infinity;
    return (Math.min(nextLine, nextNode) - node.x) * k - radius * 2 - CHIP_GAP;
  };

  const candidates = index.columns
    .filter((node) => node.refs.length > 0 || node.sha === options.headSha)
    .map((node) => ({ node, chips: chipsFor(node, options, measure) }))
    .filter(({ chips }) => chips.length > 0 && !(overview && chips.every((chip) => chip.kind === 'tag')));
  const importance = (chips: RefChip[]) =>
    chips[0].current ? 0 : chips[0].kind === 'local' ? 1 : chips[0].kind === 'remote' ? 2 : 3;
  candidates.sort((a, b) => importance(a.chips) - importance(b.chips) || b.node.x - a.node.x);

  const labels: RefLabel[] = [];
  for (const { node, chips } of candidates) {
    const cx = node.x * k;
    const cy = node.y * k;
    const total = (count: number) =>
      chips.slice(0, count).reduce((sum, chip) => sum + chip.width + CHIP_GAP, -CHIP_GAP) +
      (count < chips.length ? 26 + CHIP_GAP : 0);
    const besideX = cx + radius + (overview ? 5 : 7);
    const beside = roomBeside(node);
    // A shade under half a rail, so that names on neighbouring rails do not count as touching.
    const halfHeight = labelHeight(k) / 2 - 0.1;

    const tall = Math.max(radius, options.halfHeight ?? 0);
    let placed: Box | null = null;
    let shown = 0;
    const attempt = (count: number, x: number, y: number, room: number) => {
      const width = total(count);
      if (width > room) return false;
      const box = { x0: x, x1: x + width, y0: y - halfHeight, y1: y + halfHeight };
      if (!free(box)) return false;
      placed = box;
      shown = count;
      return true;
    };
    for (let count = Math.min(3, chips.length); count > 0 && !placed; count -= 1) {
      if ((overview || !options.above) && attempt(count, besideX, cy, beside)) break;
      if (overview) continue;
      const above = cy - tall - 3 - halfHeight;
      if (attempt(count, cx - radius, above, Infinity)) break;
      attempt(count, cx + radius - total(count), above, Infinity);
    }
    if (!placed && chips[0].current) {
      const y = overview ? cy : cy - tall - 3 - halfHeight;
      placed = { x0: besideX, x1: besideX + total(1), y0: y - halfHeight, y1: y + halfHeight };
      shown = 1;
    }
    if (!placed) continue;
    const box: Box = placed;
    const besideTip = box.x0 === besideX && box.y0 === cy - halfHeight;

    let subject: RefLabel['subject'] = null;
    if (besideTip && k >= 0.6) {
      const x = box.x1 + 7;
      const limit = Math.min(280, besideX + beside - x);
      const line = firstVertical(index, (x - 6) / k, (x + limit) / k, (cy - 7) / k, (cy + 7) / k);
      const room = Math.min(limit, line * k - x - 6);
      const text = room >= 60 ? fitText(node.subject, room, measure) : '';
      if (text) {
        subject = { x, text };
        box.x1 = x + measure(text);
      }
    }
    for (const key of bucketsOf(box)) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(box);
      else buckets.set(key, [box]);
    }
    labels.push({
      sha: node.sha,
      x: box.x0,
      y: (box.y0 + box.y1) / 2,
      width: total(shown),
      chips: chips.slice(0, shown),
      hidden: chips.slice(shown).map((chip) => chip.name),
      subject,
    });
  }
  return labels;
}

/** The name of a branch, drawn on or above its rail. Coordinates are unpanned screen pixels. */
export interface RailName {
  segment: LayoutSegment;
  x: number;
  y: number;
  width: number;
  text: string;
}

/**
 * One name per branch in view, held at the left edge while the branch runs past it.
 * Left out when the label at the branch tip is in view.
 */
export function placeRailNames(
  layout: GraphLayout,
  labels: RefLabel[],
  view: { k: number; left: number; right: number },
  measure: (text: string) => number = estimateTextWidth,
  /** Half the height of a commit, when the style draws it taller than a dot. */
  nodeHalfHeight = 0,
): RailName[] {
  const { k, left, right } = view;
  const radius = nodeRadius(k);
  const onRail = k < 0.7;
  const taken: Box[] = labels
    .filter((label) => label.x < right && label.x + label.width > left)
    .map((label) => ({ x0: label.x, x1: label.x + label.width, y0: label.y - 8, y1: label.y + 8 }));
  const names: RailName[] = [];
  for (const segment of layout.segments) {
    if (!segment.label) continue;
    const start = segment.minX * k;
    const end = segment.maxX * k;
    if (end < left || start > right) continue;
    const held = start < left;
    const tipX = (layout.nodes.get(segment.sha)?.x ?? segment.maxX) * k;
    const tipLabelled = !segment.inferred && tipX >= left && tipX < right;
    let x = Math.max(left + 6, start + (onRail ? 8 : radius + 6));
    if (tipLabelled) continue;
    const text = fitText(segment.label, 150, measure, true);
    const width = Math.ceil(measure(text) + 14);
    const y = segment.y * k - (onRail ? 0 : Math.max(radius, nodeHalfHeight) + 3 + labelHeight(k) / 2);
    for (const box of taken) {
      if (Math.abs((box.y0 + box.y1) / 2 - y) < labelHeight(k) - 0.2 && box.x0 < x + width + 4 && x < box.x1 + 4)
        x = box.x1 + 6;
    }
    // On the rail the name hides part of the line, so the branch has to be clearly longer than its name.
    if (x + width * (onRail && !held ? 2.5 : 1) + 6 > Math.min(end, right)) continue;
    taken.push({ x0: x, x1: x + width, y0: y - 8, y1: y + 8 });
    names.push({ segment, x, y, width, text });
  }
  return names;
}

/** Room for a commit's subject below its rail, up to the next commit or connector. */
export function subjectRoom(layout: GraphLayout, node: LayoutNode, k: number): number {
  const index = graphIndex(layout);
  const row = index.rowByY.get(node.y);
  if (!row) return 0;
  const start = node.x + 7;
  const nextNode = row.xs[upperBound(row.xs, node.x)] ?? Infinity;
  const limit = Math.min(nextNode, node.x + 260 / k);
  const end = Math.min(limit, firstVertical(index, start, limit, node.y + 4, node.y + 18));
  return (end - node.x) * k - nodeRadius(k) * 2 - 8;
}

/** A date, or the length of the pause that ends at the next date. */
export type AxisTick = { x: number } & (
  { kind: 'gap'; seconds: number } | { kind: 'date'; date: number; unit: 'time' | 'day' | 'month' | 'full' }
);

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fullFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function formatDay(date: number): string {
  return fullFormat.format(date);
}

export function formatGap(seconds: number): string {
  const days = Math.round(seconds / 86_400);
  const [count, unit] =
    days < 14
      ? [days, 'day']
      : days < 60
        ? [Math.round(days / 7), 'week']
        : days < 730
          ? [Math.round(days / 30.4), 'month']
          : [Math.round(days / 365), 'year'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** Formatting is the slow part of the axis, so it is left to the ticks that are really drawn. */
export function axisText(tick: AxisTick): string {
  if (tick.kind === 'gap') return formatGap(tick.seconds);
  const formats = { time: timeFormat, day: dayFormat, month: monthFormat, full: fullFormat };
  return formats[tick.unit].format(tick.date);
}

interface AxisCandidate {
  x: number;
  date: number;
  /** 4: new year, 3: new month, 2: new day, 1: same day. */
  level: number;
}

interface AxisCandidates {
  /** Index is the level minus one. */
  levels: AxisCandidate[][];
  gaps: Array<{ seconds: number; next: AxisCandidate }>;
}

const axisCache = new WeakMap<GraphLayout, AxisCandidates>();

function axisCandidates(layout: GraphLayout): AxisCandidates {
  const cached = axisCache.get(layout);
  if (cached) return cached;
  const levels: AxisCandidate[][] = [[], [], [], []];
  const byX = new Map<number, AxisCandidate>();
  let latest = -Infinity;
  let previous: Date | null = null;
  for (const node of commitsByColumn(layout)) {
    // Dates never step back on the axis, even for a commit with a skewed clock.
    latest = Math.max(latest, node.date);
    const date = new Date(latest);
    const level =
      !previous || previous.getFullYear() !== date.getFullYear()
        ? 4
        : previous.getMonth() !== date.getMonth()
          ? 3
          : previous.getDate() !== date.getDate()
            ? 2
            : 1;
    previous = date;
    const item = { x: node.x, date: latest, level };
    levels[level - 1].push(item);
    byX.set(node.x, item);
  }
  const gaps = layout.gaps
    .flatMap((gap) => {
      const next = byX.get(gap.maxX);
      return next ? [{ seconds: gap.seconds, next }] : [];
    })
    .sort((a, b) => b.seconds - a.seconds);
  const result = { levels, gaps };
  axisCache.set(layout, result);
  return result;
}

/** Dates and pauses along the top. Coordinates are unpanned screen pixels. */
export function buildTimeAxis(layout: GraphLayout, k: number): AxisTick[] {
  const ticks: AxisTick[] = [];
  const taken = new Map<number, number[]>();
  const claim = (x0: number, x1: number): boolean => {
    const cells = [];
    for (let cell = Math.floor(x0 / 100); cell <= Math.floor(x1 / 100); cell += 1) cells.push(cell);
    for (const cell of cells) {
      const spans = taken.get(cell) ?? [];
      for (let i = 0; i < spans.length; i += 2) if (spans[i] < x1 && spans[i + 1] > x0) return false;
    }
    for (const cell of cells) {
      const spans = taken.get(cell);
      if (spans) spans.push(x0, x1);
      else taken.set(cell, [x0, x1]);
    }
    return true;
  };

  const { levels, gaps } = axisCandidates(layout);
  const tickAt = ({ x, date, level }: AxisCandidate): AxisTick => ({
    kind: 'date',
    x: x * k,
    date,
    unit: level === 4 ? 'full' : level === 3 && k < 0.15 ? 'month' : level === 1 ? 'time' : 'day',
  });
  const widthOf = (level: number) => (level === 4 ? 84 : level === 3 && k < 0.15 ? 66 : 54);

  // A pause is written right before the date that ends it. Longest pauses first.
  for (const { seconds, next } of gaps) {
    const x = next.x * k;
    const gapWidth = estimateTextWidth(formatGap(seconds)) + 10;
    if (!claim(x - gapWidth, x + widthOf(next.level))) continue;
    ticks.push({ kind: 'gap', x: x - 6, seconds }, tickAt(next));
  }
  for (const level of [4, 3, 2, 1]) {
    if (level === 1 && k < 0.6) break;
    for (const item of levels[level - 1]) {
      const x = item.x * k;
      if (claim(x - 6, x + widthOf(level))) ticks.push(tickAt(item));
    }
  }
  return ticks.sort((a, b) => a.x - b.x);
}
