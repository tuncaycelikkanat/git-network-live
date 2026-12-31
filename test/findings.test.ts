import { describe, expect, it } from 'vitest';
import type { RawCommit } from '../src/gitService';
import {
  analyzeSnapshot,
  buildHealthReport,
  detectProfile,
  findCleanupCandidates,
  meetsSeverity,
  paginateFindings,
  sanitizeUntrusted,
  stableFindingId,
  type RepoSnapshot,
} from '../src/findings';

const BASE_TIME = Date.UTC(2026, 5, 1, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

const commit = (overrides: Partial<RawCommit> & { sha: string }): RawCommit => ({
  parents: [],
  authorName: 'Alice Doe',
  authorEmail: 'alice@example.com',
  date: BASE_TIME,
  committerDate: BASE_TIME,
  tree: '1'.repeat(40),
  subject: 'feat: work',
  message: 'feat: work',
  refs: [],
  ...overrides,
});

const snapshot = (overrides: Partial<RepoSnapshot> = {}): RepoSnapshot => ({
  repoRoot: '/tmp/repo',
  defaultBranch: 'main',
  branch: 'main',
  commits: [],
  totalCommits: 0,
  refs: [],
  shallow: false,
  nowMs: BASE_TIME + 10 * DAY_MS,
  fetchedAt: null,
  aheadBehindSupported: true,
  ...overrides,
});

describe('sanitizeUntrusted and stableFindingId', () => {
  it('strips ANSI, control, bidi, zero-width characters and truncates at maxLen', () => {
    const nasty = 'feat\x1b[31m:\x1b[0m \u202Eevil\u200B\n\tline\uFEFF' + 'x'.repeat(120);
    const cleaned = sanitizeUntrusted(nasty, 40);
    expect(cleaned).not.toMatch(/[\u200B-\u200F\u202A-\u202E\uFEFF]/);
    expect(Array.from(cleaned).every((ch) => ch.charCodeAt(0) >= 0x20)).toBe(true);
    expect(cleaned).not.toContain('[31m');
    expect(cleaned.length).toBeLessThanOrEqual(40);
    expect(cleaned.endsWith('…')).toBe(true);
  });

  it('produces deterministic IDs independent of input key order', () => {
    expect(stableFindingId('clock-skew', ['bbb', 'aaa'])).toBe(stableFindingId('clock-skew', ['aaa', 'bbb']));
    expect(stableFindingId('clock-skew', ['aaa'])).not.toBe(stableFindingId('empty-commit', ['aaa']));
  });
});

describe('findings rules', () => {
  it('detects clock-skew using committerDate with 5-minute tolerance (ignoring old authorDate)', () => {
    const parent = commit({ sha: 'a'.repeat(40), committerDate: BASE_TIME + 60 * 60 * 1000, date: BASE_TIME });
    // Rebased commit: old authorDate, valid committerDate -> NOT clock skew
    const rebased = commit({
      sha: 'b'.repeat(40),
      parents: [parent.sha],
      date: BASE_TIME - 10 * DAY_MS,
      committerDate: BASE_TIME + 61 * 60 * 1000,
    });
    // Within 5m tolerance -> NOT clock skew
    const slight = commit({
      sha: 'c'.repeat(40),
      parents: [parent.sha],
      committerDate: BASE_TIME + 57 * 60 * 1000,
    });
    // Earlier than parent by 30m -> clock-skew finding
    const skewed = commit({
      sha: 'd'.repeat(40),
      parents: [parent.sha],
      committerDate: BASE_TIME + 30 * 60 * 1000,
    });

    const { findings } = analyzeSnapshot(snapshot({ commits: [parent, rebased, slight, skewed], totalCommits: 4 }));
    const skew = findings.filter((f) => f.rule === 'clock-skew');
    expect(skew).toHaveLength(1);
    expect(skew[0]).toMatchObject({ sev: 'info', conf: 'certain' });
  });

  it('detects empty-commit when tree equals single parent tree and skips normal changes', () => {
    const root = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const empty = commit({ sha: 'b'.repeat(40), parents: [root.sha], tree: '1'.repeat(40), subject: 'chore: empty' });
    const changed = commit({ sha: 'c'.repeat(40), parents: [empty.sha], tree: '2'.repeat(40) });

    const { findings } = analyzeSnapshot(snapshot({ commits: [root, empty, changed], totalCommits: 3 }));
    const empties = findings.filter((f) => f.rule === 'empty-commit');
    expect(empties).toHaveLength(1);
    expect(empties[0]).toMatchObject({ sev: 'info', conf: 'certain' });
  });

  it('detects noop-merge when merge tree equals first-parent tree', () => {
    const p1 = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const p2 = commit({ sha: 'b'.repeat(40), tree: '2'.repeat(40) });
    const noop = commit({ sha: 'c'.repeat(40), parents: [p1.sha, p2.sha], tree: '1'.repeat(40), subject: 'Merge' });
    const real = commit({ sha: 'd'.repeat(40), parents: [p1.sha, p2.sha], tree: '3'.repeat(40), subject: 'Merge ok' });

    const { findings } = analyzeSnapshot(snapshot({ commits: [p1, p2, noop, real], totalCommits: 4 }));
    const merges = findings.filter((f) => f.rule === 'noop-merge');
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ sev: 'warn', conf: 'certain' });
  });

  it('detects identity-split deterministically, supports noreply, and keeps dev1 != dev2 distinct', () => {
    const c1 = commit({ sha: '1'.repeat(40), authorName: 'Kerem Acar', authorEmail: 'kerem@example.com' });
    const c2 = commit({
      sha: '2'.repeat(40),
      authorName: 'kerem acar',
      authorEmail: '12345+keremacar@users.noreply.github.com',
    });
    const dev1 = commit({ sha: '3'.repeat(40), authorName: 'dev1', authorEmail: 'dev1@example.com' });
    const dev2 = commit({ sha: '4'.repeat(40), authorName: 'dev2', authorEmail: 'dev2@example.com' });

    const resA = analyzeSnapshot(snapshot({ commits: [c1, c2, dev1, dev2], totalCommits: 4 }));
    const resB = analyzeSnapshot(snapshot({ commits: [dev2, c2, dev1, c1], totalCommits: 4 }));

    expect(resA.findings.map((f) => f.id)).toEqual(resB.findings.map((f) => f.id));
    const splits = resA.findings.filter((f) => f.rule === 'identity-split');
    expect(splits).toHaveLength(1);
    expect(splits[0].untrusted.names).toEqual(['Kerem Acar', 'kerem acar']);
  });

  it('detects behind-stale and upstream-gone while exempting protected and release branches', () => {
    const snap = snapshot({
      refs: [
        { name: 'main', kind: 'local', sha: '1'.repeat(40), committerDate: BASE_TIME - 100 * DAY_MS, behind: 0 },
        {
          name: 'release/1.0',
          kind: 'local',
          sha: '2'.repeat(40),
          committerDate: BASE_TIME - 100 * DAY_MS,
          behind: 30,
        },
        {
          name: 'feat/stale-behind',
          kind: 'local',
          sha: '3'.repeat(40),
          committerDate: BASE_TIME - 60 * DAY_MS,
          ahead: 2,
          behind: 25,
          track: '[gone]',
        },
        {
          name: 'feat/active',
          kind: 'local',
          sha: '4'.repeat(40),
          committerDate: BASE_TIME + 9 * DAY_MS,
          ahead: 1,
          behind: 2,
        },
      ],
    });
    const { findings } = analyzeSnapshot(snap);
    expect(findings.filter((f) => f.rule === 'upstream-gone')).toHaveLength(1);
    const stale = findings.filter((f) => f.rule === 'behind-stale');
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({ sev: 'warn', conf: 'certain' });
  });

  it('records skipped rules on shallow clones and when ahead-behind is unsupported', () => {
    const { findings, skipped } = analyzeSnapshot(snapshot({ shallow: true, aheadBehindSupported: false }));
    expect(findings).toEqual([]);
    expect(skipped.map((s) => s.rule)).toContain('clock-skew');
    expect(skipped.map((s) => s.rule)).toContain('empty-commit');
    expect(skipped.map((s) => s.rule)).toContain('noop-merge');
    expect(skipped.map((s) => s.rule)).toContain('behind-stale:ahead-behind');
  });

  it('paginates, filters, checks severity threshold, and builds a compact health report', () => {
    const root = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const e1 = commit({ sha: 'b'.repeat(40), parents: [root.sha], tree: '1'.repeat(40) });
    const e2 = commit({ sha: 'c'.repeat(40), parents: [e1.sha], tree: '1'.repeat(40) });
    const p2 = commit({ sha: 'd'.repeat(40), tree: '2'.repeat(40) });
    const noop = commit({ sha: 'e'.repeat(40), parents: [e2.sha, p2.sha], tree: '1'.repeat(40) });

    const snap = snapshot({ commits: [root, e1, e2, p2, noop], totalCommits: 100 });
    const { findings, skipped } = analyzeSnapshot(snap);
    const report = buildHealthReport(snap, findings, skipped);

    expect(report.v).toBe(1);
    expect(report.truncated).toBe(true);
    expect(report.counts.warn).toBe(1);
    expect(report.counts.info).toBe(2);
    expect(JSON.stringify(report).length).toBeLessThan(1200);

    expect(meetsSeverity(findings, 'warn')).toBe(true);
    expect(meetsSeverity(findings, 'error')).toBe(false);

    const page1 = paginateFindings(findings, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.truncated).toBe(true);
    expect(page1.next_cursor).toBe('2');

    const page2 = paginateFindings(findings, { limit: 2, cursor: page1.next_cursor! });
    expect(page2.items).toHaveLength(1);
    expect(page2.truncated).toBe(false);

    const onlyWarn = paginateFindings(findings, { minSeverity: 'warn' });
    expect(onlyWarn.items).toHaveLength(1);
    expect(onlyWarn.items[0].rule).toBe('noop-merge');
  });

  it('detects gitflow, trunk and unknown profiles accurately', () => {
    const gitflow = detectProfile(
      snapshot({
        refs: [
          { name: 'main', kind: 'local', sha: '1'.repeat(40), committerDate: BASE_TIME },
          { name: 'develop', kind: 'local', sha: '2'.repeat(40), committerDate: BASE_TIME },
          { name: 'release/1.0', kind: 'local', sha: '3'.repeat(40), committerDate: BASE_TIME },
        ],
        commits: [commit({ sha: '1'.repeat(40) })],
      }),
    );
    expect(gitflow.name).toBe('gitflow');
    expect(gitflow.confidence).toBe('likely');

    const trunk = detectProfile(
      snapshot({
        refs: [{ name: 'main', kind: 'local', sha: '1'.repeat(40), committerDate: BASE_TIME }],
        commits: [commit({ sha: '1'.repeat(40) })],
      }),
    );
    expect(trunk.name).toBe('trunk');

    const unknown = detectProfile(snapshot({ defaultBranch: null, refs: [], commits: [] }));
    expect(unknown.name).toBe('unknown');
    expect(unknown.confidence).toBe('heuristic');
  });

  it('detects merged-not-deleted and content-integrated (squash) branches via O(V+E) BFS', () => {
    const base = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const mainTip = commit({ sha: 'b'.repeat(40), parents: [base.sha], tree: '2'.repeat(40) });
    // Separate unmerged commit whose tree matches mainTip (squash-merged!)
    const squashedTip = commit({ sha: 'c'.repeat(40), parents: [base.sha], tree: '2'.repeat(40) });
    const activeTip = commit({ sha: 'd'.repeat(40), parents: [mainTip.sha], tree: '3'.repeat(40) });

    const snap = snapshot({
      commits: [base, mainTip, squashedTip, activeTip],
      totalCommits: 4,
      refs: [
        { name: 'main', kind: 'local', sha: mainTip.sha, committerDate: BASE_TIME },
        { name: 'feat/merged', kind: 'local', sha: base.sha, committerDate: BASE_TIME },
        { name: 'feat/squashed', kind: 'local', sha: squashedTip.sha, committerDate: BASE_TIME },
        { name: 'feat/active', kind: 'local', sha: activeTip.sha, committerDate: BASE_TIME },
      ],
    });

    const { findings } = analyzeSnapshot(snap);
    expect(findings.filter((f) => f.rule === 'merged-not-deleted')).toHaveLength(1);
    expect(findings.filter((f) => f.rule === 'merged-not-deleted')[0].untrusted.branch).toBe('feat/merged');
    expect(findings.filter((f) => f.rule === 'content-integrated')).toHaveLength(1);
    expect(findings.filter((f) => f.rule === 'content-integrated')[0].untrusted.branch).toBe('feat/squashed');
  });

  it('never offers long-lived branches for deletion', () => {
    const base = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const tip = commit({ sha: 'b'.repeat(40), parents: [base.sha], tree: '2'.repeat(40) });
    const names = ['staging', 'production', 'dev', 'trunk', 'gh-pages', 'support/1.x', 'release/2', 'v1.x', '2.4', 'x'];
    const snap = snapshot({
      commits: [base, tip],
      refs: [
        { name: 'main', kind: 'local', sha: tip.sha, committerDate: BASE_TIME },
        ...names.map((name) => ({ name, kind: 'local' as const, sha: base.sha, committerDate: BASE_TIME })),
      ],
    });
    expect(findCleanupCandidates(snap).map((item) => item.name)).toEqual(['x']);
  });

  it('finds branches that were merged into develop only', () => {
    const base = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const work = commit({ sha: 'b'.repeat(40), parents: [base.sha], tree: '2'.repeat(40) });
    const merge = commit({ sha: 'c'.repeat(40), parents: [base.sha, work.sha], tree: '2'.repeat(40) });
    const snap = snapshot({
      commits: [base, work, merge],
      refs: [
        { name: 'main', kind: 'local', sha: base.sha, committerDate: BASE_TIME },
        { name: 'develop', kind: 'local', sha: merge.sha, committerDate: BASE_TIME },
        { name: 'feat/x', kind: 'local', sha: work.sha, committerDate: BASE_TIME, ahead: 1, behind: 0 },
      ],
    });
    expect(findCleanupCandidates(snap)).toEqual([{ name: 'feat/x', sha: work.sha, reason: 'merged' }]);
    const [finding] = analyzeSnapshot(snap).findings.filter((f) => f.rule === 'merged-not-deleted');
    expect(finding.summary).toBe('Local branch is already merged into main or develop');
    expect(finding.evidence[0].fact).toBe('ancestor_of_develop');
  });

  it('tells a merge that dropped changes from one that had none', () => {
    const base = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const work = commit({ sha: 'b'.repeat(40), parents: [base.sha], tree: '2'.repeat(40) });
    const dropped = commit({ sha: 'c'.repeat(40), parents: [base.sha, work.sha], tree: '1'.repeat(40) });
    const backMerge = commit({ sha: 'd'.repeat(40), parents: [work.sha, base.sha], tree: '2'.repeat(40) });
    const { findings } = analyzeSnapshot(snapshot({ commits: [base, work, dropped, backMerge] }));
    const severities = findings.filter((f) => f.rule === 'noop-merge').map((f) => [f.untrusted.commit, f.sev]);
    expect(severities).toEqual([
      ['cccccccc', 'warn'],
      ['dddddddd', 'info'],
    ]);
  });

  it('reports a commit from the future once, and not its child', () => {
    const base = commit({ sha: 'a'.repeat(40), committerDate: BASE_TIME });
    const future = commit({ sha: 'b'.repeat(40), parents: [base.sha], committerDate: BASE_TIME + 400 * 86_400_000 });
    const child = commit({ sha: 'c'.repeat(40), parents: [future.sha], committerDate: BASE_TIME });
    const { findings } = analyzeSnapshot(snapshot({ commits: [base, future, child], nowMs: BASE_TIME }));
    const skew = findings.filter((f) => f.rule === 'clock-skew');
    expect(skew.map((f) => f.summary)).toEqual(['Commit is dated 400 days in the future']);
  });

  it('does not join people over shared addresses or placeholder names, and reads every script', () => {
    const joined = (...people: Array<[string, string]>) =>
      analyzeSnapshot(
        snapshot({
          commits: people.map(([authorName, authorEmail], i) =>
            commit({ sha: String(i + 1).repeat(40), authorName, authorEmail }),
          ),
        }),
      ).findings.filter((f) => f.rule === 'identity-split').length;
    expect(joined(['Ada Moreno', 'noreply@github.com'], ['Zoe Park', 'noreply@github.com'])).toBe(0);
    expect(joined(['root', 'root@web1'], ['root', 'root@db7'])).toBe(0);
    expect(joined(['Иван Петров', 'ivan@a.example'], ['Иван Петров', 'ivan@b.example'])).toBe(1);
    expect(joined(['李小龍', 'li@a.example'], ['李小龍', 'li@b.example'])).toBe(1);
  });

  it('groups many merged branches into one finding with a stable id', () => {
    const base = commit({ sha: 'a'.repeat(40), tree: '1'.repeat(40) });
    const report = (count: number) =>
      analyzeSnapshot(
        snapshot({
          commits: [base],
          defaultBranch: 'main',
          defaultSha: base.sha,
          refs: Array.from({ length: count }, (_, i) => ({
            name: `feat/${String(i).padStart(2, '0')}`,
            kind: 'local' as const,
            sha: base.sha,
            committerDate: 1,
            ahead: 0,
            behind: 50,
          })),
        }),
      ).findings;
    const findings = report(31);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'merged-not-deleted',
      summary: '31 local branches are already merged into main',
      evidence: [
        { fact: 'branch_count', count: 31 },
        { fact: 'branches_not_listed', count: 11 },
      ],
    });
    expect(findings[0].untrusted.branches).toHaveLength(20);
    expect(report(2)[0].id).toBe(findings[0].id);
    expect(report(1)[0].untrusted.branch).toBe('feat/00');
  });
});
