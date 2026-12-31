import { createHash } from 'crypto';
import type { RawCommit } from './gitService';

export type Severity = 'error' | 'warn' | 'info';
export type Confidence = 'certain' | 'likely' | 'heuristic';

export type RuleId =
  | 'clock-skew'
  | 'empty-commit'
  | 'noop-merge'
  | 'identity-split'
  | 'behind-stale'
  | 'upstream-gone'
  | 'merged-not-deleted'
  | 'content-integrated'
  | 'case-collision'
  | 'secret-like-path'
  | 'secret-in-history'
  | 'secret-in-file'
  | 'merge-lost-changes'
  | 'large-blob'
  | 'conflict-forecast'
  | 'branches-conflict';

export const VALID_RULE_IDS: readonly RuleId[] = [
  'clock-skew',
  'empty-commit',
  'noop-merge',
  'identity-split',
  'behind-stale',
  'upstream-gone',
  'merged-not-deleted',
  'content-integrated',
  'case-collision',
  'secret-like-path',
  'secret-in-history',
  'secret-in-file',
  'merge-lost-changes',
  'large-blob',
  'conflict-forecast',
  'branches-conflict',
] as const;

export interface RepoProfile {
  name: 'gitflow' | 'trunk' | 'unknown';
  confidence: Confidence;
  why: string[];
}

export interface FindingEvidence {
  fact: string;
  count?: number;
  sha?: string;
  value?: string | number;
}

export interface FindingFix {
  risk: 'none' | 'local_write' | 'shared_history';
  needs_human: boolean;
  hint: string;
  argv?: string[];
}

export interface Finding {
  id: string;
  rule: RuleId;
  sev: Severity;
  conf: Confidence;
  summary: string;
  evidence: FindingEvidence[];
  untrusted: Record<string, string[] | string>;
  benign: string[];
  fix: FindingFix;
}

export interface RefSnapshot {
  name: string;
  kind: 'local' | 'remote' | 'tag';
  sha: string;
  /** Committer timestamp in ms. */
  committerDate: number;
  /** Upstream track string from %(upstream:track), e.g. "[gone]", "[behind 4]". */
  track?: string;
  ahead?: number;
  behind?: number;
}

export interface RepoSnapshot {
  repoRoot: string;
  defaultBranch: string | null;
  defaultSha?: string | null;
  branch: string | null;
  commits: RawCommit[];
  totalCommits: number;
  refs: RefSnapshot[];
  shallow: boolean;
  nowMs: number;
  fetchedAt?: string | null;
  aheadBehindSupported?: boolean;
  /** Merges that kept nothing of the other side, but of which git found that nothing is missing. */
  harmlessMerges?: ReadonlySet<string>;
  /** Merges that kept nothing of the other side, and of which git found that something is missing. */
  lossyMerges?: ReadonlySet<string>;
  /** Unmerged branch tips of which git found that all their changes arrived in another way, such as a squash merge. */
  integrated?: ReadonlyMap<string, Integration>;
  /** Branch tips that arrived nowhere and would still change something when merged, for example after a revert. */
  unfinished?: ReadonlySet<string>;
}

export interface Integration {
  into: 'default' | 'develop';
  /** The changes arrived in the other one as well. */
  inBoth?: true;
  /** Where the changes arrived, when later commits changed the same lines again. */
  commit?: string;
}

export interface FindingsOptions {
  clockSkewToleranceMs?: number;
  staleDays?: number;
  behindThreshold?: number;
  disabledRules?: RuleId[];
}

export interface SkippedRule {
  rule: string;
  why: string;
}

export interface HealthReport {
  v: 1;
  scope: {
    refs: number;
    commits: number;
    total: number;
    shallow: boolean;
    default_branch: string | null;
    fetched_at: string | null;
  };
  profile: RepoProfile;
  counts: Record<Severity, number>;
  top: Array<{ id: string; rule: RuleId; sev: Severity; conf: Confidence }>;
  skipped: SkippedRule[];
  truncated: boolean;
}

export interface FindingsPage {
  v: 1;
  items: Finding[];
  next_cursor: string | null;
  truncated: boolean;
}

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2 };
const CONFIDENCE_RANK: Record<Confidence, number> = { heuristic: 0, likely: 1, certain: 2 };
const DEFAULT_CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
const DEFAULT_STALE_DAYS = 30;
const DEFAULT_BEHIND_THRESHOLD = 20;
const MAX_GROUPED_BRANCHES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const FORMAT_AND_TAG_RE = /[\p{Cf}\u0080-\u009F\u{E0000}-\u{E007F}]/gu;

