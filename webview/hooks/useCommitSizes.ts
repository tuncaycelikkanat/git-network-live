import { useEffect, useRef, useState } from 'preact/hooks';
import { MAX_SIZE_REQUEST, type Commit, type LineCounts } from '../../src/types';
import { useHostMessages, type Host } from './useHost';

/** Counts changed lines, but only while a graph style shows them. Commits never change, so each is asked for once. */
export function useCommitSizes(host: Host, commits: Commit[], wanted: boolean, repo: string) {
  const [sizes, setSizes] = useState<Record<string, LineCounts>>({});
  const asked = useRef(new Set<string>());
  /** The commits of the request that is not answered yet. */
  const waiting = useRef<string[] | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    // The host drops requests of the repository that was open before.
    asked.current.clear();
    waiting.current = null;
    setSizes({});
    setRound((value) => value + 1);
  }, [repo]);

  useHostMessages((message) => {
    if (message.type !== 'commitSizes') return;
    if (message.interrupted) for (const sha of waiting.current ?? []) asked.current.delete(sha);
    waiting.current = null;
    // Until the window is reloaded after an update, the host is still the old version, which sent plain totals.
    const counted = Object.entries(message.sizes).filter(([, lines]) => Array.isArray(lines));
    setSizes((previous) => ({ ...previous, ...Object.fromEntries(counted) }));
    setRound((value) => value + 1);
  });

  useEffect(() => {
    if (!wanted || waiting.current) return;
    const shas = commits.map((commit) => commit.sha).filter((sha) => !asked.current.has(sha));
    if (shas.length === 0) return;
    const next = shas.slice(0, MAX_SIZE_REQUEST);
    for (const sha of next) asked.current.add(sha);
    waiting.current = next;
    host.post({ type: 'requestSizes', shas: next });
  }, [host, commits, wanted, round]);

  return { sizes, complete: !waiting.current && commits.every((commit) => asked.current.has(commit.sha)) };
}
