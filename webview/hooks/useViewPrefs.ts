import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { LayoutMode } from '../../src/graphLayout';
import type { ViewMode } from '../contracts';
import { DEFAULT_GRAPH_STYLE, isGraphStyle, type GraphStyleId } from '../graphStyles';
import { clamp } from '../utils';
import { useHostMessages, type Host } from './useHost';

interface LayoutPrefs {
  view: ViewMode;
  /** Share of the split view that the network takes. */
  splitRatio: number;
  detailsWidth: number;
  detailsHeight: number;
  layoutMode: LayoutMode;
  /** A matter of taste, so it is the same in every repository. */
  graphStyle: GraphStyleId;
  /** What the plain mouse wheel does on the network. Also the same everywhere. */
  wheel: 'move' | 'zoom';
  showTags: boolean;
  showMinimap: boolean;
  onlyMatches: boolean;
  fileTree: boolean;
}

interface FilterPrefs {
  branches: string[];
  authors: string[];
  dateFrom: string;
  dateTo: string;
}

export type ViewPrefs = LayoutPrefs & FilterPrefs;

export const SPLIT_MIN = 0.15;
export const SPLIT_MAX = 0.85;
export const DETAILS_MIN_WIDTH = 260;
export const DETAILS_MIN_HEIGHT = 120;
const MAX_REPOS = 20;

export const DEFAULT_LAYOUT: LayoutPrefs = {
  view: 'split',
  splitRatio: 0.45,
  detailsWidth: 380,
  detailsHeight: 260,
  layoutMode: 'branch',
  graphStyle: DEFAULT_GRAPH_STYLE,
  wheel: 'move',
  showTags: true,
  showMinimap: false,
  onlyMatches: false,
  fileTree: false,
};

export const NO_FILTERS: FilterPrefs = { branches: [], authors: [], dateFrom: '', dateTo: '' };

const number = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const day = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '');

/** Saved state can come from an older version, so every field is checked. */
function parsePrefs(raw: unknown): ViewPrefs {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const base = DEFAULT_LAYOUT;
  return {
    view: value.view === 'list' || value.view === 'network' ? value.view : 'split',
    splitRatio: number(value.splitRatio, SPLIT_MIN, SPLIT_MAX, base.splitRatio),
    detailsWidth: number(value.detailsWidth, DETAILS_MIN_WIDTH, 2000, base.detailsWidth),
    detailsHeight: number(value.detailsHeight, DETAILS_MIN_HEIGHT, 2000, base.detailsHeight),
    layoutMode: value.layoutMode === 'author' ? 'author' : 'branch',
    graphStyle: isGraphStyle(value.graphStyle) ? value.graphStyle : base.graphStyle,
    wheel: value.wheel === 'zoom' ? 'zoom' : 'move',
    showTags: flag(value.showTags, base.showTags),
    showMinimap: flag(value.showMinimap, base.showMinimap),
    onlyMatches: flag(value.onlyMatches, base.onlyMatches),
    fileTree: flag(value.fileTree, base.fileTree),
    branches: strings(value.branches),
    authors: strings(value.authors),
    dateFrom: day(value.dateFrom),
    dateTo: day(value.dateTo),
  };
}

interface Stored {
  repos: Record<string, ViewPrefs>;
  /** Most recent choices, used for a repository that has none of its own. */
  last: ViewPrefs;
}

function readStored(raw: unknown): Stored {
  const value = (raw && typeof raw === 'object' ? raw : {}) as { repos?: unknown; last?: unknown };
  const repos = value.repos && typeof value.repos === 'object' ? Object.entries(value.repos) : [];
  return {
    repos: Object.fromEntries(repos.map(([key, prefs]) => [key, parsePrefs(prefs)])),
    last: parsePrefs(value.last),
  };
}

/** Until the host names the repository's root, only its folder name is known. */
const storedKey = (stored: Stored, key: string): string =>
  stored.repos[key]
    ? key
    : (Object.keys(stored.repos)
        .filter((root) => root.split(/[\\/]/).pop() === key)
        .at(-1) ?? key);

const prefsFor = (stored: Stored, key: string): ViewPrefs => ({
  ...(stored.repos[storedKey(stored, key)] ?? { ...stored.last, ...NO_FILTERS }),
  graphStyle: stored.last.graphStyle,
  wheel: stored.last.wheel,
});

export function useViewPrefs(host: Host, repoKey: string) {
  const [stored, setStored] = useState(() => readStored(host.getState()));
  const hasOwnState = useRef(Boolean(host.getState()));
  const sentLayout = useRef('');

  // A closed panel loses its own state, so a new one starts from the layout that the host kept.
  useHostMessages((message) => {
    if (message.type !== 'init' || hasOwnState.current) return;
    hasOwnState.current = true;
    if (!message.savedView) return;
    try {
      const last = { ...parsePrefs(JSON.parse(message.savedView)), ...NO_FILTERS };
      sentLayout.current = JSON.stringify(last);
      setStored((previous) => ({ ...previous, last }));
    } catch {
      // Unreadable settings are the same as none.
    }
  });

  const patch = useCallback(
    (change: Partial<ViewPrefs>) =>
      setStored((previous) => {
        const target = storedKey(previous, repoKey);
        const next = { ...prefsFor(previous, target), ...change };
        const others = Object.entries(previous.repos).filter(([key]) => key !== target);
        return {
          repos: Object.fromEntries([...others.slice(-(MAX_REPOS - 1)), [target, next]]),
          last: next,
        };
      }),
    [repoKey],
  );

  useEffect(() => {
    // Dragging a divider changes the state on every frame; saving can wait until it settles.
    const timer = setTimeout(() => {
      // Writing before the host has answered would hide the layout it kept.
      if (!hasOwnState.current) return;
      host.setState(stored);
      // Filters stay with the open panel: a graph that opens filtered days later looks broken.
      const layout = JSON.stringify({ ...stored.last, ...NO_FILTERS });
      if (layout === sentLayout.current) return;
      sentLayout.current = layout;
      host.post({ type: 'saveView', view: layout });
    }, 150);
    return () => clearTimeout(timer);
  }, [host, stored]);

  const prefs = useMemo(() => prefsFor(stored, repoKey), [stored, repoKey]);
  return [prefs, patch] as const;
}