function stripAnsiEscape(value: string): string {
  let out = '';
  let i = 0;
  while (i < value.length) {
    if (value.charCodeAt(i) === 0x1b) {
      const next = value[i + 1];
      if (next === '[') {
        // CSI sequence: ESC [ ... final byte 0x40-0x7E
        i += 2;
        while (i < value.length) {
          const ch = value.charCodeAt(i++);
          if (ch >= 0x40 && ch <= 0x7e) break;
        }
        continue;
      }
      if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
        // OSC / DCS / SOS / PM / APC terminated by BEL (0x07) or ST (ESC \)
        i += 2;
        while (i < value.length) {
          const ch = value.charCodeAt(i);
          if (ch === 0x07) {
            i += 1;
            break;
          }
          if (ch === 0x1b && value[i + 1] === '\\') {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
      // Two-byte escape sequence or bare ESC
      i += next !== undefined && value.charCodeAt(i + 1) >= 0x20 && value.charCodeAt(i + 1) <= 0x7e ? 2 : 1;
      continue;
    }
    out += value[i++];
  }
  return out;
}

/**
 * Strip control chars, ANSI/OSC/C1 escape sequences, Unicode format/bidi/tag chars,
 * then truncate untrusted git strings safely to protect AI agents from prompt injection.
 */
export function sanitizeUntrusted(value: string, maxLen = 80): string {
  const withoutAnsi = stripAnsiEscape(value ?? '').replace(FORMAT_AND_TAG_RE, '');
  let cleaned = '';
  for (let i = 0; i < withoutAnsi.length; i += 1) {
    const code = withoutAnsi.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      cleaned += ' ';
    } else {
      cleaned += withoutAnsi[i];
    }
  }
  const collapsed = cleaned.replace(/\s+/g, ' ').trim();
  const chars = Array.from(collapsed);
  if (chars.length <= maxLen) return collapsed;
  return `${chars.slice(0, Math.max(0, maxLen - 1)).join('')}…`;
}

/** Paths get more room, because a shortened one cannot be opened. */
export const sanitizePath = (path: string): string => sanitizeUntrusted(path, 240);

/** How findings name a person. Commits are matched with it, so both have to use it. */
export const describeIdentity = (name: string, email: string): string =>
  sanitizeUntrusted(email ? `${name} <${email}>` : name, 100);

export function stableFindingId(rule: RuleId, keys: string[]): string {
  const normalized = JSON.stringify([...keys].sort());
  const digest = createHash('sha256').update(`${rule}:${normalized}`).digest('hex').slice(0, 12);
  return `f-${digest}`;
}

function foldForSimilarity(value: string): string {
  return value
    .trim()
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Identity comparison key that preserves digits so `dev1` and `dev2` remain distinct.
 */
function identityCompareKey(name: string): string {
  return foldForSimilarity(name).replace(/[^\p{L}\p{N}]/gu, '');
}

/** Long enough to tell people apart. Other scripts need fewer characters for a full name. */
function isTellingName(key: string): boolean {
  return key.length >= (/^[a-z0-9]*$/.test(key) ? 4 : 3) && !PLACEHOLDER_NAMES.has(key);
}

function parseNoreplyEmail(email: string): string | null {
  const match = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i.exec(email.trim());
  return match ? identityCompareKey(match[1]) : null;
}

/** Branches that stay after they were merged, whatever the default branch is. */
const LONG_LIVED_BRANCH_RE =
  /^(?:main|master|trunk|develop|development|dev|staging|stage|production|prod|preprod|qa|uat|next|stable|release|gh-pages|(?:releases?|support|maintenance)\/.+|(?:[a-z]+-)?v?\d+(?:\.(?:\d+|x))+|.+-stable)$/i;

export function isProtectedOrRelease(name: string, defaultBranch: string | null): boolean {
  if (name === defaultBranch) return true;
  return LONG_LIVED_BRANCH_RE.test(name);
}

/** Addresses that many people share, such as those of web interfaces and build servers. */
const SHARED_MAILBOX_RE = /^(?:no-?reply|root|admin|administrator|ci|build|builder|jenkins|runner|git|actions?|you)@/i;
const PLACEHOLDER_NAMES = new Set(
  'root admin administrator user username unknown test tester developer ubuntu debian docker vagrant runner jenkins github gitlab yourname'.split(
    ' ',
  ),
);

function checkClockSkew(snapshot: RepoSnapshot, bySha: Map<string, RawCommit>, toleranceMs: number): Finding[] {
  const findings: Finding[] = [];
  const isInFuture = (commit: RawCommit) => (commit.committerDate ?? 0) > snapshot.nowMs + DAY_MS;
  for (const commit of snapshot.commits) {
    if (commit.committerDate === undefined) continue;
    if (isInFuture(commit)) {
      const days = Math.round((commit.committerDate - snapshot.nowMs) / DAY_MS);
      findings.push({
        id: stableFindingId('clock-skew', [commit.sha, 'future']),
        rule: 'clock-skew',
        sev: 'info',
        conf: 'certain',
        summary: `Commit is dated ${days} ${days === 1 ? 'day' : 'days'} in the future`,
        evidence: [{ fact: 'dated_in_future', sha: commit.sha.slice(0, 8), value: `${days}d` }],
        untrusted: { commit: commit.sha.slice(0, 8), subject: sanitizeUntrusted(commit.subject) },
        benign: ['wrong clock on this computer or the one that made the commit'],
        fix: {
          risk: 'none',
          needs_human: false,
          hint: 'informational only; the commit stays at the top of date-sorted lists until then',
        },
      });
    }
    for (const parentSha of commit.parents) {
      const parent = bySha.get(parentSha);
      // Next to a parent from the future the child is the one with the right date.
      if (!parent || parent.committerDate === undefined || isInFuture(parent)) continue;
      if (commit.committerDate + toleranceMs < parent.committerDate) {
        const deltaMin = Math.round((parent.committerDate - commit.committerDate) / 60_000);
        findings.push({
          id: stableFindingId('clock-skew', [commit.sha, parent.sha]),
          rule: 'clock-skew',
          sev: 'info',
          conf: 'certain',
          summary: `Commit timestamp is ${deltaMin}m earlier than its parent`,
          evidence: [
            { fact: 'child_older_than_parent', sha: commit.sha.slice(0, 8), value: `${deltaMin}m` },
            { fact: 'parent_sha', sha: parent.sha.slice(0, 8) },
          ],
          untrusted: {
            commit: commit.sha.slice(0, 8),
            subject: sanitizeUntrusted(commit.subject),
          },
          benign: ['system clock drift', 'manual GIT_COMMITTER_DATE override'],
          fix: {
            risk: 'none',
            needs_human: false,
            hint: 'informational only; verify contributor system clock if unexpected',
          },
        });
      }
    }
  }
  return findings;
}

function checkEmptyCommits(snapshot: RepoSnapshot, bySha: Map<string, RawCommit>): Finding[] {
  const findings: Finding[] = [];
  for (const commit of snapshot.commits) {
    if (commit.parents.length !== 1 || !commit.tree) continue;
    const parent = bySha.get(commit.parents[0]);
    if (!parent?.tree) continue;
    if (commit.tree === parent.tree) {
      findings.push({
        id: stableFindingId('empty-commit', [commit.sha]),
        rule: 'empty-commit',
        sev: 'info',
        conf: 'certain',
        summary: 'Empty commit (no file changes relative to parent)',
        evidence: [{ fact: 'tree_equals_parent', sha: commit.sha.slice(0, 8) }],
        untrusted: {
          commit: commit.sha.slice(0, 8),
          subject: sanitizeUntrusted(commit.subject),
        },
        benign: ['intentional CI trigger (--allow-empty)'],
        fix: {
          risk: 'none',
          needs_human: false,
          hint: 'keep if intentional; otherwise avoid empty commits in PR history',
        },
      });
    }
  }
  return findings;
}

const MAX_MERGE_ANCESTORS = 500;

/**
 * Whether the tip of every merged branch looks like an earlier state of this one. Then most likely nothing was lost, unless
 * that state was reverted in between.
 */
function broughtNothingNew(merge: RawCommit, bySha: Map<string, RawCommit>): boolean {
  const wanted = new Set(merge.parents.slice(1).map((sha) => bySha.get(sha)?.tree));
  if (wanted.has(undefined)) return false;
  const seen = new Set<string>();
  const queue = [merge.parents[0]];
  for (let i = 0; i < queue.length && i < MAX_MERGE_ANCESTORS && wanted.size > 0; i += 1) {
    const commit = bySha.get(queue[i]);
    if (!commit || seen.has(commit.sha)) continue;
    seen.add(commit.sha);
    wanted.delete(commit.tree);
    queue.push(...commit.parents);
  }
  return wanted.size === 0;
}

/** Merges whose result is exactly their first parent. Those for which the commits alone do not explain why come first. */
export function findEmptiedMerges(snapshot: RepoSnapshot): RawCommit[] {
  const bySha = new Map(snapshot.commits.map((commit) => [commit.sha, commit]));
  const emptied = snapshot.commits.filter(
    (commit) =>
      commit.parents.length === 2 && commit.tree !== undefined && commit.tree === bySha.get(commit.parents[0])?.tree,
  );
  const explained = new Set(emptied.filter((commit) => broughtNothingNew(commit, bySha)));
  return [...emptied.filter((commit) => !explained.has(commit)), ...explained];
}

const MERGED_BRANCH_RE =
  /^Merge (?:pull request #\d+ from [\w.-]+\/|(?:remote-tracking )?branch |current )?(\S+)(?: into (\S+))?(?: \(#\d+\))?$/i;
/** The branch that one line of releases comes from: `7.x`, `v2.11` or `name-1.4.x`. */
const RELEASE_LINE_RE = /^(?:(?:[a-z]+-)?v?\d+(?:\.\d+)?\.x|v?\d+\.\d+)$/i;
const RELEASE_RE = /^(?:[a-z]+-)?v?\d+(?:\.\d+)+$/i;

/**
 * Whether the subject says that the branch of an older release was merged into newer work. Fixes for the old version are
 * often left out of the new one on purpose. A branch merged with its own copy from a remote is not that, and neither are
 * `release/1.2` or `hotfix/1.2.1`, whose changes are meant to arrive.
 */
export function isUpMerge(subject: string): boolean {
  const names = MERGED_BRANCH_RE.exec(subject)
    ?.slice(1)
    .map((name: string | undefined) => {
      return name?.replace(/^['"`]|['"`]$/g, '').replace(/^(?:origin|upstream)\//, '');
    });
  if (!names?.[0] || names[0] === names[1]) return false;
  const [source, target = ''] = names;
  return RELEASE_LINE_RE.test(source) || (RELEASE_RE.test(source) && RELEASE_LINE_RE.test(target));
}

function checkNoopMerges(snapshot: RepoSnapshot, bySha: Map<string, RawCommit>): Finding[] {
  const findings: Finding[] = [];
  for (const commit of snapshot.commits) {
    if (commit.parents.length < 2 || !commit.tree) continue;
    const firstParent = bySha.get(commit.parents[0]);
    if (!firstParent?.tree) continue;
    if (commit.tree === firstParent.tree) {
      const harmless =
        snapshot.harmlessMerges?.has(commit.sha) ||
        (!snapshot.lossyMerges?.has(commit.sha) && broughtNothingNew(commit, bySha));
      const upMerge = !harmless && isUpMerge(commit.subject);
      findings.push({
        id: stableFindingId('noop-merge', [commit.sha]),
        rule: 'noop-merge',
        sev: harmless || upMerge ? 'info' : 'warn',
        conf: 'certain',
        summary: harmless ? 'Merge brought no new changes' : 'Merge dropped every change of the merged branch',
        evidence: [
          { fact: 'merge_tree_equals_first_parent', sha: commit.sha.slice(0, 8) },
          { fact: 'parent_count', count: commit.parents.length },
        ],
        untrusted: {
          commit: commit.sha.slice(0, 8),
          subject: sanitizeUntrusted(commit.subject),
        },
        benign: ['intentional -s ours merge', 'back-merge of already-contained release'],
        fix: {
          risk: 'none',
          needs_human: !harmless,
          hint: harmless
            ? 'nothing to do; no change of the merged branch is missing, except perhaps in generated lock files'
            : upMerge
              ? 'if the older release had fixes that the newer one needs too, check that they are there'
              : 'confirm the merge was not a reversed or duplicate integration',
        },
      });
    }
  }
  return findings;
}

function checkIdentitySplits(snapshot: RepoSnapshot): Finding[] {
  // Collect raw (name, email) pairs deterministically (independent of commit order).
  const countByPair = new Map<string, { name: string; email: string; count: number }>();
  for (const commit of snapshot.commits) {
    const name = commit.authorName.trim();
    const email = commit.authorEmail.trim().toLowerCase();
    const key = `${name}\0${email}`;
    const existing = countByPair.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      countByPair.set(key, { name, email, count: 1 });
    }
  }

  const pairs = Array.from(countByPair.values()).sort(
    (a, b) => a.email.localeCompare(b.email) || a.name.localeCompare(b.name),
  );
  if (pairs.length < 2) return [];

  // Union-find over raw identities that share either:
  // 1) exact email (different display name), or
  // 2) exact folded alphanumeric name WITH digits preserved (different email), or
  // 3) GitHub noreply username matching folded alphanumeric name.
  const parent = pairs.map((_, idx) => idx);
  const find = (x: number): number => {
    let curr = x;
    while (parent[curr] !== curr) {
      parent[curr] = parent[parent[curr]];
      curr = parent[curr];
    }
    return curr;
  };

  const reasonsByRoot = new Map<number, Set<string>>();
  const unionWithReason = (a: number, b: number, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
      const merged = reasonsByRoot.get(ra) ?? new Set<string>();
      const moved = reasonsByRoot.get(rb);
      if (moved) {
        for (const r of moved) merged.add(r);
        reasonsByRoot.delete(rb);
      }
      merged.add(reason);
      reasonsByRoot.set(ra, merged);
    } else {
      const set = reasonsByRoot.get(ra) ?? new Set<string>();
      set.add(reason);
      reasonsByRoot.set(ra, set);
    }
  };

  // O(P) bucket-indexed union-find across email, folded alphanumeric name, and GitHub noreply handle.
  const firstByEmail = new Map<string, number>();
  const firstByNameKey = new Map<string, number>();
  const firstByNoreply = new Map<string, number>();

  for (let i = 0; i < pairs.length; i += 1) {
    const p = pairs[i];
    if (p.email && !SHARED_MAILBOX_RE.test(p.email)) {
      const prev = firstByEmail.get(p.email);
      if (prev !== undefined) unionWithReason(prev, i, 'same_email');
      else firstByEmail.set(p.email, i);
    }
    const nameKey = identityCompareKey(p.name);
    if (isTellingName(nameKey)) {
      const prev = firstByNameKey.get(nameKey);
      if (prev !== undefined) unionWithReason(prev, i, 'similar_name');
      else firstByNameKey.set(nameKey, i);
    }
    const noreply = parseNoreplyEmail(p.email);
    if (noreply && noreply.length >= 2) {
      const prev = firstByNoreply.get(noreply);
      if (prev !== undefined) unionWithReason(prev, i, 'noreply_match');
      else firstByNoreply.set(noreply, i);
    }
  }

  // Link noreply handles to matching folded display names in O(P).
  for (const [handle, idx] of firstByNoreply) {
    const nameMatch = firstByNameKey.get(handle);
    if (nameMatch !== undefined && nameMatch !== idx) {
      unionWithReason(nameMatch, idx, 'noreply_match');
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < pairs.length; i += 1) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(i);
    groups.set(root, list);
  }

  const findings: Finding[] = [];
  for (const [root, indices] of groups) {
    if (indices.length < 2) continue;
    const totalCommits = indices.reduce((sum, idx) => sum + pairs[idx].count, 0);
    const idKeys = indices.map((idx) => `${pairs[idx].name}<${pairs[idx].email}>`);
    const groupReasons = reasonsByRoot.get(root) ?? new Set<string>(['similar_name']);
    const evidence: FindingEvidence[] = Array.from(groupReasons)
      .sort()
      .map((fact) => ({ fact, count: totalCommits }));
    const names = Array.from(new Set(indices.map((idx) => sanitizeUntrusted(pairs[idx].name))))
      .sort()
      .slice(0, 8);
    const identities = Array.from(new Set(indices.map((idx) => describeIdentity(pairs[idx].name, pairs[idx].email))))
      .sort()
      .slice(0, 8);

    findings.push({
      id: stableFindingId('identity-split', idKeys),
      rule: 'identity-split',
      sev: 'info',
      conf: 'likely',
      summary: `${indices.length} git identities look like one author (${totalCommits} commits)`,
      evidence,
      untrusted: { names, identities },
      benign: ['two different people with the same name'],
      fix: {
        risk: 'local_write',
        needs_human: true,
        hint: 'add .mailmap entry to unify contributor identity',
      },
    });
  }
  return findings;
}

function checkRefHealth(
  snapshot: RepoSnapshot,
  staleDays: number,
  behindThreshold: number,
  disabled: Set<RuleId>,
  integratedBranches: Set<string>,
): Finding[] {
  const findings: Finding[] = [];
  const staleMs = staleDays * DAY_MS;
  const checkGone = !disabled.has('upstream-gone');
  const checkStale = !disabled.has('behind-stale');

  for (const ref of snapshot.refs) {
    if (ref.kind !== 'local') continue;

    if (checkGone && ref.track && ref.track.includes('gone')) {
      findings.push({
        id: stableFindingId('upstream-gone', [ref.name, ref.sha]),
        rule: 'upstream-gone',
        sev: 'warn',
        conf: 'certain',
        summary: 'Local branch tracks a deleted remote upstream',
        evidence: [{ fact: 'upstream_gone', sha: ref.sha.slice(0, 8) }],
        untrusted: { branch: sanitizeUntrusted(ref.name) },
        benign: ['PR merged and remote branch deleted'],
        fix: {
          risk: 'local_write',
          needs_human: true,
          hint: 'review branch status before removing locally',
        },
      });
    }

    if (!checkStale || isProtectedOrRelease(ref.name, snapshot.defaultBranch)) continue;
    // Skip redundant behind-stale noise on branches already merged/integrated into default.
    if (ref.ahead === 0 || integratedBranches.has(ref.name)) continue;

    const hasValidDate = Number.isFinite(ref.committerDate) && ref.committerDate > 0;
    const ageDays = hasValidDate ? Math.floor((snapshot.nowMs - ref.committerDate) / DAY_MS) : 0;
    const isStale = hasValidDate && snapshot.nowMs - ref.committerDate >= staleMs;
    const isBehind = ref.behind !== undefined && ref.behind >= behindThreshold;

    if (isStale || isBehind) {
      const evidence: FindingEvidence[] = [];
      if (isBehind) evidence.push({ fact: 'behind_default', count: ref.behind });
      if (ref.ahead !== undefined && ref.ahead > 0) evidence.push({ fact: 'ahead_default', count: ref.ahead });
      if (isStale) evidence.push({ fact: 'age_days', count: ageDays });
      const defaultLabel = snapshot.defaultBranch ? sanitizeUntrusted(snapshot.defaultBranch, 40) : 'default';

      findings.push({
        id: stableFindingId('behind-stale', [ref.name, ref.sha]),
        rule: 'behind-stale',
        sev: isBehind && isStale ? 'warn' : 'info',
        conf: 'certain',
        summary:
          isBehind && isStale
            ? `Branch is ${ref.behind} commits behind and inactive for ${ageDays}d`
            : isBehind
              ? `Branch is ${ref.behind} commits behind ${defaultLabel}`
              : `Branch has had no commits for ${ageDays} days`,
        evidence,
        untrusted: { branch: sanitizeUntrusted(ref.name) },
        benign: ['long-lived experiment or archived topic branch'],
        fix: {
          risk: 'none',
          needs_human: true,
          hint: 'rebase/update if active, or archive if completed',
        },
      });
    }
  }
  return findings;
}

export function developRef(snapshot: RepoSnapshot): RefSnapshot | undefined {
  if (snapshot.defaultBranch === 'develop') return undefined;
  return (
    snapshot.refs.find((r) => r.kind === 'local' && r.name === 'develop') ??
    snapshot.refs.find((r) => r.kind === 'remote' && r.name === 'origin/develop')
  );
}

/** Where finished branches end up, in words. */
export function integrationTarget(snapshot: RepoSnapshot): string {
  return sanitizeUntrusted(snapshot.defaultBranch ?? '', 40) + (developRef(snapshot) ? ' or develop' : '');
}

function checkBranchIntegration(
  snapshot: RepoSnapshot,
  bySha: Map<string, RawCommit>,
): { findings: Finding[]; skipped: SkippedRule[]; reasons: Map<string, FinishedReason> } {
  const reasons = new Map<string, FinishedReason>();
  if (!snapshot.defaultBranch) return { findings: [], skipped: [], reasons };
  const defaultRef =
    snapshot.refs.find((r) => r.kind === 'local' && r.name === snapshot.defaultBranch) ??
    snapshot.refs.find((r) => r.kind === 'remote' && r.name === `origin/${snapshot.defaultBranch}`);
  const defaultSha = snapshot.defaultSha ?? defaultRef?.sha ?? null;
  if (!defaultSha) return { findings: [], skipped: [], reasons };
  if (!bySha.has(defaultSha)) {
    return {
      findings: [],
      skipped: [
        { rule: 'merged-not-deleted', why: 'default_outside_window' },
        { rule: 'content-integrated', why: 'default_outside_window' },
      ],
      reasons,
    };
  }

  // Iterative BFS from default branch tip to collect reachable SHAs and their trees (O(V+E)).
  const reachable = new Set<string>();
  const defaultTrees = new Set<string>();
  // In gitflow finished work lands on develop long before it reaches the default branch.
  const develop = developRef(snapshot);
  /** What develop has and the default branch does not. */
  const onlyOnDevelop = new Set<string>();
  const collect = (tip: string, isNew: (value: string) => void) => {
    const queue = [tip];
    while (queue.length > 0) {
      const sha = queue.pop()!;
      if (reachable.has(sha)) continue;
      reachable.add(sha);
      isNew(sha);
      const c = bySha.get(sha);
      if (!c) continue;
      if (c.tree && !defaultTrees.has(c.tree)) {
        defaultTrees.add(c.tree);
        isNew(c.tree);
      }
      queue.push(...c.parents);
    }
  };
  collect(defaultSha, () => undefined);
  if (develop) collect(develop.sha, (value) => onlyOnDevelop.add(value));

  const target = integrationTarget(snapshot);
  const findings: Finding[] = [];
  for (const ref of snapshot.refs) {
    if (ref.kind !== 'local') continue;
    if (isProtectedOrRelease(ref.name, snapshot.defaultBranch)) continue;

    // Freshly checked-out active branch sitting at the exact default tip is work-in-progress, not stale.
    if (ref.name === snapshot.branch && (ref.sha === defaultSha || ref.sha === develop?.sha)) continue;

    if (reachable.has(ref.sha) || ref.ahead === 0) {
      reasons.set(ref.name, 'merged');
      findings.push({
        id: stableFindingId('merged-not-deleted', [ref.name, ref.sha]),
        rule: 'merged-not-deleted',
        sev: 'info',
        conf: 'certain',
        summary: `Local branch is already merged into ${target}`,
        evidence: [
          {
            fact: onlyOnDevelop.has(ref.sha) ? 'ancestor_of_develop' : 'ancestor_of_default',
            sha: ref.sha.slice(0, 8),
          },
        ],
        untrusted: { branch: sanitizeUntrusted(ref.name) },
        benign: ['kept intentionally for reference or ongoing work'],
        fix: {
          risk: 'local_write',
          needs_human: true,
          hint: 'verify before deleting the local branch',
        },
      });
      continue;
    }

    const integration = snapshot.integrated?.get(ref.sha);
    if (integration) {
      reasons.set(ref.name, integration.commit ? 'arrived' : 'integrated');
      const evidence: FindingEvidence[] = [
        { fact: `merge_into_${integration.into}_changes_nothing`, sha: ref.sha.slice(0, 8) },
      ];
      if (integration.commit) evidence[0] = { fact: 'changes_arrived_in', sha: integration.commit.slice(0, 8) };
      findings.push({
        id: stableFindingId('content-integrated', [ref.name, ref.sha]),
        rule: 'content-integrated',
        sev: 'info',
        conf: integration.commit ? 'likely' : 'certain',
        summary: integration.commit
          ? `Branch content arrived on ${target}, which changed the same lines again later`
          : `Branch content is already on ${target}`,
        evidence,
        untrusted: { branch: sanitizeUntrusted(ref.name) },
        benign: ['squash-merged or rebased into default branch'],
        fix: {
          risk: 'local_write',
          needs_human: true,
          hint: 'confirm squash merge completed before removing the branch',
        },
      });
      continue;
    }

    const tipCommit = bySha.get(ref.sha);
    if (tipCommit?.tree && defaultTrees.has(tipCommit.tree) && !snapshot.unfinished?.has(ref.sha)) {
      // Guard against empty or self-reverted branches whose tree still matches their branch point on default.
      let mergeBaseTree: string | undefined;
      let cursor: RawCommit | undefined = tipCommit;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor.sha)) {
        seen.add(cursor.sha);
        if (reachable.has(cursor.sha)) {
          mergeBaseTree = cursor.tree;
          break;
        }
        cursor = cursor.parents[0] ? bySha.get(cursor.parents[0]) : undefined;
      }
      if (mergeBaseTree && tipCommit.tree === mergeBaseTree) continue;
      // An older state of the target says nothing about what became of the changes.
      const isCurrent = [defaultSha, develop?.sha].some((sha) => sha && bySha.get(sha)?.tree === tipCommit.tree);
      reasons.set(ref.name, isCurrent ? 'integrated' : 'arrived');

      findings.push({
        id: stableFindingId('content-integrated', [ref.name, ref.sha]),
        rule: 'content-integrated',
        sev: 'info',
        conf: 'certain',
        summary: `Branch content is already on ${target}`,
        evidence: [
          {
            fact: onlyOnDevelop.has(tipCommit.tree) ? 'tree_in_develop_history' : 'tree_in_default_history',
            sha: ref.sha.slice(0, 8),
          },
        ],
        untrusted: { branch: sanitizeUntrusted(ref.name) },
        benign: ['squash-merged or rebased into default branch'],
        fix: {
          risk: 'local_write',
          needs_human: true,
          hint: 'confirm squash merge completed before removing the branch',
        },
      });
    }
  }
  return {
    findings: [
      ...groupBranchFindings(
        findings.filter((f) => f.rule === 'merged-not-deleted'),
        (n) => `${n} local branches are already merged into ${target}`,
        'review the list before deleting any',
      ),
      ...groupBranchFindings(
        findings.filter((f) => f.rule === 'content-integrated'),
        (n) => `${n} local branches match content already on ${target}`,
        'confirm each squash merge completed before removing the branches',
      ),
    ],
    skipped: [],
    reasons,
  };
}

/** `arrived`: the changes were on the target once, but it is not certain that they still are. */
type FinishedReason = 'merged' | 'integrated' | 'arrived';

export interface CleanupCandidate {
  name: string;
  sha: string;
  reason: FinishedReason | 'gone';
}

/** Local branches that are probably finished. Never the current, default or a protected branch. */
export function findCleanupCandidates(snapshot: RepoSnapshot): CleanupCandidate[] {
  const bySha = new Map(snapshot.commits.map((commit) => [commit.sha, commit]));
  const { reasons } = snapshot.shallow
    ? { reasons: new Map<string, FinishedReason>() }
    : checkBranchIntegration(snapshot, bySha);
  const candidates: CleanupCandidate[] = [];
  for (const ref of snapshot.refs) {
    if (ref.kind !== 'local' || ref.name === snapshot.branch) continue;
    if (isProtectedOrRelease(ref.name, snapshot.defaultBranch)) continue;
    const reason = reasons.get(ref.name) ?? (ref.track === '[gone]' ? 'gone' : null);
    if (reason) candidates.push({ name: ref.name, sha: ref.sha, reason });
  }
  const order = { merged: 0, integrated: 1, arrived: 2, gone: 3 };
  return candidates.sort((a, b) => order[a.reason] - order[b.reason] || a.name.localeCompare(b.name));
}

/** One housekeeping entry instead of a card per branch; the ID is constant so muting it lasts as the list changes. */
function groupBranchFindings(items: Finding[], summary: (count: number) => string, hint: string): Finding[] {
  if (items.length < 2) return items;
  const names = items.map((f) => String(f.untrusted.branch)).sort();
  const shown = names.slice(0, MAX_GROUPED_BRANCHES);
  const evidence: FindingEvidence[] = [{ fact: 'branch_count', count: names.length }];
  if (names.length > shown.length) evidence.push({ fact: 'branches_not_listed', count: names.length - shown.length });
  return [
    {
      ...items[0],
      id: stableFindingId(items[0].rule, ['grouped']),
      summary: summary(names.length),
      evidence,
      untrusted: { branches: shown },
      fix: { ...items[0].fix, hint },
    },
  ];
}

export function detectProfile(snapshot: RepoSnapshot): RepoProfile {
  const localRefs = snapshot.refs.filter((r) => r.kind === 'local');
  const hasMain =
    localRefs.some((r) => r.name === 'main' || r.name === 'master') ||
    snapshot.refs.some((r) => r.kind === 'remote' && (r.name === 'origin/main' || r.name === 'origin/master'));
  const developCandidates = snapshot.refs.filter(
    (r) => (r.kind === 'local' && r.name === 'develop') || (r.kind === 'remote' && r.name === 'origin/develop'),
  );
  const developRef = developCandidates.sort((a, b) => b.committerDate - a.committerDate)[0];

  const ninetyDaysMs = 90 * DAY_MS;
  const developActive =
    developRef !== undefined &&
    developRef.committerDate > 0 &&
    snapshot.nowMs - developRef.committerDate <= ninetyDaysMs;

  if (hasMain && developActive) {
    const why = ['main/master present', 'develop active within 90d'];
    if (localRefs.some((r) => r.name.startsWith('release/') || r.name.startsWith('hotfix/'))) {
      why.push('release/hotfix branches present');
    }
    return { name: 'gitflow', confidence: 'likely', why };
  }

  if (snapshot.defaultBranch && snapshot.commits.length > 0) {
    const why = [`default branch ${sanitizeUntrusted(snapshot.defaultBranch, 40)} present`];
    if (!developRef) why.push('no develop branch');
    else if (!hasMain) why.push('no main/master branch');
    else why.push('develop inactive >90d');
    return { name: 'trunk', confidence: 'likely', why };
  }

  return { name: 'unknown', confidence: 'heuristic', why: ['insufficient branch/history signal'] };
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_RANK[b.sev] - SEVERITY_RANK[a.sev] ||
      CONFIDENCE_RANK[b.conf] - CONFIDENCE_RANK[a.conf] ||
      a.rule.localeCompare(b.rule) ||
      a.id.localeCompare(b.id),
  );
}

