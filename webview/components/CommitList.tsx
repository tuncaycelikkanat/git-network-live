import { Fragment, type VNode } from 'preact';
import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BRANCH_COLORS_DARK, BRANCH_COLORS_LIGHT } from '../../src/graphLayout';
import { layoutList, type ListLayout } from '../../src/listLayout';
import type { BranchForecast, Commit, RefTarget, WorkingState } from '../../src/types';
import type { CommitListProps, MenuTarget } from '../contracts';
import { relativeDate, shortSha } from '../utils';
import { Avatar } from './Avatar';
import { AlertIcon } from './Icons';
import { forecastText, groupRefs, RefChip, type RefGroup } from './RefChip';
import '../list.css';

export const ROW_HEIGHT = 26;
const LANE_WIDTH = 14;
const GUTTER_PAD = 13;
const MAX_LANES = 12;
const MAX_LANES_NARROW = 6;
const NARROW_WIDTH = 480;
/** Below these widths the column is left out, so the subject keeps its room. */
const COLUMN_LIMITS = [
  ['sha', 760],
  ['author', 600],
  ['date', 420],
] as const;
const OVERSCAN = 10;
/** The window moves in steps, so most scroll events do not render anything. */
const WINDOW_STEP = 4;
const LOAD_AHEAD_ROWS = 30;
const FALLBACK_HEIGHT = 440;
const SCROLL_IDLE_MS = 120;
const WORKING_ID = 'working';
const MID = ROW_HEIGHT / 2;
const TURN = 9;

const absoluteFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const enum Flag {
  Selected = 1,
  CompareA = 2,
  CompareB = 4,
  Hovered = 8,
  Match = 16,
  ActiveMatch = 32,
  Dimmed = 64,
  TabStop = 128,
}

/** Rows drawn by one SVG. Drawing the graph in blocks needs far fewer elements than one drawing per row. */
const BLOCK_ROWS = 16;

interface GraphBlockProps {
  commits: Commit[];
  layout: ListLayout;
  first: number;
  offset: number;
  laneCap: number;
  gutter: number;
  dark: boolean;
  headSha: string | null;
  headLine: boolean;
  colors: ReadonlyMap<string, string> | undefined;
  matches: ReadonlySet<string> | null;
}

function laneColor(lane: number, dark: boolean): string {
  const colors = dark ? BRANCH_COLORS_DARK : BRANCH_COLORS_LIGHT;
  return lane === 0 ? colors[0] : colors[1 + ((lane - 1) % (colors.length - 1))];
}

