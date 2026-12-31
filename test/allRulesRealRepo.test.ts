import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeSnapshot, sortFindings, VALID_RULE_IDS, type RuleId } from '../src/findings';
import { runDeepScan } from '../src/deepScan';
import { collectRepoSnapshot } from '../src/snapshotCollector';

const tempDirs: string[] = [];

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tuncay Çelikkanat',
      GIT_AUTHOR_EMAIL: 'tuncay@work.example',
      GIT_COMMITTER_NAME: 'Tuncay Çelikkanat',
      GIT_COMMITTER_EMAIL: 'tuncay@work.example',
      ...env,
    },
  });

const makeDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Windows may briefly retain git handles.
    }
  }
});

describe('all finding rules on a real git repository', () => {
  it('triggers every single built-in rule end-to-end with zero redundant noise', async () => {
    const bareRemote = makeDir('gnl-all12-remote-');
    git(bareRemote, ['init', '--bare', '-q', '-b', 'main']);

    const repo = makeDir('gnl-all12-repo-');
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.name', 'Tuncay Çelikkanat']);
    git(repo, ['config', 'user.email', 'tuncay@work.example']);
    git(repo, ['config', 'commit.gpgsign', 'false']);
    git(repo, ['remote', 'add', 'origin', bareRemote]);

    const nowSec = Math.floor(Date.now() / 1000);
    const ts = (offsetSec: number) => `${nowSec + offsetSec} +0000`;

    // 1. Base commit on main
    writeFileSync(join(repo, 'app.txt'), 'line1\nline2\n');
    git(repo, ['add', 'app.txt']);
    git(repo, ['commit', '-q', '-m', 'initial commit'], {
      GIT_AUTHOR_DATE: ts(-3600 * 10),
      GIT_COMMITTER_DATE: ts(-3600 * 10),
    });

    // 2. identity-split (same name, GitHub noreply email) + secret-like-path (.env)
    writeFileSync(join(repo, '.env'), 'API_KEY=dummy\n');
    git(repo, ['add', '.env']);
    git(repo, ['commit', '-q', '-m', 'add env'], {
      GIT_AUTHOR_EMAIL: '123+tuncay@users.noreply.github.com',
      GIT_COMMITTER_EMAIL: '123+tuncay@users.noreply.github.com',
      GIT_AUTHOR_DATE: ts(-3600 * 9),
      GIT_COMMITTER_DATE: ts(-3600 * 9),
    });

    // 3. clock-skew (committerDate 2 hours earlier than parent)
    writeFileSync(join(repo, 'skew.txt'), 'skewed\n');
    git(repo, ['add', 'skew.txt']);
    git(repo, ['commit', '-q', '-m', 'clock skew commit'], {
      GIT_AUTHOR_DATE: ts(-3600 * 11),
      GIT_COMMITTER_DATE: ts(-3600 * 11),
    });

    // 4. empty-commit
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'empty trigger'], {
      GIT_AUTHOR_DATE: ts(-3600 * 8),
      GIT_COMMITTER_DATE: ts(-3600 * 8),
    });

    // 5. large-blob (70 KB, verified with largeBlobBytes: 64 KB)
    writeFileSync(join(repo, 'blob.bin'), Buffer.alloc(70 * 1024, 0x41));
    git(repo, ['add', 'blob.bin']);
    git(repo, ['commit', '-q', '-m', 'add large blob'], {
      GIT_AUTHOR_DATE: ts(-3600 * 7),
      GIT_COMMITTER_DATE: ts(-3600 * 7),
    });

    // 6. case-collision (cross-platform via update-index --cacheinfo so macOS/Windows behave identically)
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'tmp-a.txt'), 'export const A = 1;\n');
    writeFileSync(join(repo, 'tmp-b.txt'), 'export const B = 2;\n');
    const blobA = git(repo, ['hash-object', '-w', 'tmp-a.txt']).trim();
    const blobB = git(repo, ['hash-object', '-w', 'tmp-b.txt']).trim();
    rmSync(join(repo, 'tmp-a.txt'));
    rmSync(join(repo, 'tmp-b.txt'));
    git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blobA},src/Utils.ts`]);
    git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blobB},src/utils.ts`]);
    git(repo, ['commit', '-q', '-m', 'add case colliding files'], {
      GIT_AUTHOR_DATE: ts(-3600 * 6),
      GIT_COMMITTER_DATE: ts(-3600 * 6),
    });

    // 7. merged-not-deleted (branch merged into main and kept locally)
    git(repo, ['switch', '-q', '-c', 'feat/already-merged']);
    writeFileSync(join(repo, 'merged.txt'), 'done\n');
    git(repo, ['add', 'merged.txt']);
    git(repo, ['commit', '-q', '-m', 'merged work'], {
      GIT_AUTHOR_DATE: ts(-86400 * 40),
      GIT_COMMITTER_DATE: ts(-86400 * 40),
    });
    git(repo, ['switch', '-q', 'main']);
    git(repo, ['merge', '-q', '--no-ff', 'feat/already-merged', '-m', 'merge already-merged'], {
      GIT_AUTHOR_DATE: ts(-3600 * 5),
      GIT_COMMITTER_DATE: ts(-3600 * 5),
    });

    // 8. noop-merge (-s ours merge leaving main tree identical to first parent)
    git(repo, ['switch', '-q', '-c', 'feat/noop-side']);
    writeFileSync(join(repo, 'noop.txt'), 'ignored\n');
    git(repo, ['add', 'noop.txt']);
    git(repo, ['commit', '-q', '-m', 'side commit'], {
      GIT_AUTHOR_DATE: ts(-3600 * 4),
      GIT_COMMITTER_DATE: ts(-3600 * 4),
    });
    git(repo, ['switch', '-q', 'main']);
    git(repo, ['merge', '-q', '-s', 'ours', '--no-edit', 'feat/noop-side'], {
      GIT_AUTHOR_DATE: ts(-3600 * 3),
      GIT_COMMITTER_DATE: ts(-3600 * 3),
    });

    // 9. content-integrated (squash-merged feature branch whose tip tree exists on main)
    git(repo, ['switch', '-q', '-c', 'feat/squashed']);
    writeFileSync(join(repo, 'squash.txt'), 'squashed feature\n');
    git(repo, ['add', 'squash.txt']);
    git(repo, ['commit', '-q', '-m', 'squash work'], {
      GIT_AUTHOR_DATE: ts(-3600 * 2),
      GIT_COMMITTER_DATE: ts(-3600 * 2),
    });
    git(repo, ['switch', '-q', 'main']);
    git(repo, ['merge', '-q', '--squash', 'feat/squashed']);
    git(repo, ['commit', '-q', '-m', 'feat: squashed'], {
      GIT_AUTHOR_DATE: ts(-3600 * 1),
      GIT_COMMITTER_DATE: ts(-3600 * 1),
    });

    // 10. behind-stale (unmerged branch with 45d old commit)
    git(repo, ['switch', '-q', '-c', 'feat/old-stale']);
    writeFileSync(join(repo, 'stale.txt'), 'stale work\n');
    git(repo, ['add', 'stale.txt']);
    git(repo, ['commit', '-q', '-m', 'old stale commit'], {
      GIT_AUTHOR_DATE: ts(-86400 * 45),
      GIT_COMMITTER_DATE: ts(-86400 * 45),
    });

    // 11. upstream-gone (pushed to bare remote, then deleted remotely + pruned locally)
    git(repo, ['switch', '-q', '-c', 'feat/gone-remote', 'main']);
    writeFileSync(join(repo, 'gone.txt'), 'gone\n');
    git(repo, ['add', 'gone.txt']);
    git(repo, ['commit', '-q', '-m', 'remote gone work']);
    git(repo, ['push', '-q', '-u', 'origin', 'main', 'feat/gone-remote']);
    git(repo, ['push', '-q', 'origin', '--delete', 'feat/gone-remote']);
    git(repo, ['fetch', '-q', '--prune', 'origin']);

    // 12. secret-in-history (committed, then removed again)
    git(repo, ['switch', '-q', 'main']);
    writeFileSync(join(repo, 'server.pem'), 'dummy\n');
    git(repo, ['add', 'server.pem']);
    git(repo, ['commit', '-q', '-m', 'add certificate']);
    git(repo, ['rm', '-q', 'server.pem']);
    git(repo, ['commit', '-q', '-m', 'remove certificate']);

    // 13. merge-lost-changes (the merge keeps a new file but drops the edit to skew.txt)
    git(repo, ['switch', '-q', '-c', 'feat/half-lost']);
    writeFileSync(join(repo, 'skew.txt'), 'skewed\nedited on the branch\n');
    writeFileSync(join(repo, 'kept.txt'), 'kept\n');
    git(repo, ['add', 'skew.txt', 'kept.txt']);
    git(repo, ['commit', '-q', '-m', 'two changes']);
    git(repo, ['switch', '-q', 'main']);
    git(repo, ['merge', '-q', '--no-ff', '--no-commit', 'feat/half-lost']);
    git(repo, ['checkout', '-q', 'HEAD', '--', 'skew.txt']);
    git(repo, ['commit', '-q', '-m', 'merge half-lost']);

    // 14. conflict-forecast (branch modifying the same line of app.txt as main)
    git(repo, ['switch', '-q', '-c', 'feat/conflict', 'main']);
    writeFileSync(join(repo, 'app.txt'), 'line1-branch\nline2\n');
    git(repo, ['add', 'app.txt']);
    git(repo, ['commit', '-q', '-m', 'branch edits line1']);
    git(repo, ['switch', '-q', 'main']);
    writeFileSync(join(repo, 'app.txt'), 'line1-main\nline2\n');
    git(repo, ['add', 'app.txt']);
    git(repo, ['commit', '-q', '-m', 'main edits line1']);

    // 15. branches-conflict (another branch edits the same line)
    git(repo, ['switch', '-q', '-c', 'feat/rival', 'main~1']);
    writeFileSync(join(repo, 'app.txt'), 'line1-rival\nline2\n');
    git(repo, ['commit', '-q', '-am', 'rival edits line1']);
    git(repo, ['switch', '-q', 'main']);

    // 16. secret-in-file (made up, and put together here so that no scanner takes it for a real one)
    writeFileSync(join(repo, 'src-config.js'), `const token = '${'gh' + 'p_'}q7Rt2LmXw9ZbK4vNc8HsJ1dFgY6uPaE3oTiC';\n`);
    git(repo, ['add', 'src-config.js']);
    git(repo, ['commit', '-q', '-m', 'add config']);

    const snapshot = await collectRepoSnapshot(repo, { limit: 200 });
    const base = analyzeSnapshot(snapshot);
    const deep = await runDeepScan(snapshot, {
      includeConflictForecast: true,
      largeBlobBytes: 64 * 1024,
    });
    const allFindings = sortFindings([...base.findings, ...deep.findings]);
    const foundRules = new Set<RuleId>(allFindings.map((f) => f.rule));

    for (const rule of VALID_RULE_IDS) {
      expect(foundRules.has(rule), `Expected rule "${rule}" to fire`).toBe(true);
    }

    // identity-split must expose exact conflicting Name <email> entries
    const identityFinding = allFindings.find((f) => f.rule === 'identity-split')!;
    expect(Array.isArray(identityFinding.untrusted.identities)).toBe(true);
    expect(identityFinding.untrusted.identities).toContain('Tuncay Çelikkanat <tuncay@work.example>');
    expect(identityFinding.untrusted.identities).toContain('Tuncay Çelikkanat <123+tuncay@users.noreply.github.com>');

    // Already-merged branch must NOT also produce redundant behind-stale noise even though it is 40d old
    const mergedStale = allFindings.filter(
      (f) => f.rule === 'behind-stale' && f.untrusted.branch === 'feat/already-merged',
    );
    expect(mergedStale).toHaveLength(0);

    expect(deep.skipped).toEqual([]);
  });
});
