import { useCallback, useMemo, useState } from 'preact/hooks';
import type { Finding } from '../../src/findings';
import { useHostMessages, type Host } from './useHost';

export function useFindings(host: Host) {
  const [findings, setFindings] = useState<Finding[]>([]);
  const [suppressed, setSuppressed] = useState<ReadonlySet<string>>(new Set());
  const [deepScanned, setDeepScanned] = useState(false);
  const [deepScanning, setDeepScanning] = useState(false);
  const [deepSkipped, setDeepSkipped] = useState<string[]>([]);
  const [branchTips, setBranchTips] = useState<Record<string, string>>({});

  useHostMessages((message) => {
    if (message.type === 'init') {
      setFindings([]);
      setDeepScanned(false);
      setDeepScanning(false);
    } else if (message.type === 'findings') {
      setFindings(message.findings);
      setSuppressed(new Set(message.suppressed));
      if (message.deepScanned !== undefined) setDeepScanned(message.deepScanned);
      if (message.deepSkipped !== undefined) setDeepSkipped(message.deepSkipped);
      if (message.branchTips !== undefined) setBranchTips(message.branchTips);
      if (message.deepScanning !== undefined) setDeepScanning(message.deepScanning);
    }
  });

  const runDeepScan = useCallback(() => {
    setDeepScanning(true);
    host.post({ type: 'runDeepScan' });
  }, [host]);

  const suppress = useCallback(
    (id: string) => {
      setSuppressed((previous) => new Set([...previous, id]));
      host.post({ type: 'suppressFinding', id });
    },
    [host],
  );

  const unsuppress = useCallback(
    (id: string) => {
      setSuppressed((previous) => new Set([...previous].filter((item) => item !== id)));
      host.post({ type: 'unsuppressFinding', id });
    },
    [host],
  );

  /** Notes do not count: the badge is for things worth acting on. */
  const problemCount = useMemo(
    () => findings.filter((finding) => finding.sev !== 'info' && !suppressed.has(finding.id)).length,
    [findings, suppressed],
  );

  return {
    findings,
    suppressed,
    deepScanned,
    deepScanning,
    deepSkipped,
    branchTips,
    problemCount,
    runDeepScan,
    suppress,
    unsuppress,
  };
}