const GraphBlock = memo(function GraphBlock(props: GraphBlockProps) {
  const { commits, layout, first, laneCap, dark, matches } = props;
  const last = Math.min(first + BLOCK_ROWS, commits.length) - 1;
  const bottom = (last - first + 1) * ROW_HEIGHT;
  // Lanes past the cap share the last column, drawn as one dotted neutral line.
  const foldLane = layout.laneCount > laneCap ? laneCap - 1 : Infinity;
  const x = (lane: number) => GUTTER_PAD + Math.min(lane, laneCap - 1) * LANE_WIDTH;
  const y = (row: number) => (row - first) * ROW_HEIGHT + MID;

  const paths = new Map<string, string>();
  const colorOf = (sha: string, lane: number) => props.colors?.get(sha) ?? laneColor(lane, dark);
  const draw = (key: string, d: string) => {
    paths.set(key, (paths.get(key) ?? '') + d);
  };
  /** From the dot on `row` into `lane`, stopping at the edge of the row below (or above). */
  const leave = (key: string, row: number, lane: number, down: boolean) => {
    const from = x(layout.lanes[row]);
    const to = x(lane);
    const mid = y(row);
    const sign = down ? 1 : -1;
    if (from === to) return draw(key, `M${from} ${mid}V${mid + sign * MID}`);
    const near = to > from ? to - TURN : to + TURN;
    draw(key, `M${from} ${mid}H${near}Q${to} ${mid} ${to} ${mid + sign * TURN}V${mid + sign * MID}`);
  };

  const foldedRows = new Set<number>();
  for (const span of layout.spansIn(first, last)) {
    const owner = span.merge ? span.parent : commits[span.start].sha;
    const key = span.lane >= foldLane ? 'folded' : colorOf(owner, span.lane);
    const startsHere = span.start >= first;
    const endsHere = span.end <= last;
    if (startsHere) leave(key, span.start, span.lane, true);
    if (endsHere) leave(key, span.end, span.lane, false);
    const from = startsHere ? span.start + 1 : first;
    const to = endsHere ? span.end - 1 : last;
    if (span.lane >= foldLane) for (let row = from; row <= to; row += 1) foldedRows.add(row);
    else if (from <= to) draw(key, `M${x(span.lane)} ${y(from) - MID}V${y(to) + MID}`);
  }
  for (const row of foldedRows) {
    // A folded dot is not on the other folded lines, so they pause at its row.
    if (layout.lanes[row] < foldLane) draw('folded', `M${x(foldLane)} ${y(row) - MID}v${ROW_HEIGHT}`);
  }

  let working = '';
  if (props.headLine && layout.headLine && layout.headLine.end >= first) {
    const { lane, end } = layout.headLine;
    const laneX = x(lane);
    working = `M${laneX} 0`;
    if (end > last) working += `V${bottom}`;
    else if (layout.lanes[end] === lane) working += `V${y(end)}`;
    else working += `V${y(end) - TURN}Q${laneX} ${y(end)} ${laneX - TURN} ${y(end)}H${x(layout.lanes[end])}`;
  }

  return (
    <svg
      className="cl-graph"
      style={{ top: (first + props.offset) * ROW_HEIGHT }}
      width={props.gutter}
      height={bottom}
      fill="none"
      stroke-width={1.75}
      aria-hidden="true"
    >
      <g className="cl-lines">
        {working && <path className="cl-working-line" d={working} />}
        {[...paths].map(([key, d]) =>
          key === 'folded' ? <path key={key} className="cl-folded" d={d} /> : <path key={key} stroke={key} d={d} />,
        )}
      </g>
      {commits.slice(first, last + 1).map((commit, i) => {
        const lane = layout.lanes[first + i];
        const folded = lane >= foldLane;
        const color = folded ? undefined : colorOf(commit.sha, lane);
        const hollow = commit.isMerge || folded;
        const className = [
          'cl-dot',
          folded && 'is-folded',
          hollow && 'is-hollow',
          matches && !matches.has(commit.sha) && 'is-dimmed',
        ];
        const center = { cx: x(lane), cy: y(first + i) };
        return (
          <Fragment key={commit.sha}>
            {commit.sha === props.headSha && <circle {...center} r={7} stroke={color ?? 'var(--muted)'} />}
            <circle
              {...center}
              className={className.filter(Boolean).join(' ')}
              r={hollow ? 3.25 : 4}
              stroke={color}
              fill={hollow ? undefined : color}
            />
          </Fragment>
        );
      })}
    </svg>
  );
});

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

interface RowProps {
  commit: Commit;
  /** Position in the grid, which also counts the working copy row. */
  index: number;
  flags: number;
  headSha: string | null;
  currentBranch: string | null;
  showTags: boolean;
  maxChips: number;
  forecasts: Record<string, BranchForecast>;
  working: WorkingState | null;
  /** Changes once a minute so relative dates stay right. */
  minute: number;
  /** Color of the line that the commit is on. */
  color: string;
  dark: boolean;
  onRefMenu: (commit: Commit, ref: RefTarget, event: MouseEvent) => void;
  onStashMenu: (commit: Commit, target: MenuTarget, event: MouseEvent) => void;
  onStashClick: (event: MouseEvent) => void;
}

