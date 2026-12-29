// Launches a real VS Code with the built extension and a throwaway repository.
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { runTests } from '@vscode/test-electron';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temp = mkdtempSync(join(tmpdir(), 'gnl-e2e-'));
const repo = join(temp, 'repo');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

let exitCode = 0;
try {
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'user.name', 'E2E User');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  for (let i = 1; i <= 3; i += 1) {
    writeFileSync(join(repo, 'a.txt'), `${i}\n`);
    git('add', '-A');
    git('commit', '-qm', `commit ${i}`);
  }
  await runTests({
    version: process.env.VSCODE_TEST_VERSION ?? 'stable',
    cachePath: join(root, '.vscode-test'),
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'test/e2e/suite.cjs'),
    launchArgs: [
      repo,
      '--disable-extensions',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      `--user-data-dir=${join(temp, 'user')}`,
      ...(process.platform === 'linux' && !process.env.E2E_HEADED
        ? ['--ozone-platform=headless', '--disable-gpu']
        : []),
    ],
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(exitCode);