export function analyzeSnapshot(
  snapshot: RepoSnapshot,
  options: FindingsOptions = {},
): { findings: Finding[]; skipped: SkippedRule[] } {
  const disabled = new Set<RuleId>(options.disabledRules ?? []);
  const bySha = new Map<string, RawCommit>(snapshot.commits.map((c) => [c.sha, c]));
  const skipped: SkippedRule[] = [];
  const findings: Finding[] = [];

  if (snapshot.shallow) {
    skipped.push({ rule: 'clock-skew', why: 'shallow_clone' });
    skipped.push({ rule: 'empty-commit', why: 'shallow_clone' });
    skipped.push({ rule: 'noop-merge', why: 'shallow_clone' });
  } else {
    if (!disabled.has('clock-skew')) {
      findings.push(
        ...checkClockSkew(snapshot, bySha, options.clockSkewToleranceMs ?? DEFAULT_CLOCK_SKEW_TOLERANCE_MS),
      );
    }
    if (!disabled.has('empty-commit')) {
      findings.push(...checkEmptyCommits(snapshot, bySha));
    }
    if (!disabled.has('noop-merge')) {
      findings.push(...checkNoopMerges(snapshot, bySha));
    }
  }

  if (!disabled.has('identity-split')) {
    findings.push(...checkIdentitySplits(snapshot));
  }

  let integratedBranches = new Set<string>();
  if (snapshot.shallow) {
    if (!disabled.has('merged-not-deleted')) skipped.push({ rule: 'merged-not-deleted', why: 'shallow_clone' });
    if (!disabled.has('content-integrated')) skipped.push({ rule: 'content-integrated', why: 'shallow_clone' });
  } else if (
    !disabled.has('merged-not-deleted') ||
    !disabled.has('content-integrated') ||
    !disabled.has('behind-stale')
  ) {
    const integration = checkBranchIntegration(snapshot, bySha);
    integratedBranches = new Set(integration.reasons.keys());
    for (const f of integration.findings) {
      if (!disabled.has(f.rule)) findings.push(f);
    }
    for (const s of integration.skipped) {
      if (!disabled.has(s.rule as RuleId)) skipped.push(s);
    }
  }

  if (snapshot.aheadBehindSupported === false && !disabled.has('behind-stale')) {
    skipped.push({ rule: 'behind-stale:ahead-behind', why: 'git_version_lt_2_41' });
  }
  if (!disabled.has('behind-stale') || !disabled.has('upstream-gone')) {
    findings.push(
      ...checkRefHealth(
        snapshot,
        options.staleDays ?? DEFAULT_STALE_DAYS,
        options.behindThreshold ?? DEFAULT_BEHIND_THRESHOLD,
        disabled,
        integratedBranches,
      ),
    );
  }

  return { findings: sortFindings(findings), skipped };
}