const CommitRow = memo(function CommitRow(props: RowProps) {
  const { commit, index, flags, working, forecasts, maxChips, onRefMenu } = props;
  const has = (flag: Flag) => (flags & flag) !== 0;
  const isHead = commit.sha === props.headSha;
  const synced = working?.upstream && working.ahead === 0 && working.behind === 0 ? working.upstream : null;
  const groups =
    commit.refs.length > 0 || isHead
      ? groupRefs(commit, {
          headSha: props.headSha,
          currentBranch: props.currentBranch,
          showTags: props.showTags,
          syncedUpstream: working?.branch === props.currentBranch ? synced : null,
        })
      : [];
  const forecastOf = (group: RefGroup) =>
    group.kind === 'local' && Object.hasOwn(forecasts, group.name) ? forecasts[group.name] : undefined;
  const visible = groups.length <= maxChips ? groups : groups.slice(0, maxChips);
  const folded = groups.slice(visible.length);
  const foldedConflicts = folded.flatMap((group) => forecastText(group.name, forecastOf(group)) ?? []);
  const stashes = working?.stashes.filter((stash) => stash.baseSha === commit.sha) ?? [];

  const compare = has(Flag.CompareA) ? 'A' : has(Flag.CompareB) ? 'B' : null;
  const label = [
    compare && `Compare ${compare}`,
    commit.subject || 'No commit message',
    commit.authorName,
    relativeDate(commit.date),
    shortSha(commit.sha),
    isHead && 'checked out',
    groups.length > 0 && `refs ${groups.map((group) => group.name).join(', ')}`,
    groups.some((group) => forecastOf(group)?.status === 'conflict') && 'would conflict when merged',
    stashes.length > 0 && plural(stashes.length, 'stash', 'stashes'),
    has(Flag.Match) && 'search match',
  ]
    .filter(Boolean)
    .join(', ');

  const className = [
    'cl-row',
    has(Flag.Selected) && 'is-selected',
    compare && 'is-compare',
    has(Flag.Hovered) && 'is-hovered',
    has(Flag.Match) && 'is-match',
    has(Flag.ActiveMatch) && 'is-active-match',
    has(Flag.Dimmed) && 'is-dimmed',
    isHead && 'is-head',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      role="row"
      className={className}
      style={{ top: index * ROW_HEIGHT, '--rail': props.color }}
      data-id={commit.sha}
      aria-rowindex={index + 1}
      aria-selected={has(Flag.Selected) || compare !== null}
      aria-label={label}
      tabIndex={has(Flag.TabStop) ? 0 : -1}
    >
      <div role="gridcell" className="cl-main">
        {compare && <span className="cl-compare">{compare}</span>}
        {(groups.length > 0 || stashes.length > 0) && (
          <span className="cl-refs">
            {visible.map((group) => {
              const menu = (name: string, kind: RefTarget['kind']) => (event: MouseEvent) =>
                onRefMenu(commit, { name, kind, sha: commit.sha }, event);
              return (
                <RefChip
                  key={`${group.kind}:${group.name}`}
                  name={group.name}
                  kind={group.kind}
                  current={group.current}
                  syncedWith={group.syncedWith}
                  forecast={forecastOf(group)}
                  ahead={group.current && group.kind === 'local' ? working?.ahead : 0}
                  behind={group.current && group.kind === 'local' ? working?.behind : 0}
                  onContextMenu={
                    group.kind === 'head' || group.kind === 'stash' ? undefined : menu(group.name, group.kind)
                  }
                  onRemoteContextMenu={(remote, event) => menu(remote, 'remote')(event)}
                />
              );
            })}
            {folded.length > 0 && (
              <span
                className="ref-chip ref-more"
                title={[...folded.map((group) => group.name), ...foldedConflicts].join('\n')}
              >
                {foldedConflicts.length > 0 && (
                  <span className="ref-chip-warning">
                    <AlertIcon size={11} />
                  </span>
                )}
                +{folded.length}
              </span>
            )}
            {stashes.length > 0 && (
              <RefChip
                name={plural(stashes.length, 'stash', 'stashes').replace(/^1 /, '')}
                kind="stash"
                title={stashes.map((stash) => `Stash ${stash.index}: ${stash.message}`).join('\n')}
                onClick={props.onStashClick}
                onContextMenu={(event) =>
                  props.onStashMenu(
                    commit,
                    stashes.length === 1 ? { type: 'stash', sha: stashes[0].sha } : { type: 'working' },
                    event,
                  )
                }
              />
            )}
          </span>
        )}
        <span className="cl-subject" title={commit.subject}>
          {commit.subject || <em>No commit message</em>}
        </span>
      </div>
      <div role="gridcell" className="cl-author" title={`${commit.authorName} <${commit.authorEmail}>`}>
        <Avatar commit={commit} dark={props.dark} />
        <span>{commit.authorName}</span>
      </div>
      <div role="gridcell" className="cl-date" title={absoluteFormat.format(commit.date)}>
        {relativeDate(commit.date)}
      </div>
      <div role="gridcell" className="cl-sha" title={commit.sha}>
        {shortSha(commit.sha)}
      </div>
    </div>
  );
});

