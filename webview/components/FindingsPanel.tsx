import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Finding, RuleId } from '../../src/findings';
import { shortSha } from '../utils';
import { FileIcon, GitBranchIcon } from './Icons';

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
  'noop-merge': 'Merges that changed nothing',
  'case-collision': 'Paths that differ only in case',
  'secret-like-path': 'Files that may hold secrets',
  'secret-in-history': 'Possible secrets in the history',
  'secret-in-file': 'Keys inside files',
  'merge-lost-changes': 'Merges that lost changes',
  'large-blob': 'Large files',
  'conflict-forecast': 'Branches that would conflict',
  'branches-conflict': 'Open branches that conflict with each other',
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
  /** Commits that the named branches point to. */
  branchTips: Record<string, string>;
  onFocusSha: (sha: string) => void;
  onOpenFile: (file: FoundFile) => void;
  onShowIdentities: (identities: string[]) => void;
  onCleanup: () => void;
  /** Why branches cannot be cleaned up now. */
  cleanupDisabled?: string;
  onSuppress: (id: string) => void;
  onUnsuppress: (id: string) => void;
}

/** Their evidence names a file object, which is not a place in the graph. */
const FILE_RULES: ReadonlySet<RuleId> = new Set(['secret-like-path', 'secret-in-file', 'large-blob', 'case-collision']);

function primarySha(finding: Finding): string | null {
  // A branch has its own way to its commit.
  if (FILE_RULES.has(finding.rule) || finding.untrusted.branch || finding.untrusted.branches) return null;
  const fromEvidence = finding.evidence.find((item) => item.sha)?.sha;
  if (fromEvidence) return fromEvidence;
  const commit = finding.untrusted.commit;
  return typeof commit === 'string' && commit.length >= 7 ? commit : null;
}

/** Values that are listed one by one, each with a way to see it. */
const LISTED = new Set(['branch', 'branches', 'conflicts_with', 'path', 'paths', 'files']);
const listOf = (value: string | string[] | undefined): string[] => (value === undefined ? [] : [value].flat());

function detailText(finding: Finding): string {
  const hasIdentities = listOf(finding.untrusted.identities).length > 0;
  return Object.entries(finding.untrusted)
    .filter(([key]) => key !== 'commit' && !LISTED.has(key) && !(key === 'names' && hasIdentities))
    .map(([, value]) => listOf(value).join(', '))
    .filter((value) => value.length > 0)
    .join(' · ');
}

export interface FoundFile {
  path: string;
  line?: number;
  sha?: string;
}

/** Buttons for commits that play a part of their own. */
const COMMIT_LABELS: Record<string, string> = {
  added_in: 'Show where it was added',
  removed_in: 'Show where it was removed',
  changes_arrived_in: 'Show where it was merged',
  parent_sha: 'Show parent',
};

interface TargetsProps {
  finding: Finding;
  branchTips: Record<string, string>;
  onFocusSha: (sha: string) => void;
  onOpenFile: (file: FoundFile) => void;
}

/** The branches and files of a finding. Each opens where it is. */
function Targets({ finding, branchTips, onFocusSha, onOpenFile }: TargetsProps) {
  const { untrusted, evidence, rule } = finding;
  const [first] = evidence;
  const ownTip = first?.sha && !(first.fact in COMMIT_LABELS) ? first.sha : undefined;
  const tipOf = (name: string) =>
    Object.hasOwn(branchTips, name) ? branchTips[name] : name === untrusted.branch ? ownTip : undefined;
  const row = (key: string, icon: ComponentChildren, name: string, verb: string, run?: () => void) => (
    <li key={key}>
      {run ? (
        <button type="button" className="finding-target" title={`${verb} ${name}`} onClick={run}>
          {icon}
          <span>{name}</span>
          <b>{verb}</b>
        </button>
      ) : (
        <span className="finding-target">
          {icon}
          <span>{name}</span>
        </span>
      )}
    </li>
  );
  const branch = (name: string) => {
    const tip = tipOf(name);
    return row(`branch:${name}`, <GitBranchIcon size={12} />, name, 'Show', tip ? () => onFocusSha(tip) : undefined);
  };
  // Only commits can say in which version to look; other findings name an object, and mean the default branch.
  const sha = FILE_RULES.has(rule) ? undefined : (first?.sha ?? undefined);
  const line = rule === 'secret-in-file' ? first?.count : undefined;
  const file = (path: string) =>
    row(
      `file:${path}`,
      <FileIcon size={12} />,
      path,
      'Open',
      // A shortened path leads nowhere.
      path.endsWith('…') ? undefined : () => onOpenFile({ path, ...(line ? { line } : {}), ...(sha ? { sha } : {}) }),
    );
  const branches = [...listOf(untrusted.branch), ...listOf(untrusted.branches)];
  const others = listOf(untrusted.conflicts_with);
  const files = [...listOf(untrusted.path), ...listOf(untrusted.paths), ...listOf(untrusted.files)];
  const unlisted = evidence.find((item) => item.fact === 'branches_not_listed')?.count;
  return (
    <>
      {branches.length > 0 && (
        <ul className="finding-targets">
          {branches.map(branch)}
          {unlisted && <li className="finding-note">and {unlisted} more</li>}
        </ul>
      )}
      {others.length > 0 && (
        <>
          <div className="finding-note">Conflicts with</div>
          <ul className="finding-targets">{others.map(branch)}</ul>
        </>
      )}
      {files.length > 0 && (
        <>
          {branches.length > 0 && <div className="finding-note">In these files</div>}
          <ul className="finding-targets">{files.map(file)}</ul>
        </>
      )}
    </>
  );
}

