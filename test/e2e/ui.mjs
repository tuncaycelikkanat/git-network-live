// Drives the graph in a real VS Code window: clicks menus, answers dialogs and checks the repository afterwards.
import assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { _electron } from '@playwright/test';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const shots = process.env.E2E_SCREENSHOTS;
const temp = mkdtempSync(join(tmpdir(), 'gnl-ui-'));
const repo = join(temp, 'demo');
const remote = join(temp, 'remote.git');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const commit = (file, content, message) => {
  writeFileSync(join(repo, file), content);
  git('add', '-A');
  git('commit', '-qm', message);
};

function createRepo() {
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'user.name', 'E2E User');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  commit('greeting.txt', 'hello\n', 'Add greeting');
  commit('parser.txt', '1\n', 'Add parser');
  git('branch', 'old/merged');
  git('checkout', '-qb', 'feature/conflict');
  commit('greeting.txt', 'theirs\n', 'Change greeting');
  git('checkout', '-qb', 'feature/clean', 'main');
  commit('export.txt', '1\n', 'Add exporter');
  git('checkout', '-q', 'main');
  commit('greeting.txt', 'ours\n', 'Reword greeting');
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');
  commit('docs.txt', '1\n', 'Add docs');
}

const waitFor = async (check, what, timeout = 15_000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
};

