import { execFileSync } from 'child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, expect, it } from 'vitest';
import { runGit } from '../src/gitRunner';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

it.skipIf(process.platform === 'win32')('does not wait for processes that a push hook leaves behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-runner-'));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
  git('init', '-q', '--bare', 'remote.git');
  git('init', '-q', '-b', 'main', 'repo');
  const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
  git('-C', repo, ...identity, 'commit', '-q', '--allow-empty', '-m', 'x');
  const hook = join(repo, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, '#!/bin/sh\nsleep 6 &\nexit 0\n');
  chmodSync(hook, 0o755);
  const start = Date.now();
  await runGit('network', repo, ['push', '../remote.git', 'main']);
  expect(Date.now() - start).toBeLessThan(4000);
});
