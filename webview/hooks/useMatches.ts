import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type { Commit } from '../../src/types';

const REVEAL_DELAY_MS = 200;

interface Options {
  query: string;
  commits: Commit[];
  /** Commits the host matched. Its rules can be wider than the local ones. */
  historyCommits: Commit[] | undefined;
  selectedSha: string | null;
  onReveal: (sha: string) => void;
}

const searchText = (commit: Commit) =>
  [commit.sha, commit.subject, commit.message, commit.authorName, commit.authorEmail, commit.refs.join(' ')]
    .join(' ')
    .toLowerCase();

export function useMatches({ query, commits, historyCommits, selectedSha, onReveal }: Options) {
  const [stepped, setStepped] = useState<string | null>(null);
  const searching = query.length > 0;

  const texts = useMemo(
    () => (searching ? commits.map((commit) => [commit.sha, searchText(commit)] as const) : []),
    [commits, searching],
  );

  const matches = useMemo(() => {
    if (!searching) return null;
    const needle = query.toLowerCase();
    const older = new Set(historyCommits?.map((commit) => commit.sha));
    return new Set(texts.filter(([sha, text]) => older.has(sha) || text.includes(needle)).map(([sha]) => sha));
  }, [texts, searching, query, historyCommits]);

  const ordered = useMemo(() => (matches ? Array.from(matches) : []), [matches]);
  const activeMatch = matches ? (stepped && matches.has(stepped) ? stepped : (ordered[0] ?? null)) : null;
  const activeIndex = activeMatch ? ordered.indexOf(activeMatch) : -1;

  useEffect(() => {
    setStepped(selectedSha && matches?.has(selectedSha) ? selectedSha : null);
    // Only a new query restarts from the selection.
  }, [query]);

  // Bring the first match into view when typing settles, not on every key.
  useEffect(() => {
    if (!searching || !activeMatch) return;
    const timer = setTimeout(() => onReveal(activeMatch), REVEAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searching, activeMatch, onReveal]);

  const step = useCallback(
    (direction: 1 | -1): string | null => {
      if (ordered.length === 0) return null;
      const next = ordered[(activeIndex + direction + ordered.length) % ordered.length];
      setStepped(next);
      return next;
    },
    [ordered, activeIndex],
  );

  return { matches, matchCount: ordered.length, activeMatch, activeIndex, step };
}