let app;
let page;
let exitCode = 0;
try {
  createRepo();
  const user = join(temp, 'user');
  mkdirSync(join(user, 'User'), { recursive: true });
  writeFileSync(
    join(user, 'User/settings.json'),
    JSON.stringify({
      // Native dialogs are outside the page and cannot be clicked.
      'window.dialogStyle': 'custom',
      'window.titleBarStyle': 'custom',
      'workbench.startupEditor': 'none',
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
      'chat.disableAIFeatures': true,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      ...(process.env.E2E_THEME ? { 'workbench.colorTheme': process.env.E2E_THEME } : {}),
    }),
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath: await downloadAndUnzipVSCode({
      version: process.env.VSCODE_TEST_VERSION ?? 'stable',
      cachePath: join(root, '.vscode-test'),
    }),
    args: [
      repo,
      `--extensionDevelopmentPath=${root}`,
      `--user-data-dir=${user}`,
      // An empty folder, because --disable-extensions shows a notification that covers the graph.
      `--extensions-dir=${join(temp, 'extensions')}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      ...(process.platform === 'linux'
        ? ['--no-sandbox', ...(process.env.E2E_HEADED ? [] : ['--ozone-platform=headless', '--disable-gpu'])]
        : []),
    ],
    env,
    timeout: 40_000,
  });
  page = await app.firstWindow({ timeout: 40_000 });
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    if (/Content Security Policy|gitNetworkLive/i.test(message.text())) problems.push(message.text());
  });
  await page.waitForSelector('.monaco-workbench', { timeout: 30_000 });
  await app
    .evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.unmaximize();
      window.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
    })
    // Playwright cannot reach the main process of older VS Code versions.
    .catch(() => page.evaluate('moveTo(0, 0); resizeTo(1440, 900)'));
  await page.locator('.statusbar-item', { hasText: 'Network' }).first().click({ timeout: 20_000 });

  let graph;
  await waitFor(async () => {
    for (const frame of page.frames()) {
      if (await frame.$('.cl-subject').catch(() => null)) graph = frame;
    }
    return Boolean(graph);
  }, 'the commit list');

  let shot = 0;
  const step = async (name) => {
    console.log(`ok - ${name}`);
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    shot += 1;
    await page.screenshot({ path: join(shots, `${String(shot).padStart(2, '0')}-${name.replace(/\W+/g, '-')}.png`) });
  };
  const chip = (name) => graph.locator('[role="grid"]').getByText(name, { exact: true }).first();
  const menu = async (target, item) => {
    await target.click({ button: 'right' });
    await graph.getByRole('menuitem', { name: item }).first().click();
  };
  const answer = async (button) => {
    await page.locator('.monaco-dialog-box').getByRole('button', { name: button, exact: true }).click();
  };
  const choose = async (label) => {
    await page.locator('.quick-input-widget .monaco-list-row', { hasText: label }).first().click();
  };
  const type = async (text) => {
    const input = page.locator('.quick-input-widget input.input').first();
    await input.waitFor({ state: 'visible' });
    await input.fill(text);
    await input.press('Enter');
  };
  const head = () => git('rev-parse', 'HEAD');
  const branches = () => git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  const undo = async () => {
    await graph
      .getByRole('button', { name: /^(Undo|Go back)/ })
      .first()
      .click();
  };

  await waitFor(async () => (await graph.locator('[title*="onflict"]').count()) > 0, 'the conflict forecast');
  await step('opens and forecasts conflicts');

  const style = async (name) => {
    await graph.getByRole('button', { name: 'Settings', exact: true }).click();
    await graph.getByRole('radio', { name, exact: true }).click();
    await graph.getByRole('radio', { name, exact: true }).press('Escape');
  };
  await style('Cats');
  await waitFor(async () => (await graph.locator('.canvas-marks ellipse').count()) > 0, 'the cats');
  await step('changes the graph style');
  await style('River');
  await waitFor(async () => (await graph.locator('.canvas-activity path').count()) > 0, 'the river');
  const strip = await graph.locator('.canvas-activity').boundingBox();
  await waitFor(async () => {
    // Which commits are in view depends on the window, so the pointer looks for one.
    for (let x = strip.width - 20; x > 0; x -= 15) {
      await graph.locator('.canvas-activity').hover({ position: { x, y: 30 } });
      const tip = graph.locator('.canvas-tip.is-bar');
      if ((await tip.count()) > 0 && /\+\d+ −\d+ lines?/.test(await tip.textContent())) return true;
    }
    return false;
  }, 'the added and deleted lines');
  await step('draws the river');
  await style('Classic');

  await menu(chip('feature/clean'), /^Merge feature\/clean/);
  const before = head();
  await choose('Always create a merge commit');
  await waitFor(() => head() !== before, 'the merge');
  assert.strictEqual(git('show', 'HEAD:export.txt'), '1');

  await graph.locator('.health-button').click();
  await graph.locator('.finding-target', { hasText: 'feature/clean' }).first().click();
  const tip = git('rev-parse', 'feature/clean');
  await waitFor(
    async () => (await graph.locator(`.commit-list [data-id="${tip}"][aria-selected="true"]`).count()) > 0,
    'the branch that the finding names',
  );
  await graph.getByRole('button', { name: 'Close repository health' }).click();
  await step('leads from a finding to its branch');
  await step('merges a branch');

  await undo();
  await waitFor(() => head() === before, 'the undo');
  await step('undoes the merge');

  await menu(graph.getByText('Add parser', { exact: true }).first(), /^Create branch/);
  await type('topic/new');
  await choose('Create only');
  await waitFor(() => branches().includes('topic/new'), 'the new branch');
  await step('creates a branch');

  await menu(chip('feature/conflict'), /^Delete feature\/conflict/);
  const dialog = page.locator('.monaco-dialog-box');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /1 commit on this branch is not/);
  await step('warns before deleting');
  await answer('Cancel');
  assert.ok(branches().includes('feature/conflict'));

  await menu(chip('feature/conflict'), /^Merge feature\/conflict/);
  await choose('Always create a merge commit');
  await waitFor(() => git('ls-files', '--unmerged') !== '', 'the conflict');
  const abort = graph.getByRole('button', { name: 'Abort' });
  await abort.waitFor();
  await step('shows a stopped merge');
  await abort.click();
  await answer('Abort');
  await waitFor(() => git('status', '--porcelain') === '', 'the abort');
  assert.strictEqual(head(), before);
  await step('aborts the merge');

  await graph.getByRole('button', { name: /Push/ }).first().click();
  await answer('Push');
  await waitFor(
    () => execFileSync('git', ['rev-parse', 'main'], { cwd: remote, encoding: 'utf8' }).trim() === before,
    'the push',
  );
  await step('pushes');

  await graph.getByText('Add docs', { exact: true }).last().click();
  await graph.getByText('docs.txt').first().click();
  await page.locator('.tab', { hasText: 'docs.txt' }).first().waitFor();
  await page.locator('.monaco-diff-editor .modified .view-line').first().waitFor();
  await step('opens a diff');

  assert.deepStrictEqual(problems, []);
  console.log('E2E UI OK');
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  if (shots && page) await page.screenshot({ path: join(shots, 'failure.png') }).catch(() => {});
  exitCode = 1;
} finally {
  const main = app?.process();
  // For the same reason, closing can wait forever.
  await Promise.race([app?.close().catch(() => {}), new Promise((done) => setTimeout(done, 5000))]);
  if (main?.exitCode === null && main.signalCode === null) main.kill('SIGKILL');
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    // VS Code may still be writing while it shuts down. That says nothing about the extension.
    console.warn(`Could not remove ${temp}: ${error.message}`);
  }
}
process.exit(exitCode);
