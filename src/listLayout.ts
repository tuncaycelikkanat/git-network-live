/**
 * Lane assignment for the vertical commit list (newest first).
 *
 * Every line runs straight down one lane and only turns at the row of the commit it starts from or ends at,
 * so it can never pass through another commit's dot. Each line keeps its own lane down to the parent, which
 * leaves fork points readable. Rows are assigned strictly top to bottom, which lets a
 * later page continue the same state: lanes that are already drawn cannot move.
 */
export interface ListLayoutCommit {
  sha: string;
  parents: string[];
  refs?: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
}

export interface LaneSpan {
  lane: number;
  /** Row of the child the line leaves from. */
  start: number;
  /** Row of the parent, or Infinity while the parent is not loaded. */
  end: number;
  parent: string;
  /** The line goes to a second or later parent. */
  merge: boolean;
}

export interface ListLayoutOptions {
  headSha: string | null;
  /** Drop lines to parents that are not in the list. For filtered lists, where most parents are missing. */
  connectedOnly?: boolean;
}

export interface ListLayout {
  /** Lane of the commit on each row. */
  lanes: number[];
  rowOf: Map<string, number>;
  laneCount: number;
  /** Lane kept free from the top of the list down to HEAD, for the uncommitted changes line. */
  headLine: { lane: number; end: number } | null;
  /** Lines that touch any row from `first` to `last`, each once and in any order. */
  spansIn: (first: number, last: number) => LaneSpan[];
}

const BUCKET_SHIFT = 6;

function mainRank(name: string, kind: string | undefined): number {
  if (kind === 'tag') return Infinity;
  const slash = kind === 'remote' ? name.indexOf('/') : -1;
  const branch = name.slice(slash + 1);
  const base = branch === 'main' ? 0 : branch === 'master' ? 1 : Infinity;
  return slash === -1 || name.startsWith('origin/') ? base : base + 2;
}

function findMainTip(commits: ListLayoutCommit[], count: number): string | null {
  let best = Infinity;
  let tip: string | null = null;
  for (let row = 0; row < count; row += 1) {
    const commit = commits[row];
    for (const name of commit.refs ?? []) {
      const rank = mainRank(name, commit.refKinds?.[name]);
      if (rank < best) {
        best = rank;
        tip = commit.sha;
      }
    }
  }
  return tip;
}

class LaneBuilder {
  readonly lanes: number[] = [];
  readonly rowOf = new Map<string, number>();
  readonly buckets: LaneSpan[][] = [];
  readonly headLine: { lane: number; end: number } | null = null;
  laneCount = 1;

  private readonly active: Array<LaneSpan | null> = [];
  private readonly busy: boolean[] = [];
  private lowestFree = 0;
  private readonly waiting = new Map<string, LaneSpan[]>();
  private mainLane = -1;
  private mainNext: string | null = null;
  private headLane = -1;
  private headNext: string | null = null;

  constructor(
    readonly mainTip: string | null,
    readonly headSha: string | null,
    private readonly present: ReadonlySet<string> | null,
  ) {
    const head = headSha && (!present || present.has(headSha)) ? headSha : null;
    if (mainTip) {
      this.mainLane = this.takeLane();
      this.mainNext = mainTip;
    }
    if (head) {
      // HEAD gets its own lane from the top, so its line to the working copy never meets another commit.
      this.headLane = head === mainTip ? this.mainLane : this.takeLane();
      if (head !== mainTip) this.headNext = head;
      this.headLine = { lane: this.headLane, end: Infinity };
    }
  }

  private takeLane(): number {
    let lane = this.lowestFree;
    while (this.busy[lane]) lane += 1;
    this.busy[lane] = true;
    this.lowestFree = lane + 1;
    this.laneCount = Math.max(this.laneCount, lane + 1);
    return lane;
  }

  private freeLane(lane: number): void {
    this.busy[lane] = false;
    if (lane < this.lowestFree) this.lowestFree = lane;
  }

  private startSpan(lane: number, row: number, parent: string, merge: boolean): void {
    const span: LaneSpan = { lane, start: row, end: Infinity, parent, merge };
    this.active[lane] = span;
    this.buckets[row >> BUCKET_SHIFT].push(span);
    const list = this.waiting.get(parent);
    if (list) list.push(span);
    else this.waiting.set(parent, [span]);
  }

