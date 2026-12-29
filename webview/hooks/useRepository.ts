import { useCallback, useReducer } from 'preact/hooks';
import type {
  BranchForecast,
  Commit,
  ExtensionSettings,
  HostToWebview,
  RepoChoice,
  RepoData,
  WorkingState,
} from '../../src/types';
import { useHostMessages, type Host } from './useHost';

interface RepositoryState {
  data: RepoData | null;
  config: ExtensionSettings | null;
  loading: boolean;
  loadingMore: boolean;
  loadError: string | null;
  working: WorkingState | null;
  forecast: { base: string; results: Record<string, BranchForecast> } | null;
  repos: RepoChoice[];
  currentRepo: string | null;
  /** Chosen in the picker, waiting for the host to load it. */
  pendingRepo: string | null;
  /** Counts full loads, so panes can return to the newest commit. */
  loads: number;
}

type LocalEvent = { type: 'local:loading' } | { type: 'local:loadingMore' } | { type: 'local:switch'; root: string };

const INITIAL: RepositoryState = {
  data: null,
  config: null,
  loading: true,
  loadingMore: false,
  loadError: null,
  working: null,
  forecast: null,
  repos: [],
  currentRepo: null,
  pendingRepo: null,
  loads: 0,
};

const NO_COMMITS: Commit[] = [];

function appendCommits(previous: Commit[], page: Commit[]): Commit[] {
  const seen = new Set(previous.map((commit) => commit.sha));
  const merged = [...previous];
  for (const commit of page) {
    if (seen.has(commit.sha)) continue;
    seen.add(commit.sha);
    merged.push(commit);
  }
  return merged;
}

function reduce(state: RepositoryState, event: HostToWebview | LocalEvent): RepositoryState {
  switch (event.type) {
    case 'init':
    case 'update': {
      const appended = event.type === 'update' && event.appended;
      const commits = appended
        ? appendCommits(state.data?.commits ?? NO_COMMITS, event.data.commits)
        : event.data.commits;
      return {
        ...state,
        data: { ...event.data, commits },
        config: event.config,
        loading: false,
        loadingMore: false,
        loadError: null,
        // The host follows a full load with fresh `working` and `repos` messages.
        ...(event.type === 'init'
          ? { loads: state.loads + 1, currentRepo: state.pendingRepo, pendingRepo: null, working: null, forecast: null }
          : {}),
      };
    }
    case 'loadError':
      return { ...state, loading: false, loadingMore: false, loadError: event.message };
    case 'error':
      // With nothing on screen yet, an error is the reason the graph never appeared.
      return {
        ...state,
        loading: false,
        loadingMore: false,
        loadError: state.data ? state.loadError : event.message,
      };
    case 'working':
      return { ...state, working: event.state };
    case 'forecast':
      return { ...state, forecast: { base: event.base, results: event.results } };
    case 'repos':
      return { ...state, repos: event.repos, currentRepo: event.current };
    case 'local:loading':
      return { ...state, loading: true, loadError: null };
    case 'local:loadingMore':
      return { ...state, loadingMore: true };
    case 'local:switch':
      return { ...state, pendingRepo: event.root };
    default:
      return state;
  }
}

export function useRepository(host: Host) {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  useHostMessages(dispatch);

  const loadMore = useCallback(() => {
    dispatch({ type: 'local:loadingMore' });
    host.post({ type: 'loadMore' });
  }, [host]);

  const retry = useCallback(() => {
    dispatch({ type: 'local:loading' });
    host.post({ type: 'refresh' });
  }, [host]);

  const selectRepo = useCallback(
    (root: string) => {
      dispatch({ type: 'local:switch', root });
      host.post({ type: 'selectRepo', root });
    },
    [host],
  );

  return { ...state, commits: state.data?.commits ?? NO_COMMITS, loadMore, retry, selectRepo };
}
