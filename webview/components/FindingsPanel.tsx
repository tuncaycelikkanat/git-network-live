import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Finding, RuleId } from '../../src/findings';
import { shortSha } from '../utils';

const CLEANUP_RULES: ReadonlySet<RuleId> = new Set(['merged-not-deleted', 'content-integrated', 'upstream-gone']);
const SEVERITY = { error: 'Error', warn: 'Warning', info: 'Info' } as const;
const ORDER = { error: 0, warn: 1, info: 2 } as const;

/** From this many findings of one rule on, they fold into one row. */
const GROUP_FROM = 4;
const GROUP_TITLES: Partial<Record<RuleId, string>> = {
  'behind-stale': 'Inactive branches far behind',
  'upstream-gone': 'Branches whose upstream is gone',
  'identity-split': 'People with several identities',
  'clock-skew': 'Commits with odd dates',
  'empty-commit': 'Empty commits',
  'noop-merge': 'Merges that change nothing',
  'case-collision': 'Paths that differ only in case',
  'secret-like-path': 'Files that may hold secrets',
  'large-blob': 'Large files',
  'conflict-forecast': 'Branches that would conflict',
};

/** Keeps the order of first appearance. A rule with mixed severities splits, so that errors stay on top. */
function groupByRule(findings: Finding[]): Finding[][] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const key = `${finding.sev}:${finding.rule}`;
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return [...groups.values()];
}

interface FindingsPanelProps {
  findings: Finding[];
  suppressed: ReadonlySet<string>;
  deepScanned: boolean;
  deepScanning: boolean;
  deepSkipped: string[];
  onRunDeepScan: () => void;
  onFocusSha: (sha: string) => void;
  onCleanup: () => void;
  /** Why branches cannot be cleaned up now. */
  cleanupDisabled?: string;
  onSuppress: (id: string) => void;
  onUnsuppress: (id: string) => void;
}

function primarySha(finding: Finding): string | null {
  const fromEvidence = finding.evidence.find((item) => item.sha)?.sha;
  if (fromEvidence) return fromEvidence;
  const commit = finding.untrusted.commit;
  return typeof commit === 'string' && commit.length >= 7 ? commit : null;
}

function detailText(finding: Finding): string {
  const hasIdentities = Array.isArray(finding.untrusted.identities) && finding.untrusted.identities.length > 0;
  return Object.entries(finding.untrusted)
    .filter(([key]) => key !== 'commit' && !(key === 'names' && hasIdentities))
    .map(([, value]) => (Array.isArray(value) ? value.join(', ') : value))
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' · ');
}

function Card({ finding, children }: { finding: Finding; children: ComponentChildren }) {
  const detail = detailText(finding);
  return (
    <li className="finding">
      <div className="finding-summary">
        <span className={`finding-sev ${finding.sev}`}>{SEVERITY[finding.sev]}</span> {finding.summary}
      </div>
      {detail && <div className="finding-detail">{detail}</div>}
      <div className="finding-fix">
        {finding.conf === 'certain' ? '' : 'Possible match. '}
        {finding.fix.hint.charAt(0).toUpperCase() + finding.fix.hint.slice(1)}
      </div>
      <div className="finding-actions">
        {children}
        <span className="finding-rule" title={`Finding ${finding.id}`}>
          {finding.rule}
        </span>
      </div>
    </li>
  );
}

export function FindingsPanel({
  findings,
  suppressed,
  deepScanned,
  deepScanning,
  deepSkipped,
  onRunDeepScan,
  onFocusSha,
  onCleanup,
  cleanupDisabled,
  onSuppress,
  onUnsuppress,
}: FindingsPanelProps) {
  const [showMuted, setShowMuted] = useState(false);
  const muted = findings.filter((finding) => suppressed.has(finding.id));
  const active = findings.filter((finding) => !suppressed.has(finding.id));
  const viewingMuted = showMuted && muted.length > 0;
  const visible = [...(viewingMuted ? muted : active)].sort((a, b) => ORDER[a.sev] - ORDER[b.sev]);
  const partial = deepScanned && deepSkipped.length > 0;

  const groups = groupByRule(visible);
  const renderCard = (finding: Finding) => {
    const sha = primarySha(finding);
    return (
      <Card key={finding.id} finding={finding}>
        {CLEANUP_RULES.has(finding.rule) && !viewingMuted && (
          <button
            type="button"
            className="btn tiny outline"
            disabled={Boolean(cleanupDisabled)}
            title={cleanupDisabled ?? 'Choose which finished branches to delete'}
            onClick={onCleanup}
          >
            Clean up branches…
          </button>
        )}
        {sha && (
          <button type="button" className="btn tiny outline" onClick={() => onFocusSha(sha)}>
            Show {shortSha(sha)}
          </button>
        )}
        <button
          type="button"
          className="btn tiny outline"
          onClick={() => (viewingMuted ? onUnsuppress : onSuppress)(finding.id)}
        >
          {viewingMuted ? 'Restore' : 'Mute'}
        </button>
      </Card>
    );
  };

  return (
    <div className="findings">
      <div className="details-actions">
        <button
          type="button"
          className="btn outline deep-scan"
          disabled={deepScanning}
          onClick={onRunDeepScan}
          title="Also looks for secrets, large files, name collisions and merge conflicts"
        >
          {deepScanning ? 'Scanning…' : deepScanned ? 'Scan again' : 'Run deep scan'}
        </button>
        {muted.length > 0 && (
          <button
            type="button"
            className="link-button findings-muted-toggle"
            onClick={() => setShowMuted(!viewingMuted)}
          >
            {viewingMuted ? `Show active (${active.length})` : `Show muted (${muted.length})`}
          </button>
        )}
      </div>
      {deepScanned && !deepScanning && (
        <div className="details-note scan-state">
          {partial ? `Deep scan was partial. Not checked: ${deepSkipped.join(', ')}` : 'Deep scan complete'}
        </div>
      )}
      {visible.length === 0 ? (
        <div className="details-note findings-empty">No problems found</div>
      ) : (
        <ul className="findings-list">
          {groups.map((group) =>
            group.length < GROUP_FROM ? (
              group.map(renderCard)
            ) : (
              <li key={`${group[0].sev}:${group[0].rule}`}>
                <details className="finding-group">
                  <summary>
                    <span className={`finding-sev ${group[0].sev}`}>{SEVERITY[group[0].sev]}</span>{' '}
                    {GROUP_TITLES[group[0].rule] ?? group[0].rule} <span className="finding-count">{group.length}</span>
                  </summary>
                  <ul className="findings-list">{group.map(renderCard)}</ul>
                </details>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
