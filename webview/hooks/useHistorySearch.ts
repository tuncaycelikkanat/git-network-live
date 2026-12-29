import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Commit } from '../../src/types';
import { useHostMessages, type Host } from './useHost';

const MIN_QUERY = 2;
const DELAY_MS = 350;

export interface HistoryResults {
  query: string;
  branchKey: string;
  commits: Commit[];
  truncated: boolean;
  failed: boolean;
}

interface Options {
  query: string;
  /** Loaded commits. A new array means the repository was refreshed. */
  commits: Commit[];
  hasMore: boolean;
  branches: string[];
}

/** Searches commits that are not loaded, by asking the host once typing settles. */
export function useHistorySearch(host: Host, { query, commits, hasMore, branches }: Options) {
  const [results, setResults] = useState<HistoryResults | null>(null);
  const [pending, setPending] = useState(false);
  const active = hasMore && query.length >= MIN_QUERY;
  const branchKey = useMemo(() => JSON.stringify(branches), [branches]);

  useHostMessages((message) => {
    if (message.type !== 'searchResults' || message.query !== query) return;
    setPending(false);
    setResults({
      query,
      branchKey,
      commits: message.commits,
      truncated: message.truncated,
      failed: message.failed === true,
    });
  });

  useEffect(() => {
    setPending(active);
    if (!active) return;
    const selected = JSON.parse(branchKey) as string[];
    const timer = setTimeout(
      () => host.post({ type: 'searchHistory', query, ...(selected.length > 0 ? { branches: selected } : {}) }),
      DELAY_MS,
    );
    return () => clearTimeout(timer);
    // `commits` changes on every refresh, which also covers refs that moved on commits that are not loaded.
  }, [active, query, branchKey, commits, host]);

  const current = active && results?.query === query && results.branchKey === branchKey ? results : null;
  return { active, pending: active && pending, results: current };
}
