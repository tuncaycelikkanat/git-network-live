import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Commit, FileChange } from '../../src/types';
import { useHostMessages, type Host } from './useHost';

/** Holding an arrow key selects many commits a second; only ask for the files of the one it stops on. */
const REPEAT_DELAY_MS = 120;

interface FilesState {
  files: FileChange[] | null;
  error: string | null;
}

const PENDING: FilesState = { files: null, error: null };

export function useSelection(host: Host, knownCommits: Commit[]) {
  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [workingSelected, setWorkingSelected] = useState(false);
  const [compareA, setCompareA] = useState<string | null>(null);
  const [compareB, setCompareB] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<FilesState>(PENDING);
  const [compareFiles, setCompareFiles] = useState<FilesState>(PENDING);
  const lastSelect = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

  useHostMessages((message) => {
    if (message.type === 'commitFiles' && message.sha === selectedSha) {
      setCommitFiles({ files: message.files, error: null });
    } else if (message.type === 'compareFiles' && message.a === compareA && message.b === compareB) {
      setCompareFiles({ files: message.files, error: null });
    } else if (message.type === 'error') {
      if (selectedSha && !commitFiles.files) setCommitFiles({ files: null, error: message.message });
      if (compareA && compareB && !compareFiles.files) setCompareFiles({ files: null, error: message.message });
    }
  });

  const clearCompare = useCallback(() => {
    setCompareA(null);
    setCompareB(null);
  }, []);

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    setSelectedSha(null);
    setWorkingSelected(false);
    clearCompare();
  }, [clearCompare]);

  const comparing = Boolean(compareA && compareB);

  const select = useCallback(
    (sha: string) => {
      setWorkingSelected(false);
      setSelectedSha(sha);
      setCommitFiles(PENDING);
      // A single mark survives, so the second commit can be reached with the arrow keys.
      if (comparing) clearCompare();
      clearTimeout(timer.current);
      const now = Date.now();
      const load = () => host.post({ type: 'loadCommitFiles', sha });
      if (now - lastSelect.current < REPEAT_DELAY_MS) timer.current = setTimeout(load, REPEAT_DELAY_MS);
      else load();
      lastSelect.current = now;
    },
    [host, comparing, clearCompare],
  );

  const selectWorking = useCallback(() => {
    clear();
    setWorkingSelected(true);
  }, [clear]);

  const toggleCompare = useCallback(
    (sha: string) => {
      if (compareA === sha) setCompareA(null);
      else if (compareB === sha) setCompareB(null);
      else if (!compareA) setCompareA(sha);
      else setCompareB(sha);
    },
    [compareA, compareB],
  );

  const compare = useCallback((a: string, b: string) => {
    setWorkingSelected(false);
    setCompareA(a);
    setCompareB(b);
  }, []);

  useEffect(() => {
    if (!compareA || !compareB) return;
    setCompareFiles(PENDING);
    host.post({ type: 'loadCompareFiles', a: compareA, b: compareB });
  }, [compareA, compareB, host]);

  // An amend or a deleted branch can take the selected commit away.
  useEffect(() => {
    const known = (sha: string | null) => !sha || knownCommits.some((commit) => commit.sha === sha);
    if (!known(selectedSha)) setSelectedSha(null);
    if (!known(compareA) || !known(compareB)) clearCompare();
  }, [knownCommits, selectedSha, compareA, compareB, clearCompare]);

  return {
    selectedSha,
    workingSelected,
    compareA,
    compareB,
    comparing,
    files: comparing ? compareFiles : commitFiles,
    select,
    selectWorking,
    toggleCompare,
    compare,
    clearCompare,
    clear,
  };
}
