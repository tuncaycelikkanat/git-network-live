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
}

const DEFAULT_MIN_SLOT = 40;
const DEFAULT_PX_PER_SECOND = 0.011;
const DEFAULT_MAX_GAP_SECONDS = 3600;
const DEFAULT_LANE_HEIGHT = 64;
const DEFAULT_RAIL_HEIGHT = 56;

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

function refPriority(refs?: string[]): number {
  if (!refs || refs.length === 0) return 3;
  const lower = refs.map((r) => r.toLowerCase());
  if (lower.some((r) => r === 'main' || r === 'master' || r === 'origin/main' || r === 'origin/master')) return 0;
  if (lower.some((r) => r === 'develop' || r === 'dev' || r === 'origin/develop' || r === 'origin/dev')) return 1;
  return 2;
}

function primaryRefLabel(refs?: string[]): string | undefined {
  if (!refs || refs.length === 0) return undefined;
  return refs.find((r) => /^(main|master)$/i.test(r)) ?? refs.find((r) => /^(develop|dev)$/i.test(r)) ?? refs[0];
}

interface BranchAssignment {
  railBySha: Map<string, number>;
  chainBySha: Map<string, number>;
  railColorBySha: Map<string, { dark: string; light: string }>;
  railLabels: Map<number, string>;
  railCount: number;
}

/**
 * Assigns commits to compact horizontal branch rails (GitHub Network Graph style).
 * Priority tips (`main`/`master`, `develop`, other refs) walk their first-parent
 * chain first so primary branches stay flat and straight.
 */