const OPERATION_LABEL: Record<Exclude<WorkingState['operation']['kind'], 'none'>, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  bisect: 'Bisect',
};

function hasWork(working: WorkingState | null): working is WorkingState {
  if (!working) return false;
  const { staged, unstaged, untracked, conflicted } = working.counts;
  return staged + unstaged + untracked + conflicted > 0 || working.operation.kind !== 'none';
}

interface WorkingRowProps {
  working: WorkingState;
  lane: number | null;
  selected: boolean;
  tabStop: boolean;
}

function WorkingRow({ working, lane, selected, tabStop }: WorkingRowProps) {
  const { staged, unstaged, untracked, conflicted } = working.counts;
  const counts = [
    conflicted > 0 && plural(conflicted, 'conflict'),
    staged > 0 && `${staged} staged`,
    unstaged > 0 && `${unstaged} changed`,
    untracked > 0 && `${untracked} untracked`,
  ].filter(Boolean);
  const { kind, progress } = working.operation;
  const operation = kind === 'none' ? null : `${OPERATION_LABEL[kind]} in progress${progress ? ` (${progress})` : ''}`;
  const title = counts.length > 0 ? 'Uncommitted changes' : 'No uncommitted changes';
  const x = GUTTER_PAD + (lane ?? 0) * LANE_WIDTH;
  return (
    <div
      role="row"
      className={`cl-row cl-working${selected ? ' is-selected' : ''}`}
      style={{ top: 0 }}
      data-id={WORKING_ID}
      aria-rowindex={1}
      aria-selected={selected}
      aria-label={[title, ...counts, operation].filter(Boolean).join(', ')}
      tabIndex={tabStop ? 0 : -1}
    >
      <svg className="cl-graph" width={x + 5} height={ROW_HEIGHT} fill="none" stroke-width={1.75} aria-hidden="true">
        {lane !== null && <path className="cl-working-line" d={`M${x} ${MID + 4}V${ROW_HEIGHT}`} />}
        <circle className="cl-working-dot" cx={x} cy={MID} r={4} />
      </svg>
      <div role="gridcell" className="cl-main">
        <span className="cl-subject">{title}</span>
        {operation && <span className="cl-operation">{operation}</span>}
        <span className="cl-counts">{counts.join(', ')}</span>
      </div>
    </div>
  );
}

interface Window {
  start: number;
  end: number;
}

