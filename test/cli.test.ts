import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli';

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
  const dir = mkdtempSync(join(tmpdir(), 'gnl-cli-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  return dir;
}

afterEach(() => {
  while (repos.length) {
    try {
      rmSync(repos.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // ignore transient Windows handle release
    }
  }
});

describe('CLI (headless JSON)', () => {
  it('runs health, findings and explain on a real git repo and honors --fail-on exit codes', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'a.txt'), 'hello\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'root');
    // Add an empty commit and an identity-split commit (info), and a merge that drops a change (warn)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'empty trigger');
    writeFileSync(join(repo, 'b.txt'), 'world\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'split identity', '--author', 'test user <alias@example.com>');
    git(repo, 'switch', '-q', '-c', 'dropped');
    writeFileSync(join(repo, 'c.txt'), 'dropped\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'dropped');
    git(repo, 'switch', '-q', '-');
    git(repo, 'merge', '-q', '-s', 'ours', '--no-edit', 'dropped');
    git(repo, 'branch', '-q', '-D', 'dropped');

    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s) };

    const healthCode = await runCli(['health', '--repo', repo, '--json'], io);
    expect(healthCode).toBe(0);
    const health = JSON.parse(out[0]);
    expect(health.v).toBe(1);
    expect(health.counts.warn).toBe(1);
    expect(health.counts.info).toBe(2);

    out.length = 0;
    const failCode = await runCli(['health', '--repo', repo, '--json', '--fail-on', 'warn'], io);
    expect(failCode).toBe(1);

    out.length = 0;
    const findingsCode = await runCli(['findings', '--repo', repo, '--json', '--min-severity', 'warn'], io);
    expect(findingsCode).toBe(0);
    const page = JSON.parse(out[0]);
    expect(page.items).toHaveLength(1);
    const id = page.items[0].id;
    expect(page.items[0].rule).toBe('noop-merge');

    out.length = 0;
    const explainCode = await runCli(['explain', id, '--repo', repo, '--json'], io);
    expect(explainCode).toBe(0);
    expect(JSON.parse(out[0]).item.id).toBe(id);

    // Human-readable output modes
    out.length = 0;
    expect(await runCli(['health', '--repo', repo], io)).toBe(0);
    expect(out[0]).toContain('warns=1');
    out.length = 0;
    expect(await runCli(['findings', '--repo', repo], io)).toBe(0);
    expect(out.join('\n')).toContain('noop-merge');
    expect(out.join('\n')).toContain('[info]');
    out.length = 0;
    expect(await runCli(['explain', id, '--repo', repo], io)).toBe(0);
    expect(out[0]).toContain(id);
  });

  it('returns exit code 2 for invalid usage, missing finding IDs, and non-repositories', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s) };

    expect(await runCli(['--help'], io)).toBe(0);
    expect(await runCli(['--version'], io)).toBe(0);
    expect(out.at(-1)).toMatch(/^\d+\.\d+\.\d+/);
    expect(await runCli([], io)).toBe(2);
    expect(await runCli(['bogus'], io)).toBe(2);
    expect(await runCli(['explain'], io)).toBe(2);
    expect(await runCli(['health', '--fail-on', 'nope'], io)).toBe(2);
    expect(await runCli(['health', '--limit', '0'], io)).toBe(2);
    expect(await runCli(['health', '--limit', '10abc'], io)).toBe(2);
    expect(await runCli(['findings', '--rule', 'not-a-real-rule'], io)).toBe(2);
    expect(await runCli(['findings', '--cursor', 'abc'], io)).toBe(2);

    const notARepo = mkdtempSync(join(tmpdir(), 'gnl-no-repo-'));
    repos.push(notARepo);
    expect(await runCli(['health', '--repo', notARepo], io)).toBe(2);
  });

  it('prints errors without terminal control characters', async () => {
    const err: string[] = [];
    const io = { out: () => undefined, err: (s: string) => err.push(s) };
    const evil = 'x\u001b]0;title\u0007\u001b[2J';
    expect(await runCli(['health', '--repo', evil], io)).toBe(2);
    expect(await runCli([evil], io)).toBe(2);
    expect(await runCli(['health', `--${evil}`], io)).toBe(2);
    // eslint-disable-next-line no-control-regex
    expect(err.join('')).not.toMatch(/[\u001b\u0007]/);
  });

  it('opens a bare repository passed by path', async () => {
    const repo = initRepo();
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
    const bare = `${repo}.git`;
    repos.push(bare);
    git(repo, 'clone', '-q', '--bare', repo, bare);
    const out: string[] = [];
    const io = { out: (s: string) => out.push(s), err: () => undefined };
    expect(await runCli(['health', '--repo', bare, '--deep', '--json'], io)).toBe(0);
    expect(JSON.parse(out[0]).scope.commits).toBe(1);
  });
});