  add(commit: ListLayoutCommit): void {
    const row = this.lanes.length;
    if (row >> BUCKET_SHIFT === this.buckets.length) {
      this.buckets.push(this.active.filter((span): span is LaneSpan => span !== null));
    }
    const { sha } = commit;
    const arrivals = this.waiting.get(sha) ?? [];
    this.waiting.delete(sha);
    this.rowOf.set(sha, row);
    if (sha === this.headSha && this.headLine) this.headLine.end = row;

    const onMain = sha === this.mainNext;
    const onHead = sha === this.headNext;
    let lane: number;
    if (onMain) lane = this.mainLane;
    else if (onHead) lane = this.headLane;
    else if (arrivals.length > 0) {
      // Stay in line with a first-parent child, so a merge line never pulls a branch out of its lane.
      const own = arrivals.filter((span) => !span.merge);
      lane = Math.min(...(own.length > 0 ? own : arrivals).map((span) => span.lane));
    } else lane = this.takeLane();
    this.lanes.push(lane);

    for (const span of arrivals) {
      span.end = row;
      this.active[span.lane] = null;
    }

    const parents = [...new Set(commit.parents)].filter(
      (parent) => !this.rowOf.has(parent) && (!this.present || this.present.has(parent)),
    );
    let continues = false;
    parents.forEach((parent, index) => {
      continues ||= index === 0;
      this.startSpan(index === 0 ? lane : this.takeLane(), row, parent, index > 0);
    });

    if (onMain) {
      this.mainNext = continues ? parents[0] : null;
      if (!continues) this.mainLane = -1;
    }
    if (onHead) {
      this.headNext = continues && !onMain ? parents[0] : null;
      if (onMain) this.freeLane(this.headLane);
    }
    // Released only now, so a line leaving this commit never reuses a lane that arrives on the same row.
    for (const span of arrivals) if (span.lane !== lane) this.freeLane(span.lane);
    if (!continues) this.freeLane(lane);
  }

  view(): ListLayout {
    return {
      lanes: this.lanes,
      rowOf: this.rowOf,
      laneCount: this.laneCount,
      headLine: this.headLine,
      spansIn: (first, last) => {
        const found = new Set<LaneSpan>();
        for (let bucket = first >> BUCKET_SHIFT; bucket <= last >> BUCKET_SHIFT; bucket += 1) {
          for (const span of this.buckets[bucket] ?? []) if (span.start <= last && span.end >= first) found.add(span);
        }
        return [...found];
      },
    };
  }
}

const builders = new WeakMap<ListLayout, LaneBuilder>();

function canExtend(builder: LaneBuilder, commits: ListLayoutCommit[], headSha: string | null): boolean {
  const count = builder.lanes.length;
  if (count === 0 || count > commits.length || builder.headSha !== headSha) return false;
  for (let row = 0; row < count; row += 1) {
    if (builder.rowOf.get(commits[row].sha) !== row) return false;
  }
  return findMainTip(commits, count) === builder.mainTip;
}

/**
 * Pass the previous layout to continue it when `commits` only grew at the end. The previous layout shares its
 * state with the result, so keep using the newest one.
 */
export function layoutList(
  commits: ListLayoutCommit[],
  options: ListLayoutOptions,
  previous?: ListLayout | null,
): ListLayout {
  const reusable = previous && !options.connectedOnly ? builders.get(previous) : undefined;
  let builder: LaneBuilder;
  if (reusable && canExtend(reusable, commits, options.headSha)) {
    if (previous && reusable.lanes.length === commits.length) return previous;
    builder = reusable;
  } else {
    const present = options.connectedOnly ? new Set(commits.map((commit) => commit.sha)) : null;
    builder = new LaneBuilder(findMainTip(commits, commits.length), options.headSha, present);
  }
  for (let row = builder.lanes.length; row < commits.length; row += 1) builder.add(commits[row]);
  const layout = builder.view();
  // Filtered layouts leave out lines, so they must never be continued as a full one.
  if (!options.connectedOnly) builders.set(layout, builder);
  return layout;
}
