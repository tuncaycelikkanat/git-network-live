import { useState } from 'preact/hooks';
import type { Finding } from '../../src/findings';
import { CloseIcon } from './Icons';

interface FindingsPanelProps {
  findings: Finding[];
  suppressed: Set<string>;
  onClose: () => void;
  onFocusSha: (sha: string) => void;
  onSuppress: (id: string) => void;
  onUnsuppress: (id: string) => void;
}

function findPrimarySha(finding: Finding): string | null {
  for (const ev of finding.evidence) {
    if (ev.sha) return ev.sha;
  }
  const commitField = finding.untrusted.commit;
  if (typeof commitField === 'string' && commitField.length >= 7) return commitField;
  return null;
}

function formatUntrusted(finding: Finding): string | null {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(finding.untrusted)) {
    if (key === 'commit') continue;
    if (Array.isArray(val) && val.length > 0) parts.push(val.join(', '));
    else if (typeof val === 'string' && val) parts.push(val);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function FindingsPanel({
  findings,
  suppressed,
  onClose,
  onFocusSha,
  onSuppress,
  onUnsuppress,
}: FindingsPanelProps) {
  const [showMuted, setShowMuted] = useState(false);

  const active = findings.filter((f) => !suppressed.has(f.id));
  const muted = findings.filter((f) => suppressed.has(f.id));
  const effectiveShowMuted = showMuted && muted.length > 0;
  const visible = effectiveShowMuted ? muted : active;

  return (
    <aside className="drawer" role="dialog" aria-label="Findings">
      <div className="drawer-head">
        <div className="drawer-title-wrap">
          <div className="drawer-title">Findings ({active.length})</div>
          {muted.length > 0 && (
            <button type="button" className="findings-muted-toggle" onClick={() => setShowMuted((v) => !v)}>
              {effectiveShowMuted ? `Show active (${active.length})` : `Show muted (${muted.length})`}
            </button>
          )}
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close findings" title="Close (Esc)">
          <CloseIcon />
        </button>
      </div>

      <div className="drawer-section flex-grow">
        {visible.length === 0 ? (
          <div className="drawer-empty">{effectiveShowMuted ? 'No muted findings' : 'No active findings'}</div>
        ) : (
          <div className="findings-list">
            {visible.map((finding) => {
              const targetSha = findPrimarySha(finding);
              const detail = formatUntrusted(finding);
              const isMuted = suppressed.has(finding.id);

              return (
                <div key={finding.id} className={`finding-card ${finding.sev}`}>
                  <div className="finding-head">
                    <span className={`finding-sev ${finding.sev}`}>{finding.sev}</span>
                    <span className="finding-rule">{finding.rule}</span>
                    <span className="finding-conf muted">{finding.conf}</span>
                    <span className="finding-id muted">{finding.id}</span>
                  </div>
                  <div className="finding-summary">{finding.summary}</div>
                  {detail && <div className="finding-detail muted">{detail}</div>}
                  <div className="finding-fix muted">{finding.fix.hint}</div>
                  <div className="finding-actions">
                    {targetSha && (
                      <button type="button" className="btn tiny outline" onClick={() => onFocusSha(targetSha)}>
                        Focus {targetSha.slice(0, 8)}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => {
                        if (isMuted) {
                          if (muted.length <= 1) setShowMuted(false);
                          onUnsuppress(finding.id);
                        } else {
                          onSuppress(finding.id);
                        }
                      }}
                    >
                      {isMuted ? 'Restore' : 'Mute'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
