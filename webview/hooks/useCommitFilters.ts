import { useMemo } from 'preact/hooks';
import type { Commit } from '../../src/types';
import type { ViewPrefs } from './useViewPrefs';

/** Everything reachable from the selected refs within the loaded commits. */
export function reachableFrom(commits: Commit[], isTip: (commit: Commit) => boolean): Set<string> {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const reachable = new Set<string>();
  const stack = commits.filter(isTip).map((commit) => commit.sha);
  while (stack.length > 0) {
    const sha = stack.pop()!;
    if (reachable.has(sha)) continue;
    reachable.add(sha);
    for (const parent of bySha.get(sha)?.parents ?? []) {
      if (bySha.has(parent) && !reachable.has(parent)) stack.push(parent);
    }
  }
  return reachable;
}

interface Options {
  commits: Commit[];
  /** `commits` followed by older ones that search found or the selection keeps. */
  knownCommits: Commit[];
  prefs: Pick<ViewPrefs, 'branches' | 'authors' | 'dateFrom' | 'dateTo'>;
}

export function useCommitFilters({ commits, knownCommits, prefs }: Options) {
  const { branches, authors, dateFrom, dateTo } = prefs;

  const loaded = useMemo(() => new Set(commits.map((commit) => commit.sha)), [commits]);

  const reachable = useMemo(() => {
    if (branches.length === 0) return null;
    const selected = new Set(branches);
    return reachableFrom(commits, (commit) => commit.refs.some((ref) => selected.has(ref)));
  }, [commits, branches]);

  const listCommits = useMemo(() => {
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : -Infinity;
    const to = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : Infinity;
    if (!reachable && authors.length === 0 && !dateFrom && !dateTo) return knownCommits;
    const authorKeys = new Set(authors);
    return knownCommits.filter(
      (commit) =>
        (authorKeys.size === 0 || authorKeys.has(commit.authorKey)) &&
        // The host already limits older matches to the selected branches.
        (!reachable || reachable.has(commit.sha) || !loaded.has(commit.sha)) &&
        commit.date >= from &&
        commit.date <= to,
    );
  }, [knownCommits, loaded, reachable, authors, dateFrom, dateTo]);

  // Older matches stay out of the network, because adding them would move everything already drawn.
  const loadedCommits = useMemo(() => {
    const kept = listCommits.filter((commit) => loaded.has(commit.sha));
    return kept.length === listCommits.length ? listCommits : kept;
  }, [listCommits, loaded]);

  return { listCommits, loadedCommits, loaded };
}
