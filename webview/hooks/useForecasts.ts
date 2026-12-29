import { useEffect, useMemo } from 'preact/hooks';
import type { BranchForecast, Commit } from '../../src/types';
import type { Host } from './useHost';

const DELAY_MS = 600;
const NONE: Record<string, BranchForecast> = {};

interface Options {
  commits: Commit[];
  headSha: string | null;
  branch: string | null;
  forecast: { base: string; results: Record<string, BranchForecast> } | null;
}

/** Asks for a merge forecast whenever a local branch or HEAD moves. */
export function useForecasts(host: Host, { commits, headSha, branch, forecast }: Options) {
  const branchKey = useMemo(() => {
    const tips = commits.flatMap((commit) =>
      commit.refs.filter((ref) => commit.refKinds?.[ref] === 'local').map((ref) => `${ref}:${commit.sha}`),
    );
    return tips.sort().join('\n');
  }, [commits]);

  useEffect(() => {
    if (!branch || !headSha) return;
    const timer = setTimeout(() => host.post({ type: 'requestForecast' }), DELAY_MS);
    return () => clearTimeout(timer);
  }, [host, branch, headSha, branchKey]);

  // Results for the branch that was checked out before say nothing about this one.
  return forecast && forecast.base === branch ? forecast.results : NONE;
}