const SCAN_NAMES: Record<string, string> = {
  'conflict-forecast': 'conflicts with the target branch',
  'branches-conflict': 'conflicts between open branches',
  'secret-in-history': 'secrets in the history',
  'secret-in-file': 'keys inside files',
  'merge-lost-changes': 'merges that lost changes',
  'large-blob': 'large files',
  'tree-scan': 'file names and sizes',
  'deep-scan': 'everything',
};
const LIMITS: Record<string, (count: string) => string> = {
  'conflict-forecast': (count) => `the ${count} newest branches were checked for conflicts with the target branch`,
  'branches-conflict': (count) => `the ${count} newest branches were compared with each other`,
  'secret-in-history': (count) => `the ${count} most serious possible secrets in the history are listed`,
  'secret-in-file': (count) => `${count} files that may hold keys were read`,
  'merge-lost-changes': (count) => `the ${count} newest merges were repeated`,
};
const REASONS: Array<[RegExp, string]> = [
  [/^shallow_clone$/, 'this is a shallow clone'],
  [/^no_default_branch$/, 'the default branch is unknown'],
  [/^out_of_time_(\d+)_not_checked$/, 'ran out of time, $1 not checked'],
  [/^could_not_repeat_(\d+)$/, '$1 could not be repeated'],
  [/^could_not_read_(\d+)$/, '$1 could not be read'],
  [/^missing_objects_(\d+)$/, '$1 not downloaded in this partial clone'],
];

/** What a deep scan left out, in words. A limit is not a failure, so it does not read like one. */
export function describeSkipped(skipped: string[]): string {
  const limits: string[] = [];
  const gaps: string[] = [];
  for (const item of skipped) {
    const [, rule, why = ''] = /^([\w-]+)(?::overflow)?(?:: (.*))?$/.exec(item) ?? [];
    const cap = /^capped_at_(\d+)$/.exec(why)?.[1];
    if (rule && cap && LIMITS[rule]) limits.push(`Only ${LIMITS[rule](cap)}.`);
    else {
      const known = REASONS.find(([pattern]) => pattern.test(why));
      const reason = known ? why.replace(...known) : why.replaceAll('_', ' ');
      gaps.push(`${rule ? (SCAN_NAMES[rule] ?? rule) : item}${reason ? ` (${reason})` : ''}`);
    }
  }
  return [
    gaps.length > 0 ? `Deep scan was partial. Not fully checked: ${gaps.join(', ')}.` : 'Deep scan complete.',
    ...limits,
  ].join(' ');
}

function Card({ children, ...targets }: TargetsProps & { children: ComponentChildren }) {
  const { finding } = targets;
  const detail = detailText(finding);
  return (
    <li className="finding">
      <div className="finding-summary">
        <span className={`finding-sev ${finding.sev}`}>{SEVERITY[finding.sev]}</span> {finding.summary}
      </div>
      {detail && <div className="finding-detail">{detail}</div>}
      <Targets {...targets} />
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
  branchTips,
  onFocusSha,
  onOpenFile,
  onShowIdentities,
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

  const groups = groupByRule(visible);
  const renderCard = (finding: Finding) => {
    const roles = finding.evidence.filter((item) => item.sha && Object.hasOwn(COMMIT_LABELS, item.fact));
    const sha = roles[0] === finding.evidence[0] && roles.length > 0 ? null : primarySha(finding);
    const identities = listOf(finding.untrusted.identities);
    return (
      <Card key={finding.id} finding={finding} branchTips={branchTips} onFocusSha={onFocusSha} onOpenFile={onOpenFile}>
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
        {roles.map((item) => (
          <button
            key={item.fact}
            type="button"
            className="btn tiny outline"
            title={shortSha(item.sha!)}
            onClick={() => onFocusSha(item.sha!)}
          >
            {COMMIT_LABELS[item.fact]}
          </button>
        ))}
        {identities.length > 0 && (
          <button type="button" className="btn tiny outline" onClick={() => onShowIdentities(identities)}>
            Show their commits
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
          title="Also looks for secrets in names, files and old commits, merges that lost changes, large files, name collisions and conflicts"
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
      {deepScanned && !deepScanning && <div className="details-note scan-state">{describeSkipped(deepSkipped)}</div>}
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
