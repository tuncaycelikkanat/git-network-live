import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { findCaseCollisions, findLargeBlobs, findSecretLikePaths, parseLsTreeZ, runDeepScan } from '../src/deepScan';
import { isSecretLikePath } from '../src/secretPaths';
import { collectRepoSnapshot } from '../src/snapshotCollector';

const repos: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-deep-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  return dir;
}

afterEach(() => {
  while (repos.length) rmSync(repos.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('deepScan pure analyzers', () => {
  it('parses ls-tree -r -z --long blob entries accurately', () => {
    const raw =
      '100644 blob ' +
      'a'.repeat(40) +
      '    123\tsrc/app.ts\0' +
      '100644 blob ' +
      'b'.repeat(40) +
      '  6000000\tassets/model.bin\0' +
      '160000 commit ' +
      'c'.repeat(40) +
      '       -\tsubmodule\0';
    const entries = parseLsTreeZ(raw);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({ sha: 'a'.repeat(40), size: 123, path: 'src/app.ts', type: 'blob' });
    expect(entries[1]).toEqual({ sha: 'b'.repeat(40), size: 6_000_000, path: 'assets/model.bin', type: 'blob' });
    expect(entries[2]).toEqual({ sha: 'c'.repeat(40), size: 0, path: 'submodule', type: 'commit' });
  });

  it('detects case-insensitive path collisions', () => {
    const entries = [
      { sha: '1'.repeat(40), size: 10, path: 'src/Utils.ts' },
      { sha: '2'.repeat(40), size: 10, path: 'src/utils.ts' },
      { sha: '3'.repeat(40), size: 10, path: 'src/other.ts' },
    ];
    const findings = findCaseCollisions(entries);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'case-collision', sev: 'warn', conf: 'certain' });
    expect(findings[0].untrusted.paths).toEqual(['src/Utils.ts', 'src/utils.ts']);
  });

  it('flags secret-like filenames while allowing .env.example templates', () => {
    expect(isSecretLikePath('.env')).toBe(true);
    expect(isSecretLikePath('config/.env.production')).toBe(true);
    expect(isSecretLikePath('.env.example')).toBe(false);
    expect(isSecretLikePath('.env.sample')).toBe(false);
    expect(isSecretLikePath('certs/server.pem')).toBe(true);
    expect(isSecretLikePath('keys/id_rsa')).toBe(true);
    expect(isSecretLikePath('src/index.ts')).toBe(false);

    for (const path of [
      '.aws/credentials',
      '.git-credentials',
      'app/my-service-account.json',
      'app-firebase-adminsdk-x1.json',
      'infra/terraform.tfstate',
      '.docker/config.json',
      'config/secrets.yml',
      '.htpasswd',
    ]) {
      expect(isSecretLikePath(path), path).toBe(true);
    }
    for (const path of ['keys/id_rsa.pub', 'android/app/debug.keystore', 'src/config.json', 'docs/credentials.md']) {
      expect(isSecretLikePath(path), path).toBe(false);
    }

    const findings = findSecretLikePaths([
      { sha: '1'.repeat(40), size: 10, path: '.env' },
      { sha: '2'.repeat(40), size: 10, path: '.env.example' },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'secret-like-path', sev: 'error', conf: 'likely' });
  });

  it('only informs about files in test and example folders', () => {
    const severity = (path: string) => findSecretLikePaths([{ sha: '1'.repeat(40), size: 10, path }])[0]?.sev;
    for (const path of ['test/server.key', 'src/testdata/cert.pem', 'spec/fixtures/id_rsa', 'examples/ssl/.env']) {
      expect(severity(path), path).toBe('info');
    }
    expect(severity('latest/server.key')).toBe('error');
    expect(severity('certs/server.pem')).toBe('warn');
  });

  it('detects large blobs with warn escalation at 4x threshold', () => {
    const findings = findLargeBlobs(
      [
        { sha: '1'.repeat(40), size: 1024, path: 'small.bin' },
        { sha: '2'.repeat(40), size: 6 * 1024 * 1024, path: 'medium.bin' },
        { sha: '3'.repeat(40), size: 25 * 1024 * 1024, path: 'huge.bin' },
      ],
      5 * 1024 * 1024,
    );
    expect(findings).toHaveLength(2);
    expect(findings.find((f) => f.untrusted.path === 'medium.bin')?.sev).toBe('info');
    expect(findings.find((f) => f.untrusted.path === 'huge.bin')?.sev).toBe('warn');
  });
});

describe('runDeepScan integration (real git repo)', () => {
  it('skips conflict-forecast by default and detects real conflicts when opted in', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'app.txt'), 'line 1\n');
    writeFileSync(join(repo, '.env'), 'SECRET=dummy\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');

    git(repo, 'checkout', '-q', '-b', 'conflict-branch');
    writeFileSync(join(repo, 'app.txt'), 'from branch\n');
    git(repo, 'commit', '-q', '-am', 'branch edit');

    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'app.txt'), 'from main\n');
    git(repo, 'commit', '-q', '-am', 'main edit');

    git(repo, 'checkout', '-q', '-b', 'clean-branch');
    writeFileSync(join(repo, 'other.txt'), 'no conflict\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'clean edit');
    git(repo, 'checkout', '-q', 'main');

    const snapshot = await collectRepoSnapshot(repo);

    // Default (opt-in off)
    const defaultScan = await runDeepScan(snapshot);
    expect(defaultScan.findings.some((f) => f.rule === 'secret-like-path')).toBe(true);
    expect(defaultScan.skipped.some((s) => s.rule === 'conflict-forecast' && s.why === 'opt_in')).toBe(true);

    // Deep (opt-in on)
    const deepScan = await runDeepScan(snapshot, { includeConflictForecast: true });
    const conflicts = deepScan.findings.filter((f) => f.rule === 'conflict-forecast');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].untrusted.branch).toBe('conflict-branch');
  });

  it('runs no merge driver from the repository during the conflict forecast', async () => {
    const repo = initRepo();
    const marker = join(repo, 'marker').replace(/\\/g, '/');
    writeFileSync(join(repo, '.gitattributes'), '* merge=x\n');
    writeFileSync(join(repo, 'app.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(repo, 'app.txt'), 'side\n');
    git(repo, 'commit', '-q', '-am', 'side');
    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'app.txt'), 'main\n');
    git(repo, 'commit', '-q', '-am', 'main');
    git(repo, 'config', 'merge.x.driver', `echo ran >> '${marker}'`);

    const scan = await runDeepScan(await collectRepoSnapshot(repo), { includeConflictForecast: true });
    expect(scan.findings.filter((f) => f.rule === 'conflict-forecast')).toHaveLength(1);
    expect(existsSync(marker)).toBe(false);
  });

  it('reports blobs whose size is unknown instead of treating them as empty', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    writeFileSync(join(repo, 'b.txt'), 'two\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const blob = git(repo, 'rev-parse', 'HEAD:a.txt').trim();
    rmSync(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });

    const scan = await runDeepScan(await collectRepoSnapshot(repo));
    expect(scan.skipped).toContainEqual({ rule: 'large-blob', why: 'missing_objects_1' });
  });
});