export function CommitList(props: CommitListProps) {
  const { commits, headSha, selectedSha, matches, reveal, working, hasMore, loadingMore } = props;
  const latest = useRef(props);
  latest.current = props;

  const scroller = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<ListLayout | null>(null);
  // Only a filtered list consists of nothing but matches.
  const filtered = useMemo(
    () => matches !== null && commits.length > 0 && commits.every((commit) => matches.has(commit.sha)),
    [commits, matches],
  );
  const layout = useMemo(() => {
    const next = layoutList(commits, { headSha, connectedOnly: filtered }, layoutRef.current);
    if (!filtered) layoutRef.current = next;
    return next;
  }, [commits, headSha, filtered]);

  const showWorking = hasWork(working);
  const offset = showWorking ? 1 : 0;
  const total = commits.length + offset;

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [range, setRange] = useState<Window>({ start: 0, end: 40 });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [minute, setMinute] = useState(0);

  const indexOf = (id: string | null): number => {
    if (id === null) return -1;
    if (id === WORKING_ID) return showWorking ? 0 : -1;
    const row = layout.rowOf.get(id);
    return row === undefined ? -1 : row + offset;
  };
  const idAt = (index: number): string => (index < offset ? WORKING_ID : commits[index - offset].sha);

  let activeIndex = indexOf(activeId);
  if (activeIndex === -1) activeIndex = indexOf(props.workingSelected ? WORKING_ID : selectedSha);
  if (activeIndex === -1) activeIndex = indexOf(headSha);
  if (activeIndex === -1 && total > 0) activeIndex = 0;

  const viewHeight = () => scroller.current?.clientHeight || FALLBACK_HEIGHT;

  const updateRange = useCallback(() => {
    const top = scroller.current?.scrollTop ?? 0;
    const first = Math.floor(top / ROW_HEIGHT / WINDOW_STEP) * WINDOW_STEP;
    const start = Math.max(0, first - OVERSCAN);
    const end = first + WINDOW_STEP + Math.ceil(viewHeight() / ROW_HEIGHT) + OVERSCAN;
    setRange((old) => (old.start === start && old.end === end ? old : { start, end }));
  }, []);

  /** `nearest` scrolls just enough, `center` puts an off-screen row in the middle. */
  const scrollToIndex = (index: number, mode: 'nearest' | 'center' | 'force') => {
    const el = scroller.current;
    if (!el || index < 0) return;
    const top = index * ROW_HEIGHT;
    const height = viewHeight();
    const above = top < el.scrollTop;
    if (mode !== 'force' && !above && top + ROW_HEIGHT <= el.scrollTop + height) return;
    if (mode === 'nearest') el.scrollTop = above ? top : top + ROW_HEIGHT - height;
    else el.scrollTop = Math.max(0, top - (height - ROW_HEIGHT) / 2);
    updateRange();
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
      updateRange();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateRange]);

  useEffect(() => {
    const timer = setInterval(() => setMinute((value) => value + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Rows added or removed above the viewport must not move what the user is looking at.
  const anchor = useRef<{ id: string; delta: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    const at = anchor.current;
    if (!el || !at) return;
    const index = indexOf(at.id);
    if (index === -1) return;
    const top = index * ROW_HEIGHT + at.delta;
    if (Math.abs(top - el.scrollTop) >= 1) {
      el.scrollTop = top;
      updateRange();
    }
  }, [commits, showWorking]);

  // Selection made elsewhere moves the tab stop here.
  const selectionId = props.workingSelected ? WORKING_ID : selectedSha;
  useLayoutEffect(() => {
    if (selectionId) setActiveId(selectionId);
  }, [selectionId]);

  const handledReveal = useRef(-1);
  useLayoutEffect(() => {
    if (!reveal || handledReveal.current === reveal.seq) return;
    const index = indexOf(reveal.sha);
    // Not loaded yet: try again when more commits arrive.
    if (index === -1) return;
    handledReveal.current = reveal.seq;
    scrollToIndex(index, reveal.ifHidden ? 'center' : 'force');
  }, [reveal?.seq, commits]);

  useLayoutEffect(() => {
    if (!reveal && selectionId) scrollToIndex(indexOf(selectionId), 'center');
  }, []);

  // The active row stays mounted while off-screen, but a refresh can remove it or a selection can replace it.
  const hadFocus =
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement.getAttribute('role') === 'row' &&
    scroller.current?.contains(document.activeElement) === true;
  const activeRowId = activeIndex === -1 ? null : idAt(activeIndex);
  useLayoutEffect(() => {
    if (!hadFocus) return;
    scroller.current?.querySelector<HTMLElement>('[role="row"][tabindex="0"]')?.focus({ preventScroll: true });
  }, [activeRowId]);

  const requestedAt = useRef<string | null>(null);
  const requestMore = (retry: boolean) => {
    const { hasMore: more, loadingMore: loading, commits: list, onLoadMore } = latest.current;
    if (!more || loading) return;
    const page = `${list.length}:${list[list.length - 1]?.sha ?? ''}`;
    if (!retry && requestedAt.current === page) return;
    requestedAt.current = page;
    onLoadMore();
  };
  useEffect(() => {
    if (!filtered && size.height > 0 && range.end + LOAD_AHEAD_ROWS - OVERSCAN >= total) requestMore(false);
  }, [range.end, total, hasMore, loadingMore, filtered, size.height]);

  const hovered = useRef<string | null>(null);
  const scrolling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(scrolling.current), []);
  const setHover = (sha: string | null) => {
    if (hovered.current === sha) return;
    hovered.current = sha;
    latest.current.onHover(sha);
  };

  const onScroll = () => {
    const top = scroller.current?.scrollTop ?? 0;
    const first = Math.floor(top / ROW_HEIGHT);
    anchor.current = top > 0 && first < total ? { id: idAt(first), delta: top - first * ROW_HEIGHT } : null;
    // Rows sliding under a still pointer are not a hover, and reporting them would re-render both panes.
    clearTimeout(scrolling.current);
    scrolling.current = setTimeout(() => (scrolling.current = undefined), SCROLL_IDLE_MS);
    setHover(null);
    updateRange();
  };

  const idFromEvent = (event: Event): string | null =>
    (event.target as Element | null)?.closest?.('[data-id]')?.getAttribute('data-id') ?? null;

  const select = (id: string, toggleCompare: boolean) => {
    if (id !== WORKING_ID) props.onSelect(id, toggleCompare);
    else if (!toggleCompare) props.onSelectWorking();
  };

  const onClick = (event: MouseEvent) => {
    const id = idFromEvent(event);
    if (!id) return;
    setActiveId(id);
    select(id, event.ctrlKey || event.metaKey);
  };

  const onDblClick = (event: MouseEvent) => {
    if ((event.target as Element).closest('.ref-stash')) return;
    const id = idFromEvent(event);
    if (id && id !== WORKING_ID && !event.ctrlKey && !event.metaKey) props.onOpenDetails(id);
  };

  const openMenu = (id: string, x: number, y: number) => {
    const row = layout.rowOf.get(id);
    const target: MenuTarget | null =
      id === WORKING_ID ? { type: 'working' } : row === undefined ? null : { type: 'commit', commit: commits[row] };
    if (target) props.onMenu(target, x, y);
  };

  const menuFromKeyboard = useRef(false);
  const onContextMenu = (event: MouseEvent) => {
    const id = idFromEvent(event);
    if (!id) return;
    event.preventDefault();
    // Some platforms send this event after the key press that already opened the menu.
    if (menuFromKeyboard.current) return;
    setActiveId(id);
    openMenu(id, event.clientX, event.clientY);
  };
  const openChipMenu = useCallback((commit: Commit, target: MenuTarget, event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setActiveId(commit.sha);
    latest.current.onMenu(target, event.clientX, event.clientY);
  }, []);
  const onRefMenu = useCallback(
    (commit: Commit, ref: RefTarget, event: MouseEvent) => openChipMenu(commit, { type: 'ref', ref, commit }, event),
    [openChipMenu],
  );
  const onStashClick = useCallback((event: MouseEvent) => {
    event.stopPropagation();
    latest.current.onSelectWorking();
  }, []);

  const relativeIndex = (id: string, direction: 'parent' | 'child'): number => {
    const row = layout.rowOf.get(id);
    if (row === undefined) return -1;
    if (direction === 'parent') {
      const parents = commits[row].parents;
      const loaded = parents.find((parent) => layout.rowOf.has(parent));
      if (!loaded && parents.length > 0) requestMore(true);
      return loaded ? indexOf(loaded) : -1;
    }
    let child = -1;
    for (let i = row - 1; i >= 0; i -= 1) {
      if (commits[i].parents[0] === id) return i + offset;
      if (child === -1 && commits[i].parents.includes(id)) child = i + offset;
    }
    return child !== -1 ? child : id === headSha && showWorking ? 0 : -1;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || activeIndex === -1) return;
    const id = idAt(activeIndex);
    menuFromKeyboard.current = false;

    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      menuFromKeyboard.current = true;
      scrollToIndex(activeIndex, 'nearest');
      const el = scroller.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      const indent = GUTTER_PAD * 2 + Math.min(layout.laneCount, laneCap) * LANE_WIDTH;
      openMenu(id, box.left + indent, box.top + (activeIndex + 1) * ROW_HEIGHT - el.scrollTop);
      return;
    }
    if (event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (id === WORKING_ID) props.onSelectWorking();
      else props.onOpenDetails(id);
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      select(id, true);
      return;
    }

    const page = Math.max(1, Math.floor(viewHeight() / ROW_HEIGHT) - 1);
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
        next = activeIndex - 1;
        break;
      case 'ArrowDown':
        next = activeIndex + 1;
        if (next >= total) requestMore(true);
        break;
      case 'PageUp':
        next = activeIndex - page;
        break;
      case 'PageDown':
        next = activeIndex + page;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = total - 1;
        break;
      case 'ArrowLeft':
        next = id === WORKING_ID ? indexOf(headSha) : relativeIndex(id, 'parent');
        if (next === -1) next = activeIndex;
        break;
      case 'ArrowRight':
        next = relativeIndex(id, 'child');
        if (next === -1) next = activeIndex;
        break;
      default:
        return;
    }
    event.preventDefault();
    next = Math.min(total - 1, Math.max(0, next));
    scrollToIndex(next, 'nearest');
    if (next === activeIndex) return;
    setActiveId(idAt(next));
    // While the second commit to compare is being picked, moving must not replace the first.
    if (!(props.compareA && !props.compareB)) select(idAt(next), false);
  };

  const narrow = size.width > 0 && size.width < NARROW_WIDTH;
  const laneCap = narrow ? MAX_LANES_NARROW : MAX_LANES;
  const maxChips = narrow ? 1 : size.width > 0 && size.width < 800 ? 2 : 3;
  const gutter = GUTTER_PAD * 2 + (Math.min(layout.laneCount, laneCap) - 1) * LANE_WIDTH;

  const flagsOf = (sha: string, index: number): number =>
    (sha === selectedSha ? Flag.Selected : 0) |
    (sha === props.compareA ? Flag.CompareA : 0) |
    (sha === props.compareB ? Flag.CompareB : 0) |
    (sha === props.hoveredSha ? Flag.Hovered : 0) |
    (matches ? (matches.has(sha) ? Flag.Match : Flag.Dimmed) : 0) |
    (matches && sha === props.activeMatch ? Flag.ActiveMatch : 0) |
    (index === activeIndex ? Flag.TabStop : 0);

  // Reusing the element of an unchanged row lets Preact skip it, which matters while scrolling.
  const rowCache = useMemo(
    () => new Map<string, VNode>(),
    [
      commits,
      layout,
      props.colors,
      props.dark,
      offset,
      headSha,
      props.currentBranch,
      props.showTags,
      maxChips,
      props.forecasts,
      working,
      minute,
    ],
  );
  const rows: VNode[] = [];
  const renderRow = (index: number) => {
    if (index < offset) {
      if (working) {
        rows.push(
          <WorkingRow
            key={WORKING_ID}
            working={working}
            lane={layout.headLine ? Math.min(layout.headLine.lane, laneCap - 1) : null}
            selected={props.workingSelected}
            tabStop={index === activeIndex}
          />,
        );
      }
      return;
    }
    const commit = commits[index - offset];
    const flags = flagsOf(commit.sha, index);
    const cacheKey = `${index}:${flags}`;
    let element = rowCache.get(cacheKey);
    if (!element) {
      const isHead = commit.sha === headSha;
      element = (
        <CommitRow
          key={commit.sha}
          commit={commit}
          index={index}
          flags={flags}
          headSha={isHead ? headSha : null}
          currentBranch={isHead ? props.currentBranch : null}
          showTags={props.showTags}
          maxChips={maxChips}
          forecasts={props.forecasts}
          working={working}
          minute={minute}
          color={props.colors?.get(commit.sha) ?? laneColor(layout.lanes[index - offset], props.dark)}
          dark={props.dark}
          onRefMenu={onRefMenu}
          onStashMenu={openChipMenu}
          onStashClick={onStashClick}
        />
      );
      rowCache.set(cacheKey, element);
    }
    rows.push(element);
  };
  const start = Math.min(range.start, Math.max(0, total - 1));
  const end = Math.min(total, range.end);
  if (activeIndex !== -1 && activeIndex < start) renderRow(activeIndex);
  for (let index = start; index < end; index += 1) renderRow(index);
  if (activeIndex >= end) renderRow(activeIndex);

  const blocks: VNode[] = [];
  const firstBlock = Math.floor(Math.max(0, start - offset) / BLOCK_ROWS) * BLOCK_ROWS;
  for (let first = firstBlock; first < end - offset; first += BLOCK_ROWS) {
    blocks.push(
      <GraphBlock
        key={first}
        commits={commits}
        layout={layout}
        first={first}
        offset={offset}
        laneCap={laneCap}
        gutter={gutter}
        dark={props.dark}
        headSha={headSha}
        headLine={showWorking}
        colors={props.colors}
        matches={matches}
      />,
    );
  }

  const hidden =
    size.width === 0 ? '' : COLUMN_LIMITS.map(([name, min]) => (size.width < min ? ` no-${name}` : '')).join('');
  const footer = hasMore || loadingMore;
  return (
    <div
      ref={scroller}
      className={`commit-list${hidden}${matches ? ' is-searching' : ''}`}
      style={{ '--cl-gutter': `${gutter}px` }}
      role="grid"
      aria-label="Commits"
      aria-rowcount={total}
      aria-multiselectable="true"
      aria-busy={loadingMore}
      onScroll={onScroll}
      onClick={onClick}
      onDblClick={onDblClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onPointerDown={() => (menuFromKeyboard.current = false)}
      onPointerMove={(event) => {
        if (scrolling.current !== undefined) return;
        const id = idFromEvent(event);
        setHover(id === WORKING_ID ? null : id);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <div
        role="rowgroup"
        className="cl-body"
        style={{ height: (total + (footer || total === 0 ? 1 : 0)) * ROW_HEIGHT }}
      >
        {rows}
        {blocks}
        {total === 0 && !footer && <div className="cl-note">No commits to show</div>}
        {footer && (
          <div className="cl-note" style={{ top: total * ROW_HEIGHT }}>
            {loadingMore ? (
              'Loading more commits'
            ) : (
              <button type="button" tabIndex={-1} onClick={() => requestMore(true)}>
                Load more commits
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