function assignBranchRails(commits: LayoutCommit[], xBySha: Map<string, number>): BranchAssignment {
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
    const pa = refPriority(a.refs);
    const pb = refPriority(b.refs);
    if (pa !== pb) return pa - pb;
    const tipA = hasChild.has(a.sha) ? 1 : 0;
    const tipB = hasChild.has(b.sha) ? 1 : 0;
    if (tipA !== tipB) return tipA - tipB;
    return b.date - a.date || a.sha.localeCompare(b.sha);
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
      priority: refPriority(start.refs),
      label: primaryRefLabel(start.refs),
    });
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
  const NODE_PAD = 28;
  const railSpans: Array<Array<{ minX: number; maxX: number; spanMinX: number; spanMaxX: number }>> = [];
  const railByChain = new Map<number, number>();
  const railLabels = new Map<number, string>();

  // Reserve rail 0 for local main/master; if origin/main diverges from local main,
  // place it on an adjacent rail above develop so local main never drops onto develop's rail (B9).
  const hasLocalMain = chains.some(
    (c) =>
      c.priority === 0 && c.shas.some((sha) => /^(main|master)$/i.test(primaryRefLabel(bySha.get(sha)?.refs) ?? '')),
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
      chain.shas.some((sha) => /^(main|master)$/i.test(primaryRefLabel(bySha.get(sha)?.refs) ?? ''));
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
        const nodesTooClose = chain.minX - NODE_PAD <= span.maxX && span.minX - NODE_PAD <= chain.maxX;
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
    railSpans[chosen].push({
      minX: chain.minX,
      maxX: chain.maxX,
      spanMinX: chain.spanMinX,
      spanMaxX: chain.spanMaxX,
    });
    railByChain.set(chain.id, chosen);
    if (chain.label && !railLabels.has(chosen)) {
      railLabels.set(chosen, chain.label);
    }
  }

  const railBySha = new Map<string, number>();
  const railColorBySha = new Map<string, { dark: string; light: string }>();
  const featureColorIndices = hasDevelopRail ? [1, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7];
  let featureIdx = 0;

  for (const chain of packOrder) {
    const rail = railByChain.get(chain.id) ?? 0;
    let colorIdx: number;
    if (chain.priority === 0) {
      colorIdx = 0;
    } else if (chain.priority === 1) {
      colorIdx = 2;
    } else {
      colorIdx = featureColorIndices[featureIdx % featureColorIndices.length];
      featureIdx += 1;
    }
    const colors = {
      dark: BRANCH_COLORS_DARK[colorIdx],
      light: BRANCH_COLORS_LIGHT[colorIdx],
    };
    for (const sha of chain.shas) {
      railBySha.set(sha, rail);
      railColorBySha.set(sha, colors);
    }
  }

  return {
    railBySha,
    chainBySha,
    railColorBySha,
    railLabels,
    railCount: Math.max(1, railSpans.length),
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
    };
  }

  // Compact monotonic time axis: group commits by timestamp, sort each group
  // parent-before-child, and advance `cursorX` strictly past every previous
  // commit so a burst of same-second commits NEVER overlaps the next group.
  const times = Array.from(new Set(commits.map((commit) => commit.date))).sort((a, b) => a - b);
  const commitsByTime = new Map<number, LayoutCommit[]>();
  for (const commit of commits) {
    const group = commitsByTime.get(commit.date);
    if (group) group.push(commit);
    else commitsByTime.set(commit.date, [commit]);
  }

  const xBySha = new Map<string, number>();
  let cursorX = 0;
  let previous: number | undefined;
  let compressedGapCount = 0;

  for (const time of times) {
    if (previous !== undefined) {
      const gapSeconds = Math.max(0, (time - previous) / 1000);
      if (gapSeconds > maxGapSeconds) compressedGapCount += 1;
      cursorX += Math.max(minSlot, Math.min(gapSeconds, maxGapSeconds) * pxPerSecond);
    }

    const group = commitsByTime.get(time) ?? [];
    const bySha = new Map(group.map((commit) => [commit.sha, commit]));
    const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = visited
    const ordered: string[] = [];

    // Iterative post-order DFS avoids stack overflow on large same-timestamp commit bursts.
    for (const commit of group) {
      if (state.has(commit.sha)) continue;
      const stack: Array<{ sha: string; expanded: boolean }> = [{ sha: commit.sha, expanded: false }];
      while (stack.length > 0) {
        const frame = stack.pop()!;
        const currentState = state.get(frame.sha);
        if (frame.expanded) {
          if (currentState !== 2) {
            state.set(frame.sha, 2);
            ordered.push(frame.sha);
          }
          continue;
        }
        if (currentState !== undefined) continue;
        const item = bySha.get(frame.sha);
        if (!item) continue;
        state.set(frame.sha, 1);
        stack.push({ sha: frame.sha, expanded: true });
        for (let pIdx = item.parents.length - 1; pIdx >= 0; pIdx -= 1) {
          const parentSha = item.parents[pIdx];
          if (bySha.has(parentSha) && !state.has(parentSha)) {
            stack.push({ sha: parentSha, expanded: false });
          }
        }
      }
    }

    ordered.forEach((sha, index) => {
      if (index > 0) cursorX += minSlot;
      xBySha.set(sha, cursorX);
    });

    previous = time;
  }

  // O(V + E) Kahn topological relaxation: real-world repos occasionally contain commits
  // whose author timestamp is earlier than a parent (rebase, cherry-pick, skewed clock).
  // Push any such child strictly past its parents so arrows always flow left -> right.
  const allShas = new Set(commits.map((c) => c.sha));
  const childrenBySha = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const commit of commits) {
    let deg = 0;
    for (const parentSha of commit.parents) {
      if (!allShas.has(parentSha) || parentSha === commit.sha) continue;
      deg += 1;
      const list = childrenBySha.get(parentSha);
      if (list) list.push(commit.sha);
      else childrenBySha.set(parentSha, [commit.sha]);
    }
    inDegree.set(commit.sha, deg);
  }

  const ready: string[] = [];
  for (const commit of commits) {
    if ((inDegree.get(commit.sha) ?? 0) === 0) ready.push(commit.sha);
  }
  let head = 0;
  while (head < ready.length) {
    const parentSha = ready[head++];
    const parentX = xBySha.get(parentSha) ?? 0;
    const children = childrenBySha.get(parentSha);
    if (!children) continue;
    for (const childSha of children) {
      const currentChildX = xBySha.get(childSha) ?? 0;
      if (currentChildX < parentX + minSlot) {
        xBySha.set(childSha, parentX + minSlot);
      }
      const nextDeg = (inDegree.get(childSha) ?? 1) - 1;
      inDegree.set(childSha, nextDeg);
      if (nextDeg === 0) ready.push(childSha);
    }
  }

  const branchInfo = mode === 'branch' ? assignBranchRails(commits, xBySha) : null;

  // Measure longest visible vertical badge so top/bottom padding fits exactly without clipping.
  const badgeHeightFor = (commit: LayoutCommit): number => {
    const refs = filterRefs(commit, options).slice(0, 2);
    let maxLen = 0;
    for (const ref of refs) {
      const display = commit.refKinds?.[ref] === 'tag' ? `◆ ${ref}` : ref;
      const clampedLen = Math.min(28, display.length);
      const len = Math.max(40, clampedLen * 5.8 + 14) + 22;
      if (len > maxLen) maxLen = len;
    }
    return maxLen;
  };

  let maxTopBadge = 0;
  if (mode === 'branch' && branchInfo) {
    for (const commit of commits) {
      if ((branchInfo.railBySha.get(commit.sha) ?? 0) === 0) {
        maxTopBadge = Math.max(maxTopBadge, badgeHeightFor(commit));
      }
    }
  }

  // Compute Y coordinates & rails metadata based on layoutMode.
  const yBySha = new Map<string, number>();
  const authorSubRailBySha = new Map<string, number>();
  const rails: LayoutRail[] = [];
  let totalHeight = 160;
  const topPad = mode === 'branch' ? Math.max(36, maxTopBadge + 16) : 24;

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
    let maxBottomY = topPad + branchInfo.railCount * railHeight + 36;
    for (const commit of commits) {
      const r = branchInfo.railBySha.get(commit.sha) ?? 0;
      const y = topPad + r * railHeight + railHeight / 2;
      yBySha.set(commit.sha, y);
      if (r > 0) {
        const badgeH = badgeHeightFor(commit);
        if (badgeH > 0) maxBottomY = Math.max(maxBottomY, y + badgeH + 16);
      }
    }
    totalHeight = Math.max(maxBottomY, 160);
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
    let maxBottomY = 160;
    for (const lane of lanes) {
      const laneCommits = commitsByAuthor.get(lane.key) ?? [];
      const subInfo = assignBranchRails(laneCommits, xBySha);
      const bandHeight = Math.max(laneHeight, subInfo.railCount * subLaneHeight + 28);
      lane.yStart = cursorY;
      lane.height = bandHeight;

      const innerTop = cursorY + (bandHeight - (subInfo.railCount - 1) * subLaneHeight) / 2;
      for (const commit of laneCommits) {
        const sub = subInfo.railBySha.get(commit.sha) ?? 0;
        authorSubRailBySha.set(commit.sha, sub);
        const y = innerTop + sub * subLaneHeight;
        yBySha.set(commit.sha, y);
        const badgeH = badgeHeightFor(commit);
        if (badgeH > 0) maxBottomY = Math.max(maxBottomY, y + badgeH + 16);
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
    totalHeight = Math.max(cursorY + 40, maxBottomY, 160);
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

  // Nudge exact collisions along X so nodes stay legible.
  const samePosition = new Map<string, LayoutNode[]>();
  for (const node of nodes.values()) {
    const key = `${Math.round(node.x * 10) / 10}|${Math.round(node.y * 10) / 10}`;
    const group = samePosition.get(key);
    if (group) group.push(node);
    else samePosition.set(key, [node]);
  }
  for (const group of samePosition.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.sha.localeCompare(b.sha));
    group.forEach((node, index) => {
      if (index > 0) node.x += index * minSlot;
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
        : Math.min(4, 14 / (ordered.length - 1));
    ordered.forEach((edgeIdx, slotIdx) => {
      portOffsetByEdge[edgeIdx] = Math.max(-7.5, Math.min(7.5, (slotIdx - (ordered.length - 1) / 2) * step));
    });
  }

  const edges: LayoutEdge[] = pendingEdges.map((item, idx) => ({
    from: item.parentSha,
    to: item.childSha,
    path: routeEdgeForward(item.parent, item.child, item.kind, portOffsetByEdge[idx]),
    color: item.color,
    colorLight: item.colorLight,
    kind: item.kind,
  }));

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
    timeMin: times[0] ?? 0,
    timeMax: times[times.length - 1] ?? 0,
    compressedGapCount,
  };
}

/**
 * GitHub Network Graph orthogonal routing flowing left-to-right (parent -> child):
 * - straight: direct horizontal line
 * - fork (branch off): drop/rise vertically at parent X, then run horizontally right to child
 * - merge (branch back in): run horizontally right from parent, then rise/drop vertically at child X
 */
function routeEdgeForward(parent: LayoutNode, child: LayoutNode, kind: LayoutEdge['kind'], portOffsetX = 0): string {
  const x1 = parent.x;
  const y1 = parent.y;
  const x2 = child.x;
  const y2 = child.y;
  const r = 6;
  const nodeOffset = 10;

  // Same horizontal line (straight flow).
  if (Math.abs(y2 - y1) < 1) {
    const startX = x1 + nodeOffset;
    const endX = x2 - nodeOffset;
    if (endX <= startX) {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    return `M ${startX} ${y1} L ${endX} ${y2}`;
  }

  const dy = y2 - y1;
  const dirY = dy > 0 ? 1 : -1;
  const absDy = Math.abs(dy);
  const cr = Math.min(r, absDy / 2);

  // If child is to the right of parent (normal forward timeline).
  if (x2 > x1 + 6) {
    if (kind === 'fork') {
      // Leave parent vertically (offset slightly right if sharing the side with an incoming merge).
      const fx = x1 + portOffsetX;
      const startY = y1 + dirY * (portOffsetX === 0 ? 6 : 8);
      const hr = Math.min(cr, Math.max(0, x2 - fx) / 2);
      return [
        `M ${fx} ${startY}`,
        `L ${fx} ${y2 - dirY * hr}`,
        `Q ${fx} ${y2} ${fx + hr} ${y2}`,
        `L ${x2 - nodeOffset} ${y2}`,
      ].join(' ');
    }

    // Merge: leave parent horizontally right, curve vertically into child (offset slightly left on collision).
    const mx = x2 + portOffsetX;
    const hr = Math.min(cr, Math.max(0, mx - x1) / 2);
    return [
      `M ${x1 + nodeOffset} ${y1}`,
      `L ${mx - hr} ${y1}`,
      `Q ${mx} ${y1} ${mx} ${y1 + dirY * hr}`,
      `L ${mx} ${y2 - dirY * nodeOffset}`,
    ].join(' ');
  }

  // Fallback for rare out-of-order timestamps: jog cleanly around.
  const midX = Math.max(x1, x2) + 18;
  return [
    `M ${x1 + nodeOffset} ${y1}`,
    `L ${midX - cr} ${y1}`,
    `Q ${midX} ${y1} ${midX} ${y1 + dirY * cr}`,
    `L ${midX} ${y2 - dirY * cr}`,
    `Q ${midX} ${y2} ${midX - cr} ${y2}`,
    `L ${x2 + nodeOffset} ${y2}`,
  ].join(' ');
}