export function buildHealthReport(snapshot: RepoSnapshot, findings: Finding[], skipped: SkippedRule[]): HealthReport {
  const counts: Record<Severity, number> = { error: 0, warn: 0, info: 0 };
  for (const f of findings) counts[f.sev] += 1;
  const sorted = sortFindings(findings);
  return {
    v: 1,
    scope: {
      refs: snapshot.refs.length,
      commits: snapshot.commits.length,
      total: snapshot.totalCommits,
      shallow: snapshot.shallow,
      default_branch: snapshot.defaultBranch ? sanitizeUntrusted(snapshot.defaultBranch, 80) : null,
      fetched_at: snapshot.fetchedAt ?? null,
    },
    profile: detectProfile(snapshot),
    counts,
    top: sorted.slice(0, 5).map((f) => ({ id: f.id, rule: f.rule, sev: f.sev, conf: f.conf })),
    skipped,
    truncated: snapshot.commits.length < snapshot.totalCommits,
  };
}

export function paginateFindings(
  findings: Finding[],
  options: { minSeverity?: Severity; rule?: string; limit?: number; cursor?: string } = {},
): FindingsPage {
  const minRank = options.minSeverity ? SEVERITY_RANK[options.minSeverity] : 0;
  const filtered = sortFindings(findings).filter((f) => {
    if (SEVERITY_RANK[f.sev] < minRank) return false;
    if (options.rule && f.rule !== options.rule) return false;
    return true;
  });

  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  let offset = 0;
  if (options.cursor) {
    const parsed = Number.parseInt(options.cursor, 10);
    if (Number.isFinite(parsed) && parsed > 0) offset = parsed;
  }

  const items = filtered.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  const hasMore = nextOffset < filtered.length;
  return {
    v: 1,
    items,
    next_cursor: hasMore ? String(nextOffset) : null,
    truncated: hasMore,
  };
}

export function meetsSeverity(findings: Finding[], threshold: Severity): boolean {
  const minRank = SEVERITY_RANK[threshold];
  return findings.some((f) => SEVERITY_RANK[f.sev] >= minRank);
}
